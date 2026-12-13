// POST /ingest의 본체 — Nest에 기대지 않는 순수 함수라 실제 DB에 대고 바로 시험한다.
// 저장 규칙(C안): revisions에 판을 INSERT하고 entries를 지금 판으로 맞춘다. 항목마다 트랜잭션 하나.
import {
  checkEnvelope,
  type Entry,
  type Event,
  type IngestError,
  type IngestResponse,
  type IngestResult,
} from "@sob/contract";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import { devices, digestJobs, entries, events, revisions, sourceTexts } from "../db/schema.js";
import { refreshState } from "../state/refresh.js";
import { contentHash } from "./hash.js";
import { urlKey } from "./url-key.js";

type Device = typeof devices.$inferSelect;
type Outcome = Pick<IngestResult, "result" | "ref">;

export type IngestOutcome = { status: 200; body: IngestResponse } | { status: 400 | 403; body: IngestError };

/** 항목을 거절할 때 던진다 — 이유는 그대로 답에 실린다. */
class Rejection extends Error {}

const UNIQUE_VIOLATION = "23505";

/** as: 로그인한 기기 — 묶음의 device가 이와 다르면 통째로 403(남의 이름으로 보내지 못하게). */
export async function ingestEnvelope(db: Db, input: unknown, { as }: { as?: string } = {}): Promise<IngestOutcome> {
  const checked = checkEnvelope(input);
  if (!checked.ok) return { status: 400, body: { error: checked.reason } };
  if (as !== undefined && checked.device !== as) {
    return { status: 403, body: { error: `묶음의 기기(${checked.device})가 로그인한 기기(${as})와 다름` } };
  }

  const [device] = await db.select().from(devices).where(eq(devices.id, checked.device));
  if (!device) return { status: 400, body: { error: `등록 안 된 기기: ${checked.device}` } };
  await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, device.id));

  const results: IngestResult[] = [];
  // 순서대로 처리한다 — 같은 묶음 안에서 기록을 먼저 보내고 그 기록의 사건을 뒤에 보낼 수 있게.
  for (const item of checked.items) {
    if (!item.ok) {
      results.push({ index: item.index, id: item.id, result: "rejected", reason: item.reason });
      continue;
    }
    const { index, item: data } = item;
    try {
      const outcome = await withRetry(() =>
        db.transaction((tx) => (data.kind === "event" ? applyEvent(tx, data, device) : applyEntry(tx, data, device))),
      );
      results.push({ index, id: data.id, ...outcome });
    } catch (error) {
      if (error instanceof Rejection) {
        results.push({ index, id: data.id, result: "rejected", reason: error.message });
      } else {
        console.error(`[ingest] ${data.id} 처리 실패`, error);
        results.push({ index, id: data.id, result: "rejected", reason: "서버 오류 — 잠시 뒤 다시 보내 주세요" });
      }
    }
  }
  return { status: 200, body: { results } };
}

/** 같은 id가 동시에 들어와 부딪히면 한 번 더 — 두 번째에는 "이미 있음"으로 판정된다. */
async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (pgCode(error) === UNIQUE_VIOLATION) return run();
    throw error;
  }
}

function pgCode(error: unknown): string | undefined {
  const cause = error instanceof Error && "cause" in error ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : undefined;
}

// ── 기록 ───────────────────────────────────────────────

/** 기록을 entries 칸과 payload로 나눈다. created_at은 entries에만 둔다. */
function splitContent(item: Entry) {
  const { id: _id, kind: _kind, created_at: _createdAt, title, ...rest } = item;
  const body = "body" in rest ? rest.body : undefined;
  const url = "url" in rest ? rest.url : undefined;
  const { body: _body, url: _url, ...payload } = rest as Record<string, unknown>;
  return { title: title ?? null, body: body ?? null, url: url ?? null, payload };
}

