// 읽기 규약 — GET /entries의 조건과 답의 모양. API · MCP · 휴대폰 앱이 같이 쓴다.
import { z } from "zod";
import { KINDS, TOPIC_STATUSES } from "./entry.js";
import { EVENT_TYPES } from "./event.js";
import { formatIssues } from "./envelope.js";
import { Axis, Slug, Tag, Timestamp, Ulid } from "./primitives.js";

export const ACTORS = ["me", "auto"] as const;
export const Actor = z.enum(ACTORS);
export type Actor = z.output<typeof Actor>;

const Kind = z.enum(KINDS);
export const LIST_SORTS = ["recent", "hype", "views"] as const;
const At = z.string().nullable();

/** 목록 조건 — 주소의 ?뒤 문자열로 들어온다. */
export const ListQuery = z.strictObject({
  /** 종류. 여럿이면 쉼표로: bookmark,diary */
  kind: z
    .string()
    .transform((s) => s.split(",").map((k) => k.trim()).filter(Boolean))
    .pipe(z.array(Kind).min(1))
    .optional(),
  axis: Axis.optional(),
  topic: Slug.optional(),
  tag: Tag.optional(),
  /** 주제의 상태 */
  status: z.enum(TOPIC_STATUSES).optional(),
  /** true면 한 번이라도 연 것, false면 안 본 것 */
  seen: z.stringbool().optional(),
  /** true면 hype가 1 이상인 것 */
  hyped: z.stringbool().optional(),
  /** 검색어 — 띄어 쓴 말이 모두 들어 있는 기록(제목 · 본문 · 메모 · 주소) */
  q: z.string().trim().min(1).max(200).optional(),
  /** 생긴 시각 범위(시간대를 붙인 ISO) */
  from: Timestamp.optional(),
  to: Timestamp.optional(),
  /** 축 · 주제 · 태그 중 빈 칸이 있는 것만(깔때기에 아직 걸려 있는 것) */
  unclassified: z.stringbool().optional(),
  /** 순서 — recent(생긴 순, 기본) · hype(hype 많은 순) · views(많이 연 순) */
  sort: z.enum(LIST_SORTS).default("recent"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** 앞 페이지 답의 next_cursor */
  cursor: z.string().max(200).optional(),
});
export type ListQuery = z.output<typeof ListQuery>;
export type ListQueryInput = z.input<typeof ListQuery>;

const ko = z.locales.ko();

/** 목록 조건을 읽는다. 틀리면 한국어 이유. */
export function parseListQuery(input: unknown): { ok: true; query: ListQuery } | { ok: false; reason: string } {
  const parsed = ListQuery.safeParse(input, { error: ko.localeError });
  return parsed.success ? { ok: true, query: parsed.data } : { ok: false, reason: formatIssues(parsed.error) };
}

/** 칸 하나의 값과 누가 정했는지 — by가 auto면 AI 추측(화면에 ✨), null이면 미분류 */
export const Field = z.strictObject({ value: z.array(z.string()), by: Actor.nullable() });
export type Field = z.output<typeof Field>;

/** 목록에 나오는 기록 한 건 */
export const EntryView = z.strictObject({
  id: Ulid,
  kind: Kind,
  title: z.string().nullable(),
  url: z.string().nullable(),
  note: z.string().nullable(),
  /** 본문 앞부분(목록용) */
  snippet: z.string().nullable(),
  created_at: z.string(),
  received_at: z.string(),
  rev: z.number().int(),
  /** 주제만 — 탐구 중 · 쉼 · 끝남 */
  status: z.string().nullable(),
  visibility: z.enum(["private", "blog"]),
  axes: Field,
  topics: Field,
  tags: Field,
  resaved: z.number().int(),
  /** 연 횟수(한 시간 안에 다시 연 건 한 번). 0이면 안 본 것 */
  views: z.strictObject({ count: z.number().int(), last_at: At }),
  /** up_at · down_at: 아직 취소할 수 있는 마지막 누름. 3일(HYPE_WINDOW_MS) 안이면 그 버튼을 켜진 모양으로 그린다 */
  hype: z.strictObject({ count: z.number().int(), up_at: At, down_at: At }),
  /** 종류마다 다른 나머지 — digest의 ref · depth · made_by, insight의 sources, topic의 slug … */
  extra: z.record(z.string(), z.unknown()),
});
export type EntryView = z.output<typeof EntryView>;

export const ListResponse = z.strictObject({
  items: z.array(EntryView),
  next_cursor: z.string().nullable(),
});
export type ListResponse = z.output<typeof ListResponse>;

/** 기록 하나 자세히 — 본문 전체, 붙은 요약본, 사건 기록 */
export const EntryDetail = EntryView.extend({
  body: z.string().nullable(),
  digests: z.array(
    z.strictObject({
      id: Ulid,
      title: z.string().nullable(),
      depth: z.string().nullable(),
      made_by: z.string().nullable(),
      created_at: z.string(),
    }),
  ),
  events: z.array(
    z.strictObject({
      id: Ulid,
      type: z.enum(EVENT_TYPES),
      change: z.record(z.string(), z.unknown()),
      note: z.string().nullable(),
      device: z.string(),
      by: Actor,
      created_at: z.string(),
    }),
  ),
});
export type EntryDetail = z.output<typeof EntryDetail>;
