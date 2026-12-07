// 로그인 · 세션 시험 — 실제 DB(sob_test). 시각을 직접 넘겨 30일 · 15분 · 24시간을 옮겨 가며 본다.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { authenticate, listBans, listSessions, login, logout, readLog, revokeSessions, setOwner, setPolicy, unban, unlock } from "../src/auth/auth.js";
import type { Client } from "../src/auth/place.js";
import type { Db } from "../src/db/client.js";
import { devices, owner, sessions } from "../src/db/schema.js";
import { ingestEnvelope } from "../src/ingest/ingest.js";
import { clear, fixture, openTestDb, send } from "./db.js";

const PASSWORD = "fictional-test-password"; // 지어낸 시험용
const T0 = new Date("2026-12-08T09:00:00+09:00");
const plus = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const KR: Client = { ip: "203.0.113.10", country: "KR", local: false };
const US: Client = { ip: "198.51.100.7", country: "US", local: false };
const kr = (n: number): Client => ({ ip: `203.0.113.${n}`, country: "KR", local: false });
const req = (extra: Record<string, unknown> = {}) => ({ username: "tester", password: PASSWORD, device: "ipad", ...extra });

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await openTestDb());
});
afterAll(async () => {
  await close?.();
});
beforeEach(async () => {
  await clear(db);
  await setOwner(db, "tester", PASSWORD, "server", T0);
});

async function tokenOf(outcome: Awaited<ReturnType<typeof login>>): Promise<string> {
  if (outcome.status !== 200) throw new Error(`로그인 실패: ${outcome.body.error}`);
  return outcome.body.token;
}

describe("로그인", () => {
  it("세션 토큰을 주고, 처음 보는 기기는 '나' 기기로 등록된다 — DB엔 토큰 원문이 없다", async () => {
    const outcome = await login(db, req(), KR, T0);
    expect(outcome).toMatchObject({ status: 200, body: { device: "ipad", actor: "me", expires_at: plus(30 * DAY).toISOString() } });
    const token = await tokenOf(outcome);
    expect(await authenticate(db, token, T0)).toMatchObject({ device: { id: "ipad", actor: "me" } });
    expect((await db.select().from(devices).where(eq(devices.id, "ipad")))[0]?.actor).toBe("me");
    const [row] = await db.select().from(sessions);
    expect(row?.tokenHash).not.toContain(token.slice(4));
    expect(row?.createdIp).toBe(KR.ip);
  });

  it("미리 적어 둔 AI 기기로 로그인하면 그 세션은 AI 것", async () => {
    expect(await login(db, req({ device: "mac-digester" }), KR, T0)).toMatchObject({ status: 200, body: { actor: "auto" } });
  });

  it("같은 기기로 다시 로그인하면 옛 세션은 끝난다", async () => {
    const first = await tokenOf(await login(db, req(), KR, T0));
    const second = await tokenOf(await login(db, req(), KR, plus(MIN)));
    expect(await authenticate(db, first, plus(MIN))).toBeNull();
    expect(await authenticate(db, second, plus(MIN))).not.toBeNull();
  });

  it("틀린 아이디 · 틀린 비밀번호 · 계정 없음은 모두 같은 답", async () => {
    const wrong = { status: 401, body: { error: "아이디나 비밀번호가 틀림" } };
    expect(await login(db, req({ password: "nope" }), KR, T0)).toEqual(wrong);
    expect(await login(db, req({ username: "someone" }), kr(2), T0)).toEqual(wrong);
    await db.delete(owner);
    expect(await login(db, req(), kr(3), T0)).toEqual(wrong);
  });

  it("틀린 모양은 400 — 기기 이름 규칙", async () => {
    expect(await login(db, req({ device: "My iPad" }), KR, T0)).toMatchObject({ status: 400 });
  });
});

