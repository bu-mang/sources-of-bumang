// 실제 Postgres(시험 DB sob_test)에 대고 도는 시험. 먼저: pnpm --filter @sob/api db:up
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IngestResponse } from "@sob/contract";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, requireEnv, type Db } from "../src/db/client.js";
import { migrateAndSeed } from "../src/db/migrate.js";
import { digestJobs, entries, events, revisions } from "../src/db/schema.js";
import { ingestEnvelope } from "../src/ingest/ingest.js";

// 예시는 규약 패키지의 지어낸 묶음을 그대로 쓴다.
const FIXTURES = join(__dirname, "..", "..", "..", "packages", "contract", "fixtures", "valid");
const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as Record<string, any>;
const ALL = [
  "01-phone-bookmark.json",
  "02-vault-conversation.json",
  "03-phone-diary.json",
  "04-digester-digest-and-funnel.json",
  "05-phone-viewed-and-hype.json",
  "06-mac-every-kind.json",
];

const BOOKMARK = "01JFB3M7Q2K8X5N4R6T9V0W1YZ";
const DIGEST = "01JFB6B4C6D8E0F2G4H6J8K0M3";
const NOTE = "01JFB8D6E8F0G2H4J6K8M0N2P4";
const DOC = "01JFB8D6E8F0G2H4J6K8M0N2P6";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  const conn = createDb(requireEnv("TEST_DATABASE_URL"));
  db = conn.db;
  close = () => conn.pool.end();
  // 시험 DB를 처음 상태로
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await migrateAndSeed(db);
});

afterAll(async () => {
  await close?.();
});

beforeEach(async () => {
  await db.execute(sql`truncate digest_jobs, source_texts, events, revisions, entries restart identity cascade`);
});

async function send(envelope: unknown): Promise<IngestResponse> {
  const outcome = await ingestEnvelope(db, envelope);
  if (outcome.status !== 200) throw new Error(`묶음 거절: ${outcome.body.error}`);
  return outcome.body;
}

const results = (res: IngestResponse) => res.results.map((r) => r.result);

async function sendAll(): Promise<IngestResponse[]> {
  const out: IngestResponse[] = [];
  for (const name of ALL) out.push(await send(fixture(name)));
  return out;
}

describe("예시 묶음", () => {
  it("여섯 묶음을 차례로 보내면 전부 새로 받음", async () => {
    for (const res of await sendAll()) expect(results(res).every((r) => r === "created")).toBe(true);
  });

  it("똑같이 한 번 더 보내면 전부 이미 있음", async () => {
    await sendAll();
    for (const name of ALL) {
      const res = await send(fixture(name));
      // 06의 지워진 메모는 다시 쓸 수 없으니 거절이 맞다.
      for (const r of res.results) expect(r.result === "exists" || (r.id === NOTE && r.result === "rejected")).toBe(true);
    }
  });
});

describe("판 — revisions는 장부, entries는 지금 보기", () => {
  it("문서를 고치면 새 판, 장부에 두 판이 남고 entries는 최신", async () => {
    await send(fixture("06-mac-every-kind.json"));
    const edited = fixture("06-mac-every-kind.json");
    const doc = edited.items.find((i: { id: string }) => i.id === DOC);
    doc.body = "- 한 달에 두 권";
    edited.items = [doc];

    expect(results(await send(edited))).toEqual(["revised"]);

    const [now] = await db.select().from(entries).where(eq(entries.id, DOC));
    expect(now?.rev).toBe(2);
    expect(now?.body).toBe("- 한 달에 두 권");
    const book = await db.select().from(revisions).where(eq(revisions.entryId, DOC)).orderBy(asc(revisions.rev));
    expect(book.map((r) => r.rev)).toEqual([1, 2]);
    expect(book[0]?.body).toBe("- 한 달에 한 권\n- 소설 반, 비소설 반");
    expect(book[1]?.hash).toBe(now?.hash);
  });

  it("같은 id에 종류를 바꿔 보내면 거절", async () => {
    await send(fixture("03-phone-diary.json"));
    const changed = fixture("03-phone-diary.json");
    changed.items[0].kind = "note";
    const [r] = (await send(changed)).results;
    expect(r?.result).toBe("rejected");
    expect(r?.reason).toContain("종류는 바꿀 수 없음");
  });
});

