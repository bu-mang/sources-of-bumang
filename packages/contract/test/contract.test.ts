import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Envelope,
  EVENT_TYPES,
  KIND_GROUP,
  KINDS,
  checkEnvelope,
  type CheckedEnvelope,
  type Item,
} from "../src/index.js";

// 예시는 전부 지어낸 것이다. 이 레포는 공개라 실제 기록을 넣지 않는다.
const FIXTURES = join(__dirname, "..", "fixtures", "valid");
const fixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((name) => ({ name, data: JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as unknown }));

const BOOKMARK_ID = "01JFB3M7Q2K8X5N4R6T9V0W1YZ";
const header = { schema: 1, device: "phone", sent_at: "2026-12-07T08:41:10+09:00" };
const bookmark = {
  id: BOOKMARK_ID,
  kind: "bookmark",
  created_at: "2026-12-07T08:41:02+09:00",
  source: "phone:share",
  url: "https://www.youtube.com/watch?v=EXAMPLE123",
};

/** 항목 하나를 묶음에 담아 판정하고, 그 항목의 결과를 돌려준다. */
function checkOne(item: Record<string, unknown>) {
  const checked = checkEnvelope({ ...header, items: [item] });
  if (!checked.ok) throw new Error(`묶음이 거절됨: ${checked.reason}`);
  return checked.items[0]!;
}

function rejectedReason(item: Record<string, unknown>): string {
  const result = checkOne(item);
  if (result.ok) throw new Error("거절돼야 하는데 통과함");
  return result.reason;
}

function allItems(): Item[] {
  return fixtures.flatMap(({ data }) => Envelope.parse(data).items);
}

describe("지어낸 예시 묶음", () => {
  it.each(fixtures.map((f) => [f.name, f.data] as const))("%s — 통과한다", (_name, data) => {
    expect(Envelope.safeParse(data).success).toBe(true);
    const checked = checkEnvelope(data);
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.items.every((i) => i.ok)).toBe(true);
  });

  it("종류 여덟과 사건 아홉을 빠짐없이 담고 있다", () => {
    const items = allItems();
    const kinds = new Set(items.map((i) => i.kind));
    for (const kind of KINDS) expect(kinds, kind).toContain(kind);
    const types = new Set(items.flatMap((i) => (i.kind === "event" ? [i.type] : [])));
    for (const type of EVENT_TYPES) expect(types, type).toContain(type);
  });

  it("큰 묶음은 종류에서 계산된다", () => {
    expect(Object.keys(KIND_GROUP).sort()).toEqual([...KINDS].sort());
  });
});

describe("깔때기 — 비워도 된다", () => {
  it("북마크는 URL만 있으면 된다", () => {
    const result = checkOne(bookmark);
    expect(result.ok).toBe(true);
  });

  it("기본값: 공개 범위는 private, 주제는 탐구 중 — 북마크에는 상태 칸이 없다", () => {
    const result = checkOne(bookmark);
    if (!result.ok || result.item.kind !== "bookmark") throw new Error("북마크여야 함");
    expect(result.item.visibility).toBe("private");
    expect(rejectedReason({ ...bookmark, status: "unseen" })).toContain("status");

    const topic = checkOne({
      id: "01JFB8D6E8F0G2H4J6K8M0N2P8",
      kind: "topic",
      created_at: "2026-12-07T21:50:00+09:00",
      source: "claude-code:sob_add",
      title: "좋은 스토리 창작법",
      slug: "story-craft",
    });
    if (!topic.ok || topic.item.kind !== "topic") throw new Error("주제여야 함");
    expect(topic.item.status).toBe("active");
  });
});