describe("밴 — 같은 IP가 5번 틀리면", () => {
  it("맞는 비밀번호도 막히고, 한 달이 지나도 안 풀린다 — 다른 IP는 된다", async () => {
    for (let i = 0; i < 5; i++) await login(db, req({ password: "nope" }), KR, plus(i * DAY)); // 며칠에 걸쳐 틀려도 센다
    expect(await login(db, req(), KR, plus(5 * DAY))).toEqual({ status: 403, body: { error: "이 IP는 로그인이 막혔음" } });
    expect(await login(db, req(), KR, plus(40 * DAY))).toMatchObject({ status: 403 });
    expect(await login(db, req(), kr(2), plus(5 * DAY))).toMatchObject({ status: 200 });
    expect(await listBans(db)).toEqual([{ ip: KR.ip, banned_at: plus(4 * DAY).toISOString(), failures: 5, country: "KR" }]);
  });

  it("풀어 주면 들어올 수 있고, 틀린 횟수는 처음부터 다시 센다", async () => {
    for (let i = 0; i < 5; i++) await login(db, req({ password: "nope" }), KR, plus(i * MIN));
    expect(await unban(db, KR.ip, "server", plus(10 * MIN))).toBe(true);
    expect(await unban(db, KR.ip, "server", plus(10 * MIN))).toBe(false);
    await login(db, req({ password: "nope" }), KR, plus(11 * MIN)); // 풀린 뒤 한 번 틀림 — 밴 아님
    expect(await login(db, req(), KR, plus(12 * MIN))).toMatchObject({ status: 200 });
  });

  it("맞히면 그 IP의 틀린 횟수는 다시 센다 — 4번 틀리고 맞히고 4번 틀려도 밴 아님", async () => {
    for (let i = 0; i < 4; i++) await login(db, req({ password: "nope" }), KR, plus(i * MIN));
    await login(db, req(), KR, plus(4 * MIN));
    for (let i = 5; i < 9; i++) await login(db, req({ password: "nope" }), KR, plus(i * MIN));
    expect(await login(db, req(), KR, plus(9 * MIN))).toMatchObject({ status: 200 });
    expect(await listBans(db)).toEqual([]);
  });

  it("밴은 로그인에만 — 이미 로그인된 세션은 계속 쓴다", async () => {
    const token = await tokenOf(await login(db, req(), KR, T0));
    for (let i = 1; i <= 5; i++) await login(db, req({ password: "nope", device: "phone" }), KR, plus(i * MIN));
    expect(await authenticate(db, token, plus(10 * MIN))).not.toBeNull();
  });
});

describe("계정 전체 잠금 — 1시간에 20번", () => {
  it("IP를 바꿔 가며 틀리면 어느 IP든 닫힌다 — 1시간 지나거나 서버 명령(unlock)으로 열린다", async () => {
    for (let i = 0; i < 20; i++) await login(db, req({ password: "nope" }), kr(100 + i), plus(i * MIN));
    expect(await login(db, req(), kr(200), plus(21 * MIN))).toMatchObject({ status: 429 });
    expect(await login(db, req(), kr(200), plus(81 * MIN))).toMatchObject({ status: 200 }); // 첫 실패에서 1시간 넘게 지나 20번 아래
    for (let i = 0; i < 20; i++) await login(db, req({ password: "nope" }), kr(150 + i), plus((90 + i) * MIN));
    expect(await login(db, req(), kr(201), plus(111 * MIN))).toMatchObject({ status: 429 });
    await unlock(db, "server", plus(112 * MIN));
    expect(await login(db, req(), kr(201), plus(113 * MIN))).toMatchObject({ status: 200 });
  });
});

describe("감사 로그", () => {
  it("로그인 · 실패 · 밴 · 지역 · 로그아웃 · 설정 바꿈이 한 줄씩 — 누가, 어디서, 어떤 앱으로", async () => {
    await login(db, req({ password: "nope" }), US, T0, { userAgent: "SoB-iOS/0.1" }); // 지역에서 막힘
    await login(db, req({ password: "nope" }), KR, plus(MIN), { userAgent: "SoB-iOS/0.1" });
    const token = await tokenOf(await login(db, req(), KR, plus(2 * MIN), { userAgent: "SoB-iOS/0.1" }));
    const auth = (await authenticate(db, token, plus(2 * MIN)))!;
    await setPolicy(db, { mode: "open", hours: 2 }, "ipad", plus(3 * MIN));
    await logout(db, auth, plus(4 * MIN));
    for (let i = 0; i < 5; i++) await login(db, req({ password: "nope" }), kr(9), plus((5 + i) * MIN));

    const log = (await readLog(db)).reverse();
    expect(log.map((l) => `${l.event}:${l.device ?? "-"}:${l.by ?? "-"}`)).toEqual([
      "password_set:-:server",
      "login_place:ipad:-",
      "login_failed:ipad:-",
      "login_ok:ipad:-",
      "policy_set:-:ipad",
      "logout:ipad:ipad",
      ...Array(5).fill("login_failed:ipad:-"),
      "ban:ipad:system",
    ]);
    expect(log[1]).toMatchObject({ ip: US.ip, country: "US", user_agent: "SoB-iOS/0.1" });
    expect(log[4]?.detail).toEqual({ mode: "open", hours: 2 });
    expect(log.at(-1)?.detail).toEqual({ failures: 5 });
    // 비밀번호 · 토큰은 어디에도 남지 않는다
    const all = JSON.stringify(log);
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(token);
  });

  it("세션을 끝낸 일도 누가 끝냈는지와 함께", async () => {
    await tokenOf(await login(db, req({ device: "phone" }), KR, T0));
    expect(await revokeSessions(db, { device: "phone" }, "ipad", plus(MIN))).toBe(1);
    expect((await readLog(db, { limit: 1 }))[0]).toMatchObject({ event: "session_revoked", device: "phone", by: "ipad" });
  });
});

