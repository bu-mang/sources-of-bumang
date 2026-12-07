// 인증 본체 — Nest에 기대지 않는 함수라 실제 DB에 대고 바로 시험한다(2-c 결정).
// 로그인: 밴 → 지역 스위치 → 계정 전체 잠금 → 비밀번호 → 기기 등록 → 세션. 모든 일은 감사 로그(auth_log)에 남는다.
import {
  LoginRequest,
  SESSION_IDLE_MS,
  newUlid,
  parseWith,
  type Actor,
  type AuthEvent,
  type AuthLogView,
  type BanView,
  type LoginPolicyUpdate,
  type LoginPolicyView,
  type LoginResponse,
  type SessionView,
} from "@sob/contract";
import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import { authLog, devices, loginBans, loginPolicy, owner, sessions } from "../db/schema.js";
import { dummyHash, hashPassword, verifyPassword } from "./password.js";
import { checkPlace, effectiveMode, type Client, type PolicyRow } from "./place.js";
import { TOKEN_PREFIX, hashToken, newToken } from "./token.js";

/**
 * 시도 제한
 * - 같은 IP가 5번 틀리면 밴 — 시간이 지나도 안 풀린다. 서버 명령이나 내 기기로만 푼다.
 *   마지막으로 맞힌 뒤(또는 풀어 준 뒤)의 틀린 횟수를 센다.
 * - 계정 전체로 1시간에 20번 틀리면 로그인을 1시간 닫는다. IP를 바꿔 가며 찌르는 것 대비.
 *   이건 영구 밴으로 하지 않는다 — 남이 일부러 틀려서 나를 영영 못 들어오게 만들 수 있으니까.
 */
export const LIMITS = { banAfter: 5, globalFailures: 20, globalWindowMs: 60 * 60_000 };
/** 세션을 쓸 때마다 만료를 늦추되, DB 쓰기는 이 간격마다 한 번만 */
const TOUCH_EVERY_MS = 5 * 60_000;
const LOG_KEEP_MS = 365 * 24 * 60 * 60_000;

export type AuthContext = { sessionId: string; device: { id: string; actor: Actor }; expiresAt: Date };
export type LoginOutcome = { status: 200; body: LoginResponse } | { status: 400 | 401 | 403 | 429; body: { error: string } };
export type LoginMeta = { userAgent?: string | null };
/** 누가 했는지 — 기기 이름, 서버 명령이면 server */
export type By = string;

const later = (now: Date, ms: number) => new Date(now.getTime() + ms);

// ── 감사 로그 ─────────────────────────────────────────────

type LogLine = {
  event: AuthEvent;
  at: Date;
  ip?: string | null;
  country?: string | null;
  device?: string | null;
  by?: string | null;
  userAgent?: string | null;
  detail?: Record<string, unknown>;
};

async function audit(db: Db | Tx, line: LogLine): Promise<void> {
  await db.insert(authLog).values({ ...line, detail: line.detail ?? {} });
}

export async function readLog(db: Db, { limit = 100, before }: { limit?: number; before?: number } = {}): Promise<AuthLogView[]> {
  const rows = await db
    .select()
    .from(authLog)
    .where(before ? lt(authLog.id, before) : undefined)
    .orderBy(desc(authLog.id))
    .limit(Math.min(Math.max(limit, 1), 500));
  return rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    event: r.event,
    ip: r.ip,
    country: r.country,
    device: r.device,
    by: r.by,
    user_agent: r.userAgent,
    detail: r.detail,
  }));
}

// ── 로그인 ───────────────────────────────────────────────

