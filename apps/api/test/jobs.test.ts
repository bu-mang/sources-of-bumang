// 대기열 시험 — 실제 DB(sob_test). 시각을 넘겨 잠금 · 쉬는 시간을 옮겨 가며 본다.
import type { FinishRequest } from "@sob/contract";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import type { Db } from "../src/db/client.js";
import { requireWorker } from "../src/auth/auth.guard.js";
import { digestJobs, sourceTexts } from "../src/db/schema.js";
import { LEASE_MS, RETRY_AFTER_MS, claimJob, finishJob, jobsStatus, retryFailed } from "../src/jobs/jobs.js";
import { getEntry } from "../src/read/entries.js";
import { clear, openTestDb, send } from "./db.js";

const W = "mac-digester";
const T0 = new Date("2030-01-01T09:00:00+09:00");
const plus = (ms: number) => new Date(T0.getTime() + ms);
const ULID = (n: number) => `01JFE00000000000000000000${n}`;
const bookmark = (n: number) => ({ id: ULID(n), kind: "bookmark", url: `https://example.com/${n}`, created_at: "2026-12-01T10:00:00+09:00", source: "test", note: "지어낸 메모" });
const envelope = (items: unknown[], device = "phone") => ({ schema: 1, device, sent_at: "2026-12-01T10:00:00+09:00", items });
const event = (n: number, ref: number, type: string, change?: unknown) => ({ id: ULID(n), kind: "event", ref: ULID(ref), type, created_at: "2026-12-01T11:00:00+09:00", ...(change ? { change } : {}) });

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await openTestDb());
});
afterAll(async () => {
  await close?.();
});
beforeEach(() => clear(db));

const claim = async (ms = 0, entryId?: string) => (await claimJob(db, W, { now: plus(ms), entryId })).job;
const finish = (job: { id: number; attempt: number }, req: Record<string, unknown>, ms = 0, worker = W) =>
  finishJob(db, worker, job.id, { attempt: job.attempt, ...req } as FinishRequest, plus(ms));