async function applyEntry(tx: Tx, item: Entry, device: Device): Promise<Outcome> {
  if (device.actor !== "me" && item.visibility === "blog") {
    throw new Rejection("AI 기기는 blog 공개로 저장할 수 없음 — 공개는 내가 정한다");
  }
  if (item.kind === "digest") {
    // 요약하는 사이 북마크가 지워졌으면 받지 않는다 — 지운 내용이 요약본으로 되살아나지 않게.
    const [target] = await tx.select({ deletedAt: entries.deletedAt }).from(entries).where(eq(entries.id, item.ref)).for("update");
    if (target?.deletedAt) throw new Rejection("지워진 기록에는 요약본을 붙일 수 없음");
  }
  const hash = contentHash(item);
  const content = splitContent(item);
  const key = item.kind === "bookmark" ? urlKey(item.url) : null;

  const [existing] = await tx
    .select({ kind: entries.kind, hash: entries.hash, rev: entries.rev, deletedAt: entries.deletedAt })
    .from(entries)
    .where(eq(entries.id, item.id))
    .for("update");

  if (!existing) {
    if (item.kind === "bookmark" && key) {
      const merged = await mergeIntoSameUrl(tx, item, key, device);
      if (merged) return merged;
    }
    await tx.insert(entries).values({
      id: item.id,
      kind: item.kind,
      ...content,
      hash,
      urlKey: key,
      rev: 1,
      createdAt: new Date(item.created_at),
      firstDevice: device.id,
    });
    await tx.insert(revisions).values({ entryId: item.id, rev: 1, ...content, hash, device: device.id });
    await refreshState(tx, item.id);
    await enqueueJobs(tx, item, device);
    return { result: "created" };
  }

  if (existing.kind !== item.kind) throw new Rejection(`종류는 바꿀 수 없음 — 이미 ${existing.kind}로 있음`);
  if (existing.deletedAt) throw new Rejection("지워진 기록이라 다시 쓸 수 없음 — 새 id로 보내 주세요");
  if (existing.hash === hash) return { result: "exists" };

  const rev = existing.rev + 1;
  await tx.insert(revisions).values({ entryId: item.id, rev, ...content, hash, device: device.id });
  await tx.update(entries).set({ ...content, hash, urlKey: key, rev }).where(eq(entries.id, item.id));
  // 처음 넣은 축 · 주제 · 태그가 바뀌었을 수 있다
  await refreshState(tx, item.id);
  return { result: "revised" };
}

/**
 * 같은 URL을 또 저장하면 새 북마크를 만들지 않고 기존 북마크에 "다시 저장함" 사건을 남긴다(12-03).
 * 사건 id로 들어온 북마크의 id를 그대로 쓴다 — 기기가 다시 보내도 두 번 쌓이지 않게.
 */
async function mergeIntoSameUrl(
  tx: Tx,
  item: Extract<Entry, { kind: "bookmark" }>,
  key: string,
  device: Device,
): Promise<Outcome | null> {
  const [same] = await tx
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.urlKey, key), eq(entries.kind, "bookmark"), isNull(entries.deletedAt)))
    .orderBy(entries.createdAt)
    .limit(1);
  if (!same) return null;

  const [already] = await tx.select({ id: events.id }).from(events).where(eq(events.id, item.id));
  if (!already) {
    await tx.insert(events).values({
      id: item.id,
      ref: same.id,
      type: "resaved",
      change: {},
      note: item.note ?? null,
      device: device.id,
      createdAt: new Date(item.created_at),
    });
    await refreshState(tx, same.id);
  }
  return { result: "exists", ref: same.id };
}

/**
 * 대기열에 일감 넣기 (처리는 맥 작업자 tools/digester).
 * - 북마크 → digest(요약 + 분류)
 * - 축 · 주제 · 태그 중 빈 칸이 있는 기록 → classify(깔때기). 요약본 · 주제는 빼고, 작업자(auto)가 보낸 건 넣지 않는다.
 */
