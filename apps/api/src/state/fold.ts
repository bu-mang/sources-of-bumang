// 사건 접기 — 기록 하나의 사건 전부를 시각 순서로 접어 "지금 모습"을 만든다(2-b 결정).
// 순수 함수라 DB 없이 시험한다. 덧대지 않고 매번 처음부터 접는다 — 늦게 도착한 사건도 제자리에 들어간다.
import { HYPE_WINDOW_MS, VIEW_MERGE_MS, type EventType, type Kind } from "@sob/contract";

export type Actor = "me" | "auto";
const LIST_FIELDS = ["axes", "topics", "tags"] as const;
type ListField = (typeof LIST_FIELDS)[number];

export type FoldEntry = {
  kind: Kind;
  payload: Record<string, unknown>;
  /** 처음 저장한 기기가 나인지 작업자인지 */
  actor: Actor;
};

export type FoldEvent = {
  id: string;
  type: EventType;
  change: Record<string, unknown>;
  createdAt: Date;
  actor: Actor;
};

export type FoldedState = {
  status: string | null;
  visibility: "private" | "blog";
  axes: string[];
  axesBy: Actor | null;
  topics: string[];
  topicsBy: Actor | null;
  tags: string[];
  tagsBy: Actor | null;
  resavedCount: number;
  /** 연 횟수 — 한 시간(VIEW_MERGE_MS) 안에 다시 연 건 한 번 */
  viewCount: number;
  lastViewedAt: Date | null;
  /** hype 수와, 아직 취소할 수 있는 방향별 마지막 누름 */
  hypeCount: number;
  hypeUpAt: Date | null;
  hypeDownAt: Date | null;
  lastEventAt: Date | null;
};

const asList = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : undefined;

function byTime(a: FoldEvent, b: FoldEvent): number {
  const t = a.createdAt.getTime() - b.createdAt.getTime();
  if (t !== 0) return t;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function foldState(entry: FoldEntry, events: readonly FoldEvent[]): FoldedState {
  const p = entry.payload;
  let status = typeof p.status === "string" ? p.status : null;
  let visibility: "private" | "blog" = p.visibility === "blog" ? "blog" : "private";
  let resavedCount = 0;
  let viewCount = 0;
  let countedViewAt: Date | null = null;
  let lastViewedAt: Date | null = null;
  let hypeCount = 0;
  let hypeUpAt: Date | null = null;
  let hypeDownAt: Date | null = null;
  const within = (since: Date | null, now: Date, ms: number) => since !== null && now.getTime() - since.getTime() < ms;

  // 칸마다 내 값 · AI 값을 따로 들고 간다. 처음 저장 때 넣은 값은 비어 있지 않을 때만 친다(비어 있으면 깔때기).
  const mine: Partial<Record<ListField, string[]>> = {};
  const auto: Partial<Record<ListField, string[]>> = {};
  for (const field of LIST_FIELDS) {
    const initial = asList(p[field]);
    if (initial && initial.length > 0) (entry.actor === "me" ? mine : auto)[field] = initial;
  }

  const sorted = [...events].sort(byTime);
  for (const event of sorted) {
    switch (event.type) {
      case "status":
        if (typeof event.change.status === "string") status = event.change.status;
        break;
      case "visibility":
        if (event.change.visibility === "blog" || event.change.visibility === "private") visibility = event.change.visibility;
        break;
      case "axes":
      case "topics":
      case "tags": {
        const value = asList(event.change[event.type]);
        // 내가 보낸 빈 목록은 "없음으로 확정" — AI가 다시 채우지 않는다.
        if (value) (event.actor === "me" ? mine : auto)[event.type] = value;
        break;
      }
      case "resaved":
        resavedCount += 1;
        break;
      case "viewed":
        // 조회 · hype는 나만 남긴다(/ingest가 막는다). 혹시 들어와도 접지 않는다.
        if (event.actor !== "me") break;
        if (!within(countedViewAt, event.createdAt, VIEW_MERGE_MS)) {
          viewCount += 1;
          countedViewAt = event.createdAt;
        }
        lastViewedAt = event.createdAt;
        break;
      case "hype": {
        if (event.actor !== "me") break;
        // 방향마다 3일에 한 번. 3일 안에 같은 방향을 또 누르면 방금 것을 취소한다.
        if (event.change.hype === "up") {
          if (within(hypeUpAt, event.createdAt, HYPE_WINDOW_MS)) {
            hypeCount = Math.max(0, hypeCount - 1);
            hypeUpAt = null;
          } else {
            hypeCount += 1;
            hypeUpAt = event.createdAt;
          }
        } else if (event.change.hype === "down") {
          if (within(hypeDownAt, event.createdAt, HYPE_WINDOW_MS)) {
            hypeCount += 1;
            hypeDownAt = null;
          } else if (hypeCount > 0) {
            hypeCount -= 1;
            hypeDownAt = event.createdAt;
          }
          // 0이면 내릴 게 없다 — 아무 일도 없고, 취소 창도 열지 않는다.
        }
        break;
      }
      case "delete":
        break;
    }
  }

  const pick = (field: ListField): [string[], Actor | null] => {
    const m = mine[field];
    if (m) return [m, "me"];
    const a = auto[field];
    if (a) return [a, "auto"];
    return [[], null];
  };
  const [axes, axesBy] = pick("axes");
  const [topics, topicsBy] = pick("topics");
  const [tags, tagsBy] = pick("tags");

  return {
    status,
    visibility,
    axes,
    axesBy,
    topics,
    topicsBy,
    tags,
    tagsBy,
    resavedCount,
    viewCount,
    lastViewedAt,
    hypeCount,
    hypeUpAt,
    hypeDownAt,
    lastEventAt: sorted.at(-1)?.createdAt ?? null,
  };
}