describe("지역 스위치 — 로그인에만", () => {
  it("kr(기본) — 한국만", async () => {
    expect(await login(db, req(), US, T0)).toMatchObject({ status: 403 });
    expect(await login(db, req(), KR, T0)).toMatchObject({ status: 200 });
  });

  it("allowlist — 목록 안이면 해외도, 목록 밖이면 한국도 안 됨", async () => {
    await setPolicy(db, { mode: "allowlist", allow_ips: ["198.51.100.0/24"] }, "server", T0);
    expect(await login(db, req(), US, T0)).toMatchObject({ status: 200 });
    expect(await login(db, req(), KR, T0)).toMatchObject({ status: 403 });
  });

  it("open — 24시간 뒤 저절로 kr", async () => {
    expect(await setPolicy(db, { mode: "open", hours: 24 }, "server", T0)).toMatchObject({ mode: "open", open_until: plus(DAY).toISOString() });
    expect(await login(db, req(), US, plus(60 * MIN))).toMatchObject({ status: 200 });
    expect(await login(db, req(), US, plus(DAY + MIN))).toMatchObject({ status: 403 });
  });

  it("이미 로그인된 기기는 지역과 상관없이 쓴다 — 세션 검사는 지역을 보지 않는다", async () => {
    const token = await tokenOf(await login(db, req(), KR, T0));
    await setPolicy(db, { mode: "allowlist", allow_ips: ["192.0.2.1"] }, "server", T0);
    expect(await authenticate(db, token, plus(MIN))).not.toBeNull();
  });

  it("맥 안(개발)은 건너뛰고, Cloudflare를 거치지 않은 요청은 거절", async () => {
    expect(await login(db, req(), { ip: "127.0.0.1", country: null, local: true }, T0)).toMatchObject({ status: 200 });
    expect(await login(db, req(), null, T0)).toMatchObject({ status: 403 });
  });
});

describe("세션", () => {
  it("30일 안 쓰면 끝나고, 쓰면 그때부터 다시 30일", async () => {
    const token = await tokenOf(await login(db, req(), KR, T0));
    expect(await authenticate(db, token, plus(20 * DAY))).not.toBeNull(); // 여기서 연장
    expect(await authenticate(db, token, plus(45 * DAY))).not.toBeNull(); // 마지막 사용에서 25일
    expect(await authenticate(db, token, plus(76 * DAY))).toBeNull(); // 마지막 사용에서 31일
  });

  it("목록(지금 세션 표시) · id로 끝내기 · 기기 이름으로 끝내기", async () => {
    const ipad = await tokenOf(await login(db, req(), KR, T0));
    const phone = await tokenOf(await login(db, req({ device: "phone" }), KR, T0));
    const me = await authenticate(db, ipad, T0);
    const list = await listSessions(db, me!.sessionId, T0);
    expect(list.map((s) => `${s.device}:${s.current}`).sort()).toEqual(["ipad:true", "phone:false"]);

    expect(await revokeSessions(db, { id: me!.sessionId }, "server", T0)).toBe(1);
    expect(await authenticate(db, ipad, T0)).toBeNull();
    expect(await revokeSessions(db, { device: "phone" }, "server", T0)).toBe(1);
    expect(await authenticate(db, phone, T0)).toBeNull();
  });

  it("엉뚱한 토큰", async () => {
    expect(await authenticate(db, "sob_nope", T0)).toBeNull();
    expect(await authenticate(db, "Bearer something", T0)).toBeNull();
  });
});

describe("/ingest — 로그인한 기기로만", () => {
  it("묶음의 기기가 로그인한 기기와 다르면 통째로 403", async () => {
    const outcome = await ingestEnvelope(db, fixture("01-phone-bookmark.json"), { as: "ipad" });
    expect(outcome).toEqual({ status: 403, body: { error: "묶음의 기기(phone)가 로그인한 기기(ipad)와 다름" } });
  });

  it("AI 기기는 지우기 · 공개 범위 바꾸기 · blog 공개 저장을 못 한다", async () => {
    await send(db, fixture("01-phone-bookmark.json"));
    const BOOKMARK = "01JFB3M7Q2K8X5N4R6T9V0W1YZ";
    const at = "2026-12-08T10:00:00+09:00";
    const { results } = await send(db, {
      schema: 1,
      device: "mac-digester",
      sent_at: at,
      items: [
        { id: "01JFE1D1D1D1D1D1D1D1D1D1D1", kind: "event", ref: BOOKMARK, created_at: at, type: "delete" },
        { id: "01JFE1D1D1D1D1D1D1D1D1D1D2", kind: "event", ref: BOOKMARK, created_at: at, type: "visibility", change: { visibility: "blog" } },
        { id: "01JFE1N1N1N1N1N1N1N1N1N1N1", kind: "note", created_at: at, source: "digester:test", body: "공개 메모", visibility: "blog" },
      ],
    });
    expect(results.map((r) => r.reason)).toEqual([
      "AI 기기는 지우기를 못 함 — 작업자(mac-digester)",
      "AI 기기는 공개 범위 바꾸기를 못 함 — 작업자(mac-digester)",
      "AI 기기는 blog 공개로 저장할 수 없음 — 공개는 내가 정한다",
    ]);
  });
});