describe("집기", () => {
  it("기다린 순서대로 하나씩, 기록 내용과 고를 주제 · 태그를 같이 준다", async () => {
    await send(db, envelope([
      { id: ULID(8), kind: "topic", title: "이야기 만들기", slug: "story-craft", status: "active", created_at: "2026-12-01T09:00:00+09:00", source: "test" },
      { ...bookmark(1), tags: ["강의"] },
      bookmark(2),
    ]));
    const first = await claimJob(db, W, { now: T0 });
    expect(first.job).toMatchObject({ task: "digest", attempt: 1, entry: { id: ULID(1), note: "지어낸 메모", tags: { value: ["강의"], by: "me" }, axes: { value: [], by: null } } });
    expect(first.choices).toEqual({ topics: [{ slug: "story-craft", title: "이야기 만들기", status: "active" }], tags: ["강의"] });
    expect((await claim())?.entry.id).toBe(ULID(2));
    expect(await claimJob(db, W, { now: T0 })).toEqual({ job: null, choices: null });
  });

  it("동시에 집어도 같은 일감을 둘이 집지 않는다", async () => {
    await send(db, envelope([1, 2, 3].map(bookmark)));
    const got = await Promise.all([claim(), claim(), claim(), claim()]);
    const ids = got.filter(Boolean).map((j) => j!.entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect((await jobsStatus(db)).taken).toBe(ids.length);
  });

  it("기록을 짚어서 집을 수 있다", async () => {
    await send(db, envelope([bookmark(1), bookmark(2)]));
    expect((await claim(0, ULID(2)))?.entry.id).toBe(ULID(2));
    expect(await claim(0, ULID(2))).toBeNull();
  });

  it("잠금이 풀리면 다시 나오고, 잡은 채로 세 번 끊기면 멈춘다", async () => {
    await send(db, envelope([bookmark(1)]));
    expect((await claim())?.attempt).toBe(1);
    expect(await claim(LEASE_MS - 1)).toBeNull();
    expect((await claim(LEASE_MS + 1))?.attempt).toBe(2);
    expect((await claim(2 * LEASE_MS + 2))?.attempt).toBe(3);
    expect(await claim(3 * LEASE_MS + 3)).toBeNull();
    expect(await jobsStatus(db)).toMatchObject({ failed: 1, failures: [{ entry_id: ULID(1), error: "작업이 중간에 끊김" }] });
  });
});

describe("끝내기", () => {
  it("done — 원문을 비공개로 쌓고, 조회 답에는 싣지 않는다", async () => {
    await send(db, envelope([bookmark(1)]));
    const job = (await claim())!;
    expect(await finish(job, { outcome: "done", source: { method: "transcript", text: "지어낸 자막" } })).toEqual({ state: "done" });
    expect(await db.select().from(sourceTexts)).toMatchObject([{ entryId: ULID(1), text: "지어낸 자막", method: "transcript" }]);
    expect(JSON.stringify(await getEntry(db, ULID(1)))).not.toContain("지어낸 자막");
    expect(await claim(LEASE_MS * 10)).toBeNull();
  });

  it("retry — 한 시간 쉬고 다시, 세 번째면 이유를 남기고 멈춘다. 되살리면 처음부터", async () => {
    await send(db, envelope([bookmark(1)]));
    let t = 0;
    for (const state of ["queued", "queued", "failed"]) {
      const job = (await claim(t))!;
      expect(await finish(job, { outcome: "retry", error: "자막을 못 받음" }, t)).toEqual({ state });
      expect(await claim(t + RETRY_AFTER_MS - 1)).toBeNull();
      t += RETRY_AFTER_MS + 1;
    }
    expect((await jobsStatus(db)).failures[0]?.error).toBe("자막을 못 받음");
    expect(await retryFailed(db, plus(t))).toBe(1);
    expect((await claim(t))?.attempt).toBe(1);
  });

  it("give_up은 바로 멈추고, release는 횟수를 세지 않고 바로 돌려놓는다", async () => {
    await send(db, envelope([bookmark(1), bookmark(2)]));
    expect(await finish((await claim())!, { outcome: "give_up", error: "지워진 영상" })).toEqual({ state: "failed" });
    expect(await finish((await claim())!, { outcome: "release", error: "Claude 사용 한도" })).toEqual({ state: "queued" });
    expect((await claim())?.attempt).toBe(1);
  });

  it("잠금을 잃은 쪽 · 다른 작업자 · 이미 끝난 일감은 끝낼 수 없다", async () => {
    await send(db, envelope([bookmark(1)]));
    const old = (await claim())!;
    const now = (await claim(LEASE_MS + 1))!;
    expect(await finish(old, { outcome: "done" })).toEqual({ lost: true });
    expect(await finish(now, { outcome: "done" }, 0, "other")).toEqual({ lost: true });
    expect(await finish(now, { outcome: "done" })).toEqual({ state: "done" });
    expect(await finish(now, { outcome: "done" })).toEqual({ lost: true });
    expect(await finish({ id: 999, attempt: 1 }, { outcome: "done" })).toEqual({ lost: true });
  });

  it("일하는 사이 기록을 지우면 원문이 다시 쌓이지 않는다", async () => {
    await send(db, envelope([bookmark(1)]));
    const job = (await claim())!;
    await send(db, envelope([event(5, 1, "delete")]));
    expect(await finish(job, { outcome: "done", source: { method: "article", text: "남으면 안 됨" } })).toEqual({ lost: true });
    expect(await db.select().from(sourceTexts)).toEqual([]);
    const digest = { id: ULID(6), kind: "digest", ref: ULID(1), body: "남으면 안 됨", made_by: "test", depth: "deep", created_at: "2026-12-01T12:00:00+09:00", source: "test" };
    expect((await send(db, envelope([digest], W))).results[0]).toMatchObject({ result: "rejected", reason: "지워진 기록에는 요약본을 붙일 수 없음" });
    expect((await db.select().from(digestJobs).where(eq(digestJobs.entryId, ULID(1))))[0]?.state).toBe("canceled");
  });
});

it("내 기기는 일감을 집거나 끝내지 못한다", () => {
  const auth = (actor: "me" | "auto") => ({ sessionId: "s", device: { id: "x", actor }, expiresAt: T0 });
  expect(() => requireWorker(auth("me"))).toThrow(ForbiddenException);
  expect(() => requireWorker(auth("auto"))).not.toThrow();
});