describe("같은 URL — 새 북마크 대신 다시 저장함", () => {
  const again = (id: string) => ({
    schema: 1,
    device: "phone",
    sent_at: "2026-12-08T09:00:00+09:00",
    items: [
      {
        id,
        kind: "bookmark",
        created_at: "2026-12-08T08:59:00+09:00",
        source: "phone:share",
        url: "https://youtu.be/EXAMPLE123?si=share",
        note: "또 봐야지",
      },
    ],
  });

  it("짧은 유튜브 주소로 다시 저장해도 기존 북마크로 합친다", async () => {
    await send(fixture("01-phone-bookmark.json"));
    const res = await send(again("01JFC0A0A0A0A0A0A0A0A0A0A0"));
    expect(res.results[0]).toMatchObject({ result: "exists", ref: BOOKMARK });

    const resaved = await db.select().from(events).where(eq(events.ref, BOOKMARK));
    expect(resaved).toHaveLength(1);
    expect(resaved[0]).toMatchObject({ id: "01JFC0A0A0A0A0A0A0A0A0A0A0", type: "resaved", note: "또 봐야지" });
    const bookmarks = await db.select().from(entries).where(eq(entries.kind, "bookmark"));
    expect(bookmarks).toHaveLength(1);
  });

  it("휴대폰이 같은 묶음을 다시 보내도 사건이 두 번 쌓이지 않는다", async () => {
    await send(fixture("01-phone-bookmark.json"));
    await send(again("01JFC0A0A0A0A0A0A0A0A0A0A0"));
    await send(again("01JFC0A0A0A0A0A0A0A0A0A0A0"));
    expect(await db.select().from(events).where(eq(events.ref, BOOKMARK))).toHaveLength(1);
  });
});

describe("사건 검사", () => {
  const event = (extra: Record<string, unknown>) => ({
    schema: 1,
    device: "phone",
    sent_at: "2026-12-08T09:00:00+09:00",
    items: [{ id: "01JFC1B1B1B1B1B1B1B1B1B1B1", kind: "event", created_at: "2026-12-08T08:59:00+09:00", ...extra }],
  });

  it("가리키는 기록이 없으면 거절", async () => {
    const [r] = (await send(event({ ref: BOOKMARK, type: "viewed" }))).results;
    expect(r?.reason).toContain("가리키는 기록(ref)이 없음");
  });

  it("상태는 주제에만 — 북마크 · 일기에는 없다", async () => {
    await send(fixture("01-phone-bookmark.json"));
    await send(fixture("03-phone-diary.json"));
    const [b] = (await send(event({ ref: BOOKMARK, type: "status", change: { status: "paused" } }))).results;
    expect(b?.reason).toContain("bookmark에는 상태가 없음");
    const [d] = (await send(event({ id: "01JFC1B1B1B1B1B1B1B1B1B1B2", ref: "01JFB5N3P5Q7R9S1T3V5W7X9Y1", type: "status", change: { status: "paused" } })))
      .results;
    expect(d?.reason).toContain("diary에는 상태가 없음");
  });

  it("조회 · hype는 나만 — 작업자 기기가 보내면 거절, 일기에도 hype는 된다", async () => {
    await send(fixture("01-phone-bookmark.json"));
    await send(fixture("03-phone-diary.json"));
    const fromWorker = { ...event({ ref: BOOKMARK, type: "hype", change: { hype: "up" } }), device: "mac-digester" };
    const [w] = (await send(fromWorker)).results;
    expect(w?.reason).toContain("hype는 나만 보낼 수 있음");
    const [d] = (await send(event({ ref: "01JFB5N3P5Q7R9S1T3V5W7X9Y1", type: "hype", change: { hype: "up" } }))).results;
    expect(d?.result).toBe("created");
  });
});

