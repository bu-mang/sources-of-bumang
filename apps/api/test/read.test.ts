// 조회 시험 — 실제 DB(sob_test). 예시 묶음 여섯 개를 넣고 GET /entries의 본체를 부른다.
import { ListQuery, type ListQueryInput } from "@sob/contract";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.js";
import { entryState } from "../src/db/schema.js";
import { BadCursor, getEntry, listEntries } from "../src/read/entries.js";
import { rebuildStates } from "../src/state/refresh.js";
import { clear, openTestDb, send, sendAll } from "./db.js";

const BOOKMARK = "01JFB3M7Q2K8X5N4R6T9V0W1YZ";
const NOTE = "01JFB8D6E8F0G2H4J6K8M0N2P4";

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
  await sendAll(db);
});

const list = (q: ListQueryInput = {}) => listEntries(db, ListQuery.parse(q));
const kinds = async (q: ListQueryInput = {}) => (await list(q)).items.map((i) => i.kind);

describe("목록", () => {
  it("지운 기록은 빼고, 생긴 시각이 늦은 것부터", async () => {
    expect(await kinds()).toEqual(["insight", "doc", "doc", "topic", "digest", "bookmark", "diary", "conversation"]);
  });

  it("본 것 · 안 본 것은 조회수로, 주제는 상태로", async () => {
    expect(await kinds({ seen: "true" })).toEqual(["bookmark"]);
    expect(await kinds({ kind: "bookmark", seen: "false" })).toEqual([]);
    expect(await kinds({ status: "paused" })).toEqual(["topic"]);
    expect(await kinds({ status: "active" })).toEqual([]);
  });

  it("hype 거르기와 hype 순서 — 같은 수면 생긴 순", async () => {
    expect(await kinds({ hyped: "true" })).toEqual(["bookmark"]);
    expect(await kinds({ sort: "hype" })).toEqual(["bookmark", "insight", "doc", "doc", "topic", "digest", "diary", "conversation"]);
    expect((await kinds({ sort: "views" }))[0]).toBe("bookmark");
  });

  it("태그로 거르면 AI가 붙인 태그도 걸리고, by로 구분된다", async () => {
    const { items } = await list({ tag: "강의" });
    expect(items.map((i) => i.id)).toEqual([BOOKMARK]);
    expect(items[0]?.tags).toEqual({ value: ["강의", "연출"], by: "auto" });
    expect(items[0]?.axes).toEqual({ value: ["영감"], by: "me" });
  });

  it("주제 · 축으로 거르기", async () => {
    expect(await kinds({ topic: "story-craft" })).toEqual(["insight", "bookmark"]);
    expect(await kinds({ axis: "마음" })).toEqual(["insight", "diary"]);
  });

  it("종류 여럿", async () => {
    expect(await kinds({ kind: "diary,conversation" })).toEqual(["diary", "conversation"]);
  });

  it("검색 — 한국어 부분 일치(장면 → 장면을 · 장면 전환), 제목 · 본문 · 메모에서", async () => {
    expect(await kinds({ q: "장면" })).toEqual(["insight", "topic", "digest", "bookmark"]); // 주제 설명에도 "장면"
    expect(await kinds({ q: "장면 일기" })).toEqual(["insight"]);
    expect(await kinds({ q: "100%" })).toEqual([]);
  });

  it("미분류만 — 축 · 주제 · 태그 중 빈 칸이 남은 것(요약본 · 주제는 빼고)", async () => {
    expect(await kinds({ unclassified: "true" })).toEqual(["insight", "doc", "diary"]);
  });

  it("기간", async () => {
    expect(await kinds({ from: "2026-12-07T00:00:00+09:00", to: "2026-12-07T21:51:00+09:00" })).toEqual([
      "topic",
      "digest",
      "bookmark",
    ]);
  });

  it("커서로 나눠 받으면 빠짐도 겹침도 없다", async () => {
    const all = (await list()).items.map((i) => i.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await list({ limit: "3", cursor });
      seen.push(...page.items.map((i) => i.id));
      cursor = page.next_cursor ?? undefined;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(all);
  });

  it("hype 순서로도 커서가 이어진다", async () => {
    const all = (await list({ sort: "hype" })).items.map((i) => i.id);
    const first = await list({ sort: "hype", limit: "5" });
    const second = await list({ sort: "hype", limit: "5", cursor: first.next_cursor ?? undefined });
    expect([...first.items, ...second.items].map((i) => i.id)).toEqual(all);
    expect(second.next_cursor).toBeNull();
  });

  it("엉뚱한 커서 · 순서가 다른 커서는 거절", async () => {
    await expect(list({ cursor: "not-a-cursor" })).rejects.toBeInstanceOf(BadCursor);
    const recent = await list({ limit: "3" });
    await expect(list({ sort: "hype", cursor: recent.next_cursor ?? undefined })).rejects.toBeInstanceOf(BadCursor);
  });
});

describe("기록 하나", () => {
  it("북마크 — 지금 상태, 붙은 요약본, 사건 기록(누가 했는지)", async () => {
    const outcome = await getEntry(db, BOOKMARK);
    if (!("found" in outcome)) throw new Error("있어야 함");
    const b = outcome.found;
    expect(b).toMatchObject({
      status: null,
      resaved: 1,
      note: "장면 전환 설명이 좋아서",
      views: { count: 1, last_at: "2026-12-07T12:15:00.000Z" },
      hype: { count: 1, up_at: "2026-12-07T12:16:00.000Z", down_at: null },
    });
    expect(b.digests).toEqual([
      expect.objectContaining({ title: "장면 전환을 설계하는 세 가지 방법", depth: "deep", made_by: "claude-opus-5-5" }),
    ]);
    expect(b.events.map((e) => `${e.type}:${e.by}`)).toEqual(["tags:auto", "viewed:me", "hype:me", "resaved:me"]);
  });

  it("내가 태그를 고치면 AI 값이 밀려난다", async () => {
    await send(db, {
      schema: 1,
      device: "phone",
      sent_at: "2026-12-08T09:00:00+09:00",
      items: [{ id: "01JFD1E1E1E1E1E1E1E1E1E1E1", kind: "event", ref: BOOKMARK, created_at: "2026-12-08T09:00:00+09:00", type: "tags", change: { tags: ["강의"] } }],
    });
    const outcome = await getEntry(db, BOOKMARK);
    if (!("found" in outcome)) throw new Error("있어야 함");
    expect(outcome.found.tags).toEqual({ value: ["강의"], by: "me" });
  });

  it("지운 기록 · 없는 기록", async () => {
    expect(await getEntry(db, NOTE)).toEqual({ missing: "deleted" });
    expect(await getEntry(db, "01JFD9Z9Z9Z9Z9Z9Z9Z9Z9Z9Z9")).toEqual({ missing: "none" });
  });
});

describe("지금 상태는 사건으로 다시 만들 수 있다", () => {
  it("저장된 상태 = 처음부터 다시 접은 상태", async () => {
    const strip = (rows: (typeof entryState.$inferSelect)[]) =>
      rows.map(({ updatedAt: _u, ...rest }) => rest).sort((a, b) => a.entryId.localeCompare(b.entryId));
    const before = strip(await db.select().from(entryState));
    await db.delete(entryState);
    expect(await rebuildStates(db)).toBe(9);
    const after = strip(await db.select().from(entryState));
    expect(after).toEqual(before);
    expect((await db.select().from(entryState).where(eq(entryState.entryId, NOTE)))[0]?.tags).toEqual([]);
  });
});
