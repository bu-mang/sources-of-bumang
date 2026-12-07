import { describe, expect, it } from "vitest";
import { foldState, type FoldEvent } from "../src/state/fold.js";

/** 12월 며칠 몇 시(서울) */
const on = (day: number, hhmm: string) => new Date(`2026-12-${String(day).padStart(2, "0")}T${hhmm}:00+09:00`);
const at = (hhmm: string) => on(7, hhmm);
let n = 0;
const ev = (e: Omit<FoldEvent, "id">): FoldEvent => ({ id: `01JFD0000000000000000000${String(++n).padStart(2, "0")}`, ...e });
const hype = (dir: "up" | "down", when: Date, actor: "me" | "auto" = "me") =>
  ev({ type: "hype", change: { hype: dir }, createdAt: when, actor });
const bookmark = { kind: "bookmark" as const, payload: { visibility: "private", axes: ["영감"] }, actor: "me" as const };
const topic = { kind: "topic" as const, payload: { slug: "story-craft", status: "active" }, actor: "me" as const };

describe("사건 접기 — 분류", () => {
  it("내 값이 먼저, 없으면 AI 값, 그것도 없으면 미분류", () => {
    const s = foldState(bookmark, [
      ev({ type: "axes", change: { axes: ["커리어"] }, createdAt: at("13:05"), actor: "auto" }),
      ev({ type: "tags", change: { tags: ["강의", "연출"] }, createdAt: at("13:05"), actor: "auto" }),
    ]);
    expect([s.axes, s.axesBy]).toEqual([["영감"], "me"]); // 처음 저장 때 내가 넣은 값이 AI를 이긴다
    expect([s.tags, s.tagsBy]).toEqual([["강의", "연출"], "auto"]);
    expect([s.topics, s.topicsBy]).toEqual([[], null]);
  });

  it("내가 나중에 고치면 AI 값이 밀려나고, 그 뒤의 AI 값도 이기지 못한다", () => {
    const s = foldState(bookmark, [
      ev({ type: "tags", change: { tags: ["강의", "연출"] }, createdAt: at("13:05"), actor: "auto" }),
      ev({ type: "tags", change: { tags: ["강의"] }, createdAt: at("20:00"), actor: "me" }),
      ev({ type: "tags", change: { tags: ["연출"] }, createdAt: at("23:00"), actor: "auto" }),
    ]);
    expect([s.tags, s.tagsBy]).toEqual([["강의"], "me"]);
  });

  it("내가 빈 목록을 보내면 없음으로 확정 — AI가 다시 채우지 않는다", () => {
    const s = foldState(bookmark, [
      ev({ type: "tags", change: { tags: [] }, createdAt: at("10:00"), actor: "me" }),
      ev({ type: "tags", change: { tags: ["강의"] }, createdAt: at("13:05"), actor: "auto" }),
    ]);
    expect([s.tags, s.tagsBy]).toEqual([[], "me"]);
  });

  it("작업자가 처음 저장한 기록의 값은 AI 값으로 친다", () => {
    const digest = { kind: "digest" as const, payload: { axes: ["영감"] }, actor: "auto" as const };
    expect(foldState(digest, []).axesBy).toBe("auto");
  });
});

describe("사건 접기 — 주제 상태 · 공개 범위", () => {
  it("늦게 도착한 사건도 시각 순서대로 — 21:15 쉼이 22:00 끝남보다 늦게 와도 결과는 끝남", () => {
    const later = ev({ type: "status", change: { status: "done" }, createdAt: at("22:00"), actor: "me" });
    const earlier = ev({ type: "status", change: { status: "paused" }, createdAt: at("21:15"), actor: "me" });
    expect(foldState(topic, [later, earlier]).status).toBe("done");
    expect(foldState(topic, [earlier, later]).status).toBe("done");
    expect(foldState(topic, []).status).toBe("active");
  });

  it("북마크에는 상태가 없다 · 공개 범위 · 다시 저장 횟수 · 마지막 사건 시각", () => {
    const s = foldState(bookmark, [
      ev({ type: "resaved", change: {}, createdAt: at("09:00"), actor: "me" }),
      ev({ type: "visibility", change: { visibility: "blog" }, createdAt: at("09:30"), actor: "me" }),
      ev({ type: "resaved", change: {}, createdAt: at("10:00"), actor: "me" }),
    ]);
    expect(s).toMatchObject({ status: null, visibility: "blog", resavedCount: 2, lastEventAt: at("10:00") });
    expect(foldState(bookmark, []).lastEventAt).toBeNull();
  });
});