export async function login(db: Db, input: unknown, client: Client | null, now = new Date(), meta: LoginMeta = {}): Promise<LoginOutcome> {
  const seen = { at: now, ip: client?.ip ?? null, country: client?.country ?? null, userAgent: meta.userAgent?.slice(0, 300) ?? null };
  const parsed = parseWith(LoginRequest, input);
  if (!parsed.ok) {
    await audit(db, { ...seen, event: "login_invalid", detail: { reason: parsed.reason } });
    return { status: 400, body: { error: parsed.reason } };
  }
  const req = parsed.value;
  const tried = { ...seen, device: req.device };
  const refuse = async (status: 401 | 403 | 429, event: AuthEvent, error: string): Promise<LoginOutcome> => {
    await audit(db, { ...tried, event });
    return { status, body: { error } };
  };

  if (!client) return refuse(403, "login_invalid", "Cloudflare를 거치지 않은 요청");
  const [banned] = await db.select({ ip: loginBans.ip }).from(loginBans).where(eq(loginBans.ip, client.ip));
  if (banned) return refuse(403, "login_banned", "이 IP는 로그인이 막혔음");
  const place = checkPlace(await readPolicy(db), client, now);
  if (!place.ok) return refuse(403, "login_place", place.reason);
  if (await globallyClosed(db, now)) return refuse(429, "login_closed", "틀린 시도가 많아 로그인을 잠시 닫음 — 1시간 뒤 다시");

  // 계정이 없거나 아이디가 틀려도 비밀번호 비교는 한다 — 걸리는 시간으로 아이디를 알아내지 못하게.
  const [account] = await db.select().from(owner).where(eq(owner.id, 1));
  const passwordOk = await verifyPassword(req.password, account?.passwordHash ?? (await dummyHash()));
  const ok = Boolean(account) && passwordOk && account!.username === req.username;
  await db.delete(authLog).where(lt(authLog.at, later(now, -LOG_KEEP_MS)));

  if (!ok) {
    await audit(db, { ...tried, event: "login_failed" });
    const failures = await failuresSinceReset(db, client.ip);
    if (failures >= LIMITS.banAfter) {
      await db.insert(loginBans).values({ ip: client.ip, bannedAt: now, failures, country: client.country }).onConflictDoNothing();
      await audit(db, { ...tried, event: "ban", by: "system", detail: { failures } });
    }
    return { status: 401, body: { error: "아이디나 비밀번호가 틀림" } };
  }

  const token = newToken();
  const expiresAt = later(now, SESSION_IDLE_MS);
  const sessionId = newUlid(now.getTime());
  const device = await db.transaction(async (tx) => {
    // 처음 보는 기기 이름은 "나" 기기로 등록한다. AI 기기는 미리 적어 둔 것(mac-digester)뿐이다.
    await tx.insert(devices).values({ id: req.device, actor: "me" }).onConflictDoNothing();
    const [found] = await tx.select({ id: devices.id, actor: devices.actor }).from(devices).where(eq(devices.id, req.device));
    // 같은 기기로 다시 로그인하면 옛 세션은 끝난다.
    await tx
      .update(sessions)
      .set({ revokedAt: now })
      .where(and(eq(sessions.deviceId, req.device), isNull(sessions.revokedAt)));
    await tx.insert(sessions).values({
      id: sessionId,
      deviceId: req.device,
      tokenHash: hashToken(token),
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      createdIp: client.ip,
    });
    await audit(tx, { ...tried, event: "login_ok", detail: { session: sessionId } });
    return found!;
  });
  return { status: 200, body: { token, device: device.id, actor: device.actor, expires_at: expiresAt.toISOString() } };
}

/** 이 IP가 마지막으로 맞혔거나 풀려난 뒤 몇 번 틀렸나 */
async function failuresSinceReset(db: Db, ip: string): Promise<number> {
  const [reset] = await db
    .select({ at: authLog.at })
    .from(authLog)
    .where(and(eq(authLog.ip, ip), inArray(authLog.event, ["login_ok", "unban"])))
    .orderBy(desc(authLog.at))
    .limit(1);
  const [row] = await db
    .select({ n: count() })
    .from(authLog)
    .where(and(eq(authLog.ip, ip), eq(authLog.event, "login_failed"), reset ? gt(authLog.at, reset.at) : undefined));
  return row?.n ?? 0;
}

/** 계정 전체로 최근 1시간(마지막 unlock 뒤) 20번 넘게 틀렸나 */
async function globallyClosed(db: Db, now: Date): Promise<boolean> {
  const [unlocked] = await db
    .select({ at: authLog.at })
    .from(authLog)
    .where(eq(authLog.event, "unlock"))
    .orderBy(desc(authLog.at))
    .limit(1);
  const since = new Date(Math.max(now.getTime() - LIMITS.globalWindowMs, unlocked ? unlocked.at.getTime() : 0));
  const [row] = await db
    .select({ n: count() })
    .from(authLog)
    .where(and(eq(authLog.event, "login_failed"), gt(authLog.at, since)));
  return (row?.n ?? 0) >= LIMITS.globalFailures;
}

// ── 밴 ─────────────────────────────────────────────────

export async function listBans(db: Db): Promise<BanView[]> {
  const rows = await db.select().from(loginBans).orderBy(desc(loginBans.bannedAt));
  return rows.map((r) => ({ ip: r.ip, banned_at: r.bannedAt.toISOString(), failures: r.failures, country: r.country }));
}

/** 밴 풀기 — 그 IP의 틀린 횟수도 여기서부터 다시 센다. */
export async function unban(db: Db, ip: string, by: By, now = new Date()): Promise<boolean> {
  const done = await db.delete(loginBans).where(eq(loginBans.ip, ip)).returning({ ip: loginBans.ip });
  if (done.length === 0) return false;
  await audit(db, { event: "unban", at: now, ip, by });
  return true;
}