async function enqueueJobs(tx: Tx, item: Entry, device: Device): Promise<void> {
  if (device.actor !== "me") return;
  let task: "digest" | "classify" | null = null;
  if (item.kind === "bookmark") task = "digest";
  else if (item.kind !== "digest" && item.kind !== "topic") {
    const empty = [item.axes, item.topics, item.tags].some((list) => !list || list.length === 0);
    if (empty) task = "classify";
  }
  if (task) await tx.insert(digestJobs).values({ entryId: item.id, task }).onConflictDoNothing();
}

// ── 사건 ───────────────────────────────────────────────

async function applyEvent(tx: Tx, event: Event, device: Device): Promise<Outcome> {
  const [already] = await tx.select({ id: events.id }).from(events).where(eq(events.id, event.id));
  if (already) return { result: "exists" };

  const [target] = await tx
    .select({ kind: entries.kind, deletedAt: entries.deletedAt })
    .from(entries)
    .where(eq(entries.id, event.ref))
    .for("update");
  if (!target) throw new Rejection("가리키는 기록(ref)이 없음 — 기록을 먼저 보내 주세요");
  if (target.deletedAt) throw new Rejection("지워진 기록에는 사건을 남길 수 없음");

  if (event.type === "status" && target.kind !== "topic") {
    throw new Rejection(`${target.kind}에는 상태가 없음 — 상태는 주제(topic)에만, 봤는지는 viewed 사건으로`);
  }
  if ((event.type === "delete" || event.type === "visibility") && device.actor !== "me") {
    throw new Rejection(`AI 기기는 ${event.type === "delete" ? "지우기" : "공개 범위 바꾸기"}를 못 함 — 작업자(${device.id})`);
  }
  if ((event.type === "viewed" || event.type === "hype") && device.actor !== "me") {
    throw new Rejection(`${event.type}는 나만 보낼 수 있음 — 작업자(${device.id})는 못 보냄`);
  }
  if (event.type === "resaved" && target.kind !== "bookmark") throw new Rejection("resaved는 북마크에만");

  if (event.type === "delete") {
    const purged = await purge(tx, event.ref);
    // 지우기는 "남는 건 id뿐"이라 사건의 메모도 남기지 않는다.
    await tx.insert(events).values({ id: event.id, ref: event.ref, type: "delete", change: {}, note: null, device: device.id, createdAt: new Date(event.created_at) });
    // 지우기 사건까지 들어간 뒤에 접어야 다시 접은 결과와 같다.
    for (const target of purged) await refreshState(tx, target);
    return { result: "created" };
  }

  await tx.insert(events).values({
    id: event.id,
    ref: event.ref,
    type: event.type,
    change: "change" in event ? event.change : {},
    note: event.note ?? null,
    device: device.id,
    createdAt: new Date(event.created_at),
  });
  await refreshState(tx, event.ref);
  return { result: "created" };
}

/**
 * 실제로 지운다 — 지금 보기와 장부의 본문, 원문, 사건의 메모와 바뀐 값, 열린 일감.
 * 그 북마크의 요약본(digest)도 같이 지운다. 남는 건 id · 종류 · 판 번호 · 지문뿐이다.
 */
async function purge(tx: Tx, id: string): Promise<string[]> {
  const digests = await tx
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.kind, "digest"), sql`${entries.payload}->>'ref' = ${id}`, isNull(entries.deletedAt)));
  const ids = [id, ...digests.map((d) => d.id)];

  const blank = { title: null, body: null, url: null, payload: {} };
  await tx.update(entries).set({ ...blank, urlKey: null, deletedAt: new Date() }).where(inArray(entries.id, ids));
  await tx.update(revisions).set(blank).where(inArray(revisions.entryId, ids));
  await tx.update(events).set({ note: null, change: {} }).where(inArray(events.ref, ids));
  await tx.delete(sourceTexts).where(inArray(sourceTexts.entryId, ids));
  await tx
    .update(digestJobs)
    .set({ state: "canceled", updatedAt: new Date() })
    .where(and(inArray(digestJobs.entryId, ids), inArray(digestJobs.state, ["queued", "taken"])));
  return ids;
}