describe("묶음", () => {
  it("등록 안 된 기기는 통째로 400", async () => {
    const outcome = await ingestEnvelope(db, { ...fixture("01-phone-bookmark.json"), device: "unknown-tablet" });
    expect(outcome).toMatchObject({ status: 400, body: { error: "등록 안 된 기기: unknown-tablet" } });
  });

  it("틀린 항목이 섞여도 나머지는 받는다", async () => {
    const mixed = fixture("01-phone-bookmark.json");
    mixed.items.push({ ...mixed.items[0], id: "01JFC2C2C2C2C2C2C2C2C2C2C2", url: "ftp://nope" });
    expect(results(await send(mixed))).toEqual(["created", "rejected"]);
  });
});

describe("대기열 — 깔때기", () => {
  it("북마크는 요약, 빈 칸 있는 기록은 분류. 요약본 · 주제 · 다 채운 기록은 넣지 않는다", async () => {
    await sendAll();
    const jobs = await db
      .select({ entryId: digestJobs.entryId, task: digestJobs.task, state: digestJobs.state })
      .from(digestJobs)
      .orderBy(asc(digestJobs.id));
    const open = jobs.filter((j) => j.state === "queued").map((j) => `${j.task}:${j.entryId.slice(-3)}`);
    expect(open).toEqual([
      "digest:1YZ", // 북마크
      "classify:9Y1", // 일기 — 칸이 다 비어 있음
      "classify:2P5", // 문서(조사 글) — 주제가 빔
      "classify:2P6", // 문서 — 주제 · 태그가 빔
      "classify:2P7", // 인사이트 — 태그가 빔
    ]);
    // 대화(02)는 다 채워서 없음, 요약본(04)은 작업자가 보낸 것, 주제(06)는 빼고, 메모(06)는 지워져서 취소됨
    expect(jobs.find((j) => j.entryId === NOTE)?.state).toBe("canceled");
  });
});

describe("지우기 — 남는 건 id뿐", () => {
  it("메모를 지우면 지금 보기와 장부의 본문이 비고, 다시 쓸 수도 없다", async () => {
    await send(fixture("06-mac-every-kind.json"));
    const [now] = await db.select().from(entries).where(eq(entries.id, NOTE));
    expect(now?.deletedAt).not.toBeNull();
    expect(now?.body).toBeNull();
    expect(now?.payload).toEqual({});
    const [book] = await db.select().from(revisions).where(eq(revisions.entryId, NOTE));
    expect(book?.body).toBeNull();
  });

  it("북마크를 지우면 그 요약본과 사건 메모도 같이 지운다", async () => {
    await send(fixture("01-phone-bookmark.json"));
    await send(fixture("04-digester-digest-and-funnel.json"));
    await send(fixture("05-phone-viewed-and-hype.json"));
    const del = {
      schema: 1,
      device: "phone",
      sent_at: "2026-12-08T10:00:00+09:00",
      items: [
        { id: "01JFC3D3D3D3D3D3D3D3D3D3D3", kind: "event", ref: BOOKMARK, created_at: "2026-12-08T10:00:00+09:00", type: "delete", note: "지울 이유" },
      ],
    };
    expect(results(await send(del))).toEqual(["created"]);

    const [digest] = await db.select().from(entries).where(eq(entries.id, DIGEST));
    expect(digest?.deletedAt).not.toBeNull();
    expect(digest?.body).toBeNull();
    const notes = await db.select({ note: events.note, change: events.change }).from(events).where(eq(events.ref, BOOKMARK));
    expect(notes.every((e) => e.note === null)).toBe(true);
    expect(notes.every((e) => Object.keys(e.change).length === 0)).toBe(true);
  });
});