describe("사건 접기 — 조회수", () => {
  it("한 시간 안에 다시 연 건 한 번 — 센 때부터 한 시간", () => {
    const s = foldState(bookmark, [
      ev({ type: "viewed", change: {}, createdAt: at("10:00"), actor: "me" }), // 1
      ev({ type: "viewed", change: {}, createdAt: at("10:30"), actor: "me" }), // 한 시간 안
      ev({ type: "viewed", change: {}, createdAt: at("11:05"), actor: "me" }), // 2 — 10:00부터 65분
      ev({ type: "viewed", change: {}, createdAt: at("11:30"), actor: "me" }), // 한 시간 안
    ]);
    expect([s.viewCount, s.lastViewedAt]).toEqual([2, at("11:30")]);
    expect(foldState(bookmark, []).viewCount).toBe(0); // 안 본 것
  });
});

describe("사건 접기 — hype (규칙 B: 올리기 · 내리기, 방향마다 3일에 한 번)", () => {
  it("3일 안에 같은 방향을 또 누르면 방금 것이 취소된다", () => {
    const steps: [string, FoldEvent, number][] = [
      ["12/1 올림", hype("up", on(1, "10:00")), 1],
      ["12/2 올림 — 3일 안이라 12/1 것 취소", hype("up", on(2, "10:00")), 0],
      ["12/3 올림 — 취소된 뒤라 새로", hype("up", on(3, "10:00")), 1],
      ["12/9 올림 — 3일 지나 새로", hype("up", on(9, "10:00")), 2],
      ["12/13 내림", hype("down", on(13, "10:00")), 1],
      ["12/14 내림 — 3일 안이라 12/13 내림 취소", hype("down", on(14, "10:00")), 2],
    ];
    const seen: FoldEvent[] = [];
    for (const [label, event, expected] of steps) {
      seen.push(event);
      expect(foldState(bookmark, seen).hypeCount, label).toBe(expected);
    }
    const s = foldState(bookmark, seen);
    expect([s.hypeUpAt, s.hypeDownAt]).toEqual([on(9, "10:00"), null]);
  });

  it("딱 3일이 지나면 새로 누른 것", () => {
    expect(foldState(bookmark, [hype("up", on(1, "10:00")), hype("up", on(4, "10:00"))]).hypeCount).toBe(2);
    expect(foldState(bookmark, [hype("up", on(1, "10:00")), hype("up", on(4, "09:59"))]).hypeCount).toBe(0);
  });

  it("올림과 내림은 따로 센다 — 올린 다음 날 내려도 취소가 아니라 내림", () => {
    const s = foldState(bookmark, [hype("up", on(1, "10:00")), hype("down", on(2, "10:00"))]);
    expect([s.hypeCount, s.hypeUpAt, s.hypeDownAt]).toEqual([0, on(1, "10:00"), on(2, "10:00")]);
  });

  it("0에서 내리면 아무 일도 없고, 취소 창도 열지 않는다", () => {
    const s = foldState(bookmark, [hype("down", on(1, "10:00")), hype("up", on(2, "10:00")), hype("down", on(3, "10:00"))]);
    expect([s.hypeCount, s.hypeDownAt]).toEqual([0, on(3, "10:00")]);
  });

  it("늦게 도착해도 결과가 같다", () => {
    const events = [hype("up", on(1, "10:00")), hype("up", on(2, "10:00")), hype("up", on(9, "10:00")), hype("down", on(10, "10:00"))];
    const forward = foldState(bookmark, events);
    expect(foldState(bookmark, [...events].reverse())).toEqual(forward);
    expect(forward.hypeCount).toBe(0);
  });

  it("작업자가 보낸 hype · 조회는 접지 않는다", () => {
    const s = foldState(bookmark, [
      hype("up", on(1, "10:00"), "auto"),
      ev({ type: "viewed", change: {}, createdAt: on(1, "10:00"), actor: "auto" }),
    ]);
    expect([s.hypeCount, s.viewCount]).toEqual([0, 0]);
  });
});