describe("거절 — 이유를 한국어로 돌려준다", () => {
  it("북마크에 url이 없으면", () => {
    const { url: _url, ...noUrl } = bookmark;
    expect(rejectedReason(noUrl)).toMatch(/^url:/);
  });

  it("http(s)가 아닌 주소", () => {
    expect(rejectedReason({ ...bookmark, url: "ftp://example.com/file" })).toContain("http(s) 주소가 아님");
  });

  it("모르는 필드 — 오타를 조용히 버리지 않는다", () => {
    expect(rejectedReason({ ...bookmark, axis: ["영감"] })).toContain("axis");
  });

  it("hash는 보내지 않는다 — 서버가 계산한다", () => {
    expect(rejectedReason({ ...bookmark, hash: "sha256:abc" })).toContain("hash");
  });

  it("축은 다섯 중에서만", () => {
    expect(rejectedReason({ ...bookmark, axes: ["건강"] })).toMatch(/^axes\.0:/);
  });

  it("같은 태그가 두 번", () => {
    expect(rejectedReason({ ...bookmark, tags: ["강의", "강의"] })).toContain("같은 값이 두 번 있음");
  });

  it("주제 짧은 이름은 소문자 · 하이픈만", () => {
    expect(rejectedReason({ ...bookmark, topics: ["Story Craft"] })).toContain("짧은 이름은");
  });

  it("시간대 없는 시각", () => {
    expect(rejectedReason({ ...bookmark, created_at: "2026-12-07T08:41:02" })).toContain("시간대");
  });

  it("ULID가 아닌 id — 결과의 id는 null", () => {
    const result = checkOne({ ...bookmark, id: "not-a-ulid" });
    expect(result.ok).toBe(false);
    expect(result.id).toBeNull();
    if (!result.ok) expect(result.reason).toContain("ULID가 아님");
  });

  it("모르는 종류 — 쓸 수 있는 종류를 알려 준다", () => {
    expect(rejectedReason({ ...bookmark, kind: "video" })).toContain("bookmark · diary");
  });

  it("인사이트에 근거 기록이 없으면", () => {
    const insight = {
      id: "01JFB8D6E8F0G2H4J6K8M0N2P7",
      kind: "insight",
      created_at: "2026-12-07T21:54:00+09:00",
      source: "claude-code:sob_add",
      body: "근거 없는 인사이트",
    };
    expect(rejectedReason(insight)).toMatch(/^sources:/);
    expect(rejectedReason({ ...insight, sources: [] })).toContain("근거 기록(sources)이 하나 이상");
  });

  it("요약본에 ref가 없으면", () => {
    const digest = {
      id: "01JFB6B4C6D8E0F2G4H6J8K0M3",
      kind: "digest",
      created_at: "2026-12-07T13:05:40+09:00",
      source: "digester:youtube-transcript",
      made_by: "claude-opus-5-5",
      depth: "deep",
      body: "요약",
    };
    expect(rejectedReason(digest)).toMatch(/^ref:/);
  });

  it("문서에 제목이 없으면", () => {
    const doc = {
      id: "01JFB8D6E8F0G2H4J6K8M0N2P5",
      kind: "doc",
      created_at: "2026-12-07T21:52:00+09:00",
      source: "sob-vault:career/example.md",
      body: "본문",
    };
    expect(rejectedReason(doc)).toMatch(/^title:/);
  });

  it("report는 doc으로 합쳐져 이제 없는 종류", () => {
    expect(rejectedReason({ id: "01JFB8D6E8F0G2H4J6K8M0N2P5", kind: "report", created_at: "2026-12-07T21:52:00+09:00", source: "x", title: "t", body: "b" })).toContain("kind");
  });

  it("상태 사건은 주제의 상태만 — 봤음(seen)은 viewed 사건으로", () => {
    const status = { id: "01JFB6B4C6D8E0F2G4H6J8K0M4", kind: "event", ref: BOOKMARK_ID, created_at: "2026-12-07T13:05:41+09:00", type: "status", change: { status: "seen" } };
    expect(rejectedReason(status)).toMatch(/^change\.status:/);
  });

  it("hype는 up · down만", () => {
    const hype = { id: "01JFB6B4C6D8E0F2G4H6J8K0M4", kind: "event", ref: BOOKMARK_ID, created_at: "2026-12-07T13:05:41+09:00", type: "hype", change: { hype: "double" } };
    expect(rejectedReason(hype)).toMatch(/^change\.hype:/);
    expect(checkOne({ ...hype, change: { hype: "down" } }).ok).toBe(true);
  });

  it("사건의 type과 change가 어긋나면", () => {
    const event = {
      id: "01JFB6B4C6D8E0F2G4H6J8K0M4",
      kind: "event",
      ref: BOOKMARK_ID,
      created_at: "2026-12-07T13:05:41+09:00",
      type: "axes",
      change: { tags: ["강의"] },
    };
    expect(checkOne(event).ok).toBe(false);
  });

  it("모르는 사건 종류 — 쓸 수 있는 type을 알려 준다", () => {
    const event = {
      id: "01JFB7C5D7E9F1G3H5J7K9M1N3",
      kind: "event",
      ref: BOOKMARK_ID,
      created_at: "2026-12-07T21:15:00+09:00",
      type: "watched",
    };
    expect(rejectedReason(event)).toContain("status · axes");
  });
});

