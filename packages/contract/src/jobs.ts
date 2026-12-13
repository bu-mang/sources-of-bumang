// 대기열 규약 — 맥 요약 · 분류 작업자(mac-digester)가 일감을 집고 끝내는 모양.
// 요약본과 분류는 여기로 보내지 않는다. 다른 기록처럼 /ingest로 보내고, 여기서는 일감의 상태와 원문만 다룬다.
import { z } from "zod";
import { KINDS, TOPIC_STATUSES } from "./entry.js";
import { Slug, Ulid } from "./primitives.js";
import { Field } from "./read.js";

export const JOB_TASKS = ["digest", "classify"] as const;
export const JOB_STATES = ["queued", "taken", "done", "failed", "canceled"] as const;
/** 이만큼 실패하면 멈추고 이유를 남긴다 */
export const JOB_MAX_ATTEMPTS = 3;

export const SOURCE_METHODS = ["transcript", "article"] as const;
/** 원문 — 비공개. 서버의 source_texts에만 두고 조회 답에는 싣지 않는다. */
export const SourceText = z.strictObject({
  method: z.enum(SOURCE_METHODS),
  text: z.string().min(1).max(1_000_000),
});
export type SourceText = z.output<typeof SourceText>;

export const ClaimRequest = z.strictObject({
  /** 이 기록의 일감만 — 비우면 기다린 순서대로 */
  entry_id: Ulid.optional(),
});
export type ClaimRequest = z.output<typeof ClaimRequest>;

export const JobView = z.strictObject({
  id: z.number().int(),
  task: z.enum(JOB_TASKS),
  /** 몇 번째 시도인지 — 끝낼 때 그대로 돌려보낸다(잠금이 풀려 남이 다시 집은 일감을 끝내지 못하게) */
  attempt: z.number().int(),
  lease_until: z.string(),
  entry: z.strictObject({
    id: Ulid,
    kind: z.enum(KINDS),
    title: z.string().nullable(),
    url: z.string().nullable(),
    note: z.string().nullable(),
    body: z.string().nullable(),
    created_at: z.string(),
    axes: Field,
    topics: Field,
    tags: Field,
  }),
});
export type JobView = z.output<typeof JobView>;

/** 분류할 때 고를 수 있는 것 — 지금 있는 주제와 자주 쓴 태그 */
export const JobChoices = z.strictObject({
  topics: z.array(z.strictObject({ slug: Slug, title: z.string(), status: z.enum(TOPIC_STATUSES).nullable() })),
  tags: z.array(z.string()),
});
export type JobChoices = z.output<typeof JobChoices>;

export const ClaimResponse = z.strictObject({ job: JobView.nullable(), choices: JobChoices.nullable() });
export type ClaimResponse = z.output<typeof ClaimResponse>;

const attempt = z.number().int().min(1);
const reason = z.string().min(1).max(1000);

/**
 * 일감 끝내기
 * - done: 끝남. 원문이 있으면 같이 보낸다
 * - retry: 이번엔 안 됨 — 한 시간 뒤 다시(세 번째면 멈춤)
 * - give_up: 다시 해도 안 될 일 — 바로 멈춤
 * - release: 일감 탓이 아님(Claude 로그인 · 사용 한도) — 시도 횟수를 세지 않고 돌려놓음
 */
export const FinishRequest = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("done"), attempt, source: SourceText.optional() }),
  z.strictObject({ outcome: z.literal("retry"), attempt, error: reason }),
  z.strictObject({ outcome: z.literal("give_up"), attempt, error: reason }),
  z.strictObject({ outcome: z.literal("release"), attempt, error: reason }),
]);
export type FinishRequest = z.output<typeof FinishRequest>;

export const FinishResponse = z.strictObject({ state: z.enum(JOB_STATES) });
export type FinishResponse = z.output<typeof FinishResponse>;

export const JobsStatus = z.strictObject({
  queued: z.number().int(),
  taken: z.number().int(),
  done: z.number().int(),
  failed: z.number().int(),
  /** 멈춘 일감과 이유(최근 20개) */
  failures: z.array(
    z.strictObject({
      entry_id: Ulid,
      task: z.enum(JOB_TASKS),
      title: z.string().nullable(),
      url: z.string().nullable(),
      error: z.string().nullable(),
      at: z.string(),
    }),
  ),
});
export type JobsStatus = z.output<typeof JobsStatus>;
