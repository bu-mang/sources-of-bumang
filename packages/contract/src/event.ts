// 사건(event) — 상태가 바뀌면 원래 기록을 고치지 않고 사건 한 줄을 보낸다.
// DB가 사건을 모아 지금 상태를 만든다. 누가 보냈는지는 묶음의 device로 남는다.
import { z } from "zod";
import { TOPIC_STATUSES } from "./entry.js";
import { AxesList, TagsList, Timestamp, TopicsList, Ulid, Visibility } from "./primitives.js";

const Base = z.strictObject({
  kind: z.literal("event"),
  id: Ulid,
  /** 어느 기록에 대한 사건인지 */
  ref: Ulid,
  created_at: Timestamp,
  source: z.string().min(1).max(500).optional(),
  note: z.string().min(1).max(2000).optional(),
});

/** 주제의 상태(탐구 중 · 쉼 · 끝남). 탐구 중인 주제는 몇 개든 된다. ref가 주제인지는 서버가 확인한다. */
const StatusEvent = Base.extend({
  type: z.literal("status"),
  change: z.strictObject({ status: z.enum(TOPIC_STATUSES) }),
});

// 축 · 주제 · 태그는 칸 전체를 새 값으로 바꾼다(빈 목록이면 비움).
const AxesEvent = Base.extend({ type: z.literal("axes"), change: z.strictObject({ axes: AxesList }) });
const TopicsEvent = Base.extend({ type: z.literal("topics"), change: z.strictObject({ topics: TopicsList }) });
const TagsEvent = Base.extend({ type: z.literal("tags"), change: z.strictObject({ tags: TagsList }) });

const VisibilityEvent = Base.extend({
  type: z.literal("visibility"),
  change: z.strictObject({ visibility: Visibility }),
});

/** 같은 URL을 또 저장했다 — 관심의 신호. note에 이번에 저장한 이유를 적을 수 있다. */
const ResavedEvent = Base.extend({ type: z.literal("resaved") });

/** 열어 봤다 — SoB에서 열면 저절로 보낸다. 한 시간 안에 다시 연 건 한 번으로 친다. 나만 보낸다. */
const ViewedEvent = Base.extend({ type: z.literal("viewed") });

/**
 * hype — 자극이 됐다(up) · 이제는 덜하다(down). 나만 누른다.
 * 방향마다 3일에 한 번. 3일 안에 같은 방향을 또 누르면 방금 것이 취소된다. 0 아래로는 안 내려간다.
 */
export const HYPE_DIRECTIONS = ["up", "down"] as const;
/** hype를 다시 누르면 취소되는 시간 — 화면도 이 값으로 버튼 상태를 그린다. */
export const HYPE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
/** 이 시간 안에 다시 연 건 조회 한 번으로 친다. */
export const VIEW_MERGE_MS = 60 * 60 * 1000;
const HypeEvent = Base.extend({
  type: z.literal("hype"),
  change: z.strictObject({ hype: z.enum(HYPE_DIRECTIONS) }),
});

/** 지우기. DB에서 본문과 원문까지 실제로 지운다. 남는 건 id뿐이다. */
const DeleteEvent = Base.extend({ type: z.literal("delete") });

export const Event = z.discriminatedUnion(
  "type",
  [StatusEvent, AxesEvent, TopicsEvent, TagsEvent, VisibilityEvent, ResavedEvent, ViewedEvent, HypeEvent, DeleteEvent],
  {
    error: (issue) =>
      issue.code === "invalid_union"
        ? "type은 status · axes · topics · tags · visibility · resaved · viewed · hype · delete 중 하나"
        : undefined,
  },
);

export type Event = z.output<typeof Event>;
export type EventInput = z.input<typeof Event>;
export type EventType = Event["type"];

export const EVENT_TYPES = [
  "status",
  "axes",
  "topics",
  "tags",
  "visibility",
  "resaved",
  "viewed",
  "hype",
  "delete",
] as const satisfies readonly EventType[];