describe("묶음 겉", () => {
  const reason = (checked: CheckedEnvelope) => (checked.ok ? "" : checked.reason);

  it("규약 판이 다르면 통째로 거절", () => {
    const checked = checkEnvelope({ ...header, schema: 2, items: [bookmark] });
    expect(checked.ok).toBe(false);
    expect(reason(checked)).toContain("규약 판(schema)은 1");
  });

  it("빈 묶음은 거절", () => {
    expect(reason(checkEnvelope({ ...header, items: [] }))).toContain("items가 비어 있음");
  });

  it("기기 이름 형식", () => {
    expect(reason(checkEnvelope({ ...header, device: "My Phone", items: [bookmark] }))).toContain("기기 이름은");
  });

  it("하나가 틀려도 나머지는 받는다", () => {
    const checked = checkEnvelope({
      ...header,
      items: [bookmark, { ...bookmark, id: "01JFB3M7Q2K8X5N4R6T9V0W1Z0", url: "not a url" }],
    });
    if (!checked.ok) throw new Error(checked.reason);
    expect(checked.items.map((i) => i.ok)).toEqual([true, false]);
    expect(checked.items.map((i) => i.id)).toEqual([BOOKMARK_ID, "01JFB3M7Q2K8X5N4R6T9V0W1Z0"]);
  });
});

describe("ULID 만들기", () => {
  it("규약의 ULID 형식에 맞고, 시각을 되읽을 수 있다", async () => {
    const { newUlid, ulidTime, Ulid } = await import("../src/index.js");
    const at = Date.UTC(2026, 11, 7, 0, 0, 0);
    const id = newUlid(at);
    expect(Ulid.safeParse(id).success).toBe(true);
    expect(ulidTime(id)).toBe(at);
    expect(newUlid(at)).not.toBe(id);
  });

  it("나중에 만든 id가 사전순으로 뒤에 온다", async () => {
    const { newUlid } = await import("../src/index.js");
    expect(newUlid(1_000) < newUlid(2_000)).toBe(true);
  });
});

describe("읽기 규약 — 목록 조건", () => {
  it("주소 문자열을 읽는다 — 종류 여럿, 참/거짓, 숫자", async () => {
    const { parseListQuery } = await import("../src/index.js");
    const parsed = parseListQuery({ kind: "bookmark,diary", unclassified: "true", limit: "10", tag: "강의" });
    expect(parsed).toEqual({ ok: true, query: { kind: ["bookmark", "diary"], unclassified: true, limit: 10, tag: "강의", sort: "recent" } });
  });

  it("틀리면 한국어 이유", async () => {
    const { parseListQuery } = await import("../src/index.js");
    const parsed = parseListQuery({ kind: "video", limit: "0", axis: "건강" });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.reason).toContain("kind.0");
      expect(parsed.reason).toContain("limit");
      expect(parsed.reason).toContain("axis");
    }
  });

  it("모르는 조건은 거절", async () => {
    const { parseListQuery } = await import("../src/index.js");
    expect(parseListQuery({ tags: "강의" }).ok).toBe(false);
  });
});
