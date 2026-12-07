import { describe, expect, it } from "vitest";
import { contentHash } from "../src/ingest/hash.js";
import { urlKey } from "../src/ingest/url-key.js";

describe("같은 URL 열쇠", () => {
  it.each([
    "https://www.youtube.com/watch?v=EXAMPLE123&t=30",
    "https://youtu.be/EXAMPLE123?si=abcd",
    "https://m.youtube.com/watch?v=EXAMPLE123",
    "https://youtube.com/shorts/EXAMPLE123",
  ])("유튜브 주소는 영상 id로 모은다 — %s", (url) => {
    expect(urlKey(url)).toBe("youtube:EXAMPLE123");
  });

  it("추적 파라미터 · 조각 · 끝 슬래시 · http/https는 무시하고 파라미터는 정렬한다", () => {
    const a = urlKey("https://www.example.com/post/?utm_source=x&b=2&a=1#top");
    const b = urlKey("http://example.com/post?a=1&b=2");
    expect(a).toBe("example.com/post?a=1&b=2");
    expect(b).toBe(a);
  });

  it("다른 글은 다른 열쇠", () => {
    expect(urlKey("https://example.com/a")).not.toBe(urlKey("https://example.com/b"));
  });
});

describe("내용 지문", () => {
  it("키 순서가 달라도 같다", () => {
    expect(contentHash({ id: "A", kind: "note", body: "x", tags: ["a"] })).toBe(
      contentHash({ tags: ["a"], body: "x", kind: "note", id: "B" }),
    );
  });

  it("내용이 다르면 다르다", () => {
    expect(contentHash({ id: "A", body: "x" })).not.toBe(contentHash({ id: "A", body: "y" }));
  });
});
