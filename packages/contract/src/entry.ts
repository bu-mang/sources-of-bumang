// 기록(entry) — 종류 아홉. 종류마다 꼭 있어야 하는 필드가 다르다.
import { z } from "zod";
import { AxesList, HttpUrl, Slug, TagsList, Timestamp, TopicsList, Ulid, Visibility } from "./primitives.js";

const Title = z.string().min(1).max(300);
const Body = z.string().min(1).max(1_000_000);

/**
 * 모든 기록에 공통인 필드.
 * - 축 · 주제 · 태그는 비워도 된다("깔때기"). 비어 있으면 맥 작업자가 사건으로 채운다.
 * - hash는 보내지 않는다. 서버가 계산한다.
 */
const Common = z.strictObject({
  id: Ulid,
  created_at: Timestamp,
  /** 어디서 왔는지. 예: phone:share, sob-vault:sessions/2026-11-20-weekend-routine.md */
  source: z.string().min(1).max(500),
  title: Title.optional(),
  axes: AxesList.optional(),
  topics: TopicsList.optional(),
  tags: TagsList.optional(),
  visibility: Visibility.default("private"),
});

// ── 담기 ──────────────────────────────────────────────

export const BOOKMARK_STATUSES = ["unseen", "seen", "revisit"] as const;
export const BookmarkStatus = z.enum(BOOKMARK_STATUSES);

/** 북마크. URL만 있으면 된다. 제목 · 채널 · 길이 · 썸네일은 서버가 채운다. */
export const Bookmark = Common.extend({
  kind: z.literal("bookmark"),
  url: HttpUrl,
  /** 왜 저장했는지. 나만 쓴다 — AI는 채우지 않는다. */
  note: z.string().min(1).max(2000).optional(),
  status: BookmarkStatus.default("unseen"),
});

// ── 쓰기 ──────────────────────────────────────────────

export const Diary = Common.extend({ kind: z.literal("diary"), body: Body });
export const Note = Common.extend({ kind: z.literal("note"), body: Body });
/** AI 대화 기록 · 상담 기록 */
export const Conversation = Common.extend({ kind: z.literal("conversation"), body: Body });

// ── 정리 ──────────────────────────────────────────────

export const DIGEST_DEPTHS = ["deep", "shallow"] as const;

/** 요약본. 북마크 하나에 붙는다. 원문을 읽었으면 deep, 제목 · 설명만 봤으면 shallow. */
export const Digest = Common.extend({
  kind: z.literal("digest"),
  ref: Ulid,
  body: Body,
  /** 만든 작업자 · 모델. 예: claude-opus-5-5 */
  made_by: z.string().min(1).max(100),
  depth: z.enum(DIGEST_DEPTHS),
});

export const Report = Common.extend({ kind: z.literal("report"), title: Title, body: Body });

/** 고쳐 쓰는 문서(목표 같은 정본). 같은 id로 다시 보내면 새 판이 된다. */
export const Doc = Common.extend({ kind: z.literal("doc"), title: Title, body: Body });

/** 인사이트. 어느 기록에서 나왔는지(sources)를 꼭 단다. */
export const Insight = Common.extend({
  kind: z.literal("insight"),
  body: Body,
  sources: z.array(Ulid).min(1, { error: "근거 기록(sources)이 하나 이상 있어야 함" }).max(100),
});

// ── 모으기 ─────────────────────────────────────────────

/** 탐구 중 · 쉼 · 끝남 */
export const TOPIC_STATUSES = ["active", "paused", "done"] as const;
export const TopicStatus = z.enum(TOPIC_STATUSES);

/** 탐구 주제. 다른 기록이 topics: [slug]로 가리킨다. */
export const Topic = Common.extend({
  kind: z.literal("topic"),
  title: Title,
  slug: Slug,
  body: Body.optional(),
  status: TopicStatus.default("active"),
});

export const Entry = z.discriminatedUnion("kind", [
  Bookmark,
  Diary,
  Note,
  Conversation,
  Digest,
  Report,
  Doc,
  Insight,
  Topic,
]);

export type Entry = z.output<typeof Entry>;
export type EntryInput = z.input<typeof Entry>;
export type Kind = Entry["kind"];

export const KINDS = [
  "bookmark",
  "diary",
  "note",
  "conversation",
  "digest",
  "report",
  "doc",
  "insight",
  "topic",
] as const satisfies readonly Kind[];

/** 큰 묶음 — 저장하지 않고 종류에서 계산한다. */
export const KIND_GROUP = {
  bookmark: "담기",
  diary: "쓰기",
  note: "쓰기",
  conversation: "쓰기",
  digest: "정리",
  report: "정리",
  doc: "정리",
  insight: "정리",
  topic: "모으기",
} as const satisfies Record<Kind, string>;