/** 계정 전체 잠금 풀기 — 틀린 시도 기록은 지우지 않고(감사 로그), 여기서부터 다시 센다. */
export async function unlock(db: Db, by: By, now = new Date()): Promise<void> {
  await audit(db, { event: "unlock", at: now, by });
}

// ── 세션 ────────────────────────────────────────────────

/** 요청마다 — 살아 있는 세션이면 그 기기를, 아니면 null. 쓰면 만료가 30일 뒤로 밀린다. */
export async function authenticate(db: Db, token: string, now = new Date()): Promise<AuthContext | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [row] = await db
    .select({ id: sessions.id, lastSeenAt: sessions.lastSeenAt, expiresAt: sessions.expiresAt, deviceId: devices.id, actor: devices.actor })
    .from(sessions)
    .innerJoin(devices, eq(devices.id, sessions.deviceId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now)));
  if (!row) return null;

  let expiresAt = row.expiresAt;
  if (now.getTime() - row.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
    expiresAt = later(now, SESSION_IDLE_MS);
    await db.update(sessions).set({ lastSeenAt: now, expiresAt }).where(eq(sessions.id, row.id));
  }
  return { sessionId: row.id, device: { id: row.deviceId, actor: row.actor }, expiresAt };
}

export async function listSessions(db: Db, currentId: string | null, now = new Date()): Promise<SessionView[]> {
  const rows = await db
    .select({ s: sessions, actor: devices.actor })
    .from(sessions)
    .innerJoin(devices, eq(devices.id, sessions.deviceId))
    .where(and(isNull(sessions.revokedAt), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.lastSeenAt));
  return rows.map(({ s, actor }) => ({
    id: s.id,
    device: s.deviceId,
    actor,
    created_at: s.createdAt.toISOString(),
    last_seen_at: s.lastSeenAt.toISOString(),
    expires_at: s.expiresAt.toISOString(),
    current: s.id === currentId,
  }));
}

export async function logout(db: Db, auth: AuthContext, now = new Date()): Promise<void> {
  await db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, auth.sessionId));
  await audit(db, { event: "logout", at: now, device: auth.device.id, by: auth.device.id, detail: { session: auth.sessionId } });
}

/** 세션 끝내기 — id나 기기 이름으로, 또는 전부. 끝낸 수를 돌려준다. */
export async function revokeSessions(
  db: Db,
  target: { id: string } | { device: string } | { all: true },
  by: By,
  now = new Date(),
): Promise<number> {
  const alive = isNull(sessions.revokedAt);
  const where = "id" in target ? and(alive, eq(sessions.id, target.id)) : "device" in target ? and(alive, eq(sessions.deviceId, target.device)) : alive;
  const done = await db.update(sessions).set({ revokedAt: now }).where(where).returning({ id: sessions.id, device: sessions.deviceId });
  for (const s of done) await audit(db, { event: "session_revoked", at: now, device: s.device, by, detail: { session: s.id } });
  return done.length;
}

// ── 계정 · 지역 스위치 ─────────────────────────────────────

export const MIN_PASSWORD_LENGTH = 12;

export async function setOwner(db: Db, username: string, password: string, by: By, now = new Date()): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`비밀번호는 ${MIN_PASSWORD_LENGTH}자 이상`);
  const passwordHash = await hashPassword(password);
  await db
    .insert(owner)
    .values({ id: 1, username, passwordHash, updatedAt: now })
    .onConflictDoUpdate({ target: owner.id, set: { username, passwordHash, updatedAt: now } });
  await audit(db, { event: "password_set", at: now, by });
}

async function readPolicy(db: Db): Promise<PolicyRow> {
  const [row] = await db.select().from(loginPolicy).where(eq(loginPolicy.id, 1));
  // 줄이 없으면 가장 좁은 기본값(kr)
  return row ?? { mode: "kr", allowIps: [], openUntil: null };
}

export async function getPolicy(db: Db, now = new Date()): Promise<LoginPolicyView> {
  const row = await readPolicy(db);
  const mode = effectiveMode(row, now);
  return { mode, allow_ips: row.allowIps, open_until: mode === "open" && row.openUntil ? row.openUntil.toISOString() : null };
}

export async function setPolicy(db: Db, update: LoginPolicyUpdate, by: By, now = new Date()): Promise<LoginPolicyView> {
  const set =
    update.mode === "kr"
      ? { mode: "kr" as const, openUntil: null }
      : update.mode === "allowlist"
        ? { mode: "allowlist" as const, allowIps: update.allow_ips, openUntil: null }
        : { mode: "open" as const, openUntil: later(now, update.hours * 60 * 60_000) };
  await db
    .insert(loginPolicy)
    .values({ id: 1, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: loginPolicy.id, set: { ...set, updatedAt: now } });
  await audit(db, { event: "policy_set", at: now, by, detail: { ...update } });
  return getPolicy(db, now);
}
