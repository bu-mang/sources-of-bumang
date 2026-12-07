// 사건(event) — 상태가 바뀌면 원래 기록을 고치지 않고 사건 한 줄을 보낸다.
// DB가 사건을 모아 지금 상태를 만든다. 누가 보냈는지는 묶음의 device로 남는다.
import { z } from "zod";
import { BOOKMARK_STATUSES, TOPIC_STATUSES } from "./entry.js";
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

/** 북마크(안 봄 · 봤음 · 다시 볼 것)나 주제(탐구 중 · 쉼 · 끝남)의 상태. 어느 쪽에 맞는지는 서버가 ref의 종류로 확인한다. */
const StatusEvent = Base.extend({
  type: z.literal("status"),
  change: z.strictObject({ status: z.enum([...BOOKMARK_STATUSES, ...TOPIC_STATUSES]) }),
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

/** 지우기. DB에서 본문과 원문까지 실제로 지운다. 남는 건 id뿐이다. */
const DeleteEvent = Base.extend({ type: z.literal("delete") });

export const Event = z.discriminatedUnion(
  "type",
  [StatusEvent, AxesEvent, TopicsEvent, TagsEvent, VisibilityEvent, ResavedEvent, DeleteEvent],
  {
    error: (issue) =>
      issue.code === "invalid_union"
        ? "type은 status · axes · topics · tags · visibility · resaved · delete 중 하나"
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
  "delete",
] as const satisfies readonly EventType[];
