// SoB DB 표 — 정본 설명은 PLANNING.md "DB 기록 구조 (C안)".
// revisions = 모든 판을 쌓는 장부(INSERT만), entries = 지금 내용을 펼쳐 둔 보기.
import { ACTORS, EVENT_TYPES, KINDS, VISIBILITIES } from "@sob/contract";
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** 내용 칸 — 한 번만 정의하고 entries와 revisions가 같이 쓴다(칸이 어긋나지 않게). */
function contentColumns() {
  return {
    title: text("title"),
    body: text("body"),
    /** 북마크만 */
    url: text("url"),
    /** 종류마다 다른 나머지 — note, status, axes, topics, tags, visibility, digest의 ref · depth, insight의 sources … */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** 서버가 계산한 내용 지문 */
    hash: text("hash").notNull(),
  };
}


/** 기기 — me(내가 직접 · 내가 시켜서) / auto(알아서 도는 작업자) */
export const devices = pgTable("devices", {
  id: text("id").primaryKey(),
  actor: text("actor", { enum: ACTORS }).notNull(),
  /** 2-c에서 채운다. 토큰 원문은 저장하지 않는다. */
  tokenHash: text("token_hash"),
  createdAt: at("created_at").notNull().defaultNow(),
  lastSeenAt: at("last_seen_at"),
});

/** 지금 보기 — 기록 한 건에 한 줄 */
export const entries = pgTable(
  "entries",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: KINDS }).notNull(),
    ...contentColumns(),
    /** 같은 URL 찾기용 — 추적 파라미터를 뺀 주소, 유튜브는 youtube:<영상 id> */
    urlKey: text("url_key"),
    /** 지금 몇 판인지 */
    rev: integer("rev").notNull(),
    /** 기록이 생긴 시각(기기가 보낸 값) */
    createdAt: at("created_at").notNull(),
    receivedAt: at("received_at").notNull().defaultNow(),
    firstDevice: text("first_device")
      .notNull()
      .references(() => devices.id),
    /** 지웠으면 시각. 본문은 실제로 지우고 id만 남긴다. */
    deletedAt: at("deleted_at"),
  },
  (t) => [
    index("entries_kind_created_idx").on(t.kind, t.createdAt),
    index("entries_url_key_idx").on(t.urlKey).where(sql`${t.deletedAt} is null`),
    // 한국어 부분 일치 검색 — pg_trgm 글자 조각 색인 (0001_pg_trgm)
    index("entries_title_trgm_idx").using("gin", t.title.op("gin_trgm_ops")),
    index("entries_body_trgm_idx").using("gin", t.body.op("gin_trgm_ops")),
  ],
);

/** 장부 — 모든 판. INSERT만 한다(지우기 때만 본문을 비운다). */
export const revisions = pgTable(
  "revisions",
  {
    entryId: text("entry_id")
      .notNull()
      .references(() => entries.id),
    rev: integer("rev").notNull(),
    ...contentColumns(),
    device: text("device")
      .notNull()
      .references(() => devices.id),
    receivedAt: at("received_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.rev] })],
);

/** 사건 — 상태가 바뀌면 원래 기록을 고치지 않고 한 줄 쌓는다. */
export const events = pgTable(
  "events",
  {
    id: text("id").primaryKey(),
    ref: text("ref")
      .notNull()
      .references(() => entries.id),
    type: text("type", { enum: EVENT_TYPES }).notNull(),
    change: jsonb("change").$type<Record<string, unknown>>().notNull().default({}),
    note: text("note"),
    device: text("device")
      .notNull()
      .references(() => devices.id),
    createdAt: at("created_at").notNull(),
    receivedAt: at("received_at").notNull().defaultNow(),
  },
  (t) => [index("events_ref_created_idx").on(t.ref, t.createdAt)],
);

const emptyList = () => sql`'{}'::text[]`;

/**
 * 지금 상태 — 사건을 접어 미리 만들어 둔 모습(2-b 결정). 그 기록의 사건 전부로 다시 접어 통째로 바꾼다.
 * *_by: me(내 값) · auto(AI 값) · null(미분류)
 */
export const entryState = pgTable(
  "entry_state",
  {
    entryId: text("entry_id")
      .primaryKey()
      .references(() => entries.id),
    /** 주제(active · paused · done)만 */
    status: text("status"),
    visibility: text("visibility", { enum: VISIBILITIES }).notNull().default("private"),
    axes: text("axes").array().notNull().default(emptyList()),
    axesBy: text("axes_by", { enum: ACTORS }),
    topics: text("topics").array().notNull().default(emptyList()),
    topicsBy: text("topics_by", { enum: ACTORS }),
    tags: text("tags").array().notNull().default(emptyList()),
    tagsBy: text("tags_by", { enum: ACTORS }),
    resavedCount: integer("resaved_count").notNull().default(0),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: at("last_viewed_at"),
    hypeCount: integer("hype_count").notNull().default(0),
    hypeUpAt: at("hype_up_at"),
    hypeDownAt: at("hype_down_at"),
    lastEventAt: at("last_event_at"),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("entry_state_axes_idx").using("gin", t.axes),
    index("entry_state_topics_idx").using("gin", t.topics),
    index("entry_state_tags_idx").using("gin", t.tags),
    index("entry_state_status_idx").on(t.status),
  ],
);

export const JOB_TASKS = ["digest", "classify"] as const;
export const JOB_STATES = ["queued", "taken", "done", "failed", "canceled"] as const;

/** 요약 · 분류 대기열 — 맥 작업자(6번)가 집어 간다. */
export const digestJobs = pgTable(
  "digest_jobs",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    entryId: text("entry_id")
      .notNull()
      .references(() => entries.id),
    /** digest = 요약 + 분류(북마크), classify = 분류만(깔때기) */
    task: text("task", { enum: JOB_TASKS }).notNull(),
    state: text("state", { enum: JOB_STATES }).notNull().default("queued"),
    claimedBy: text("claimed_by"),
    leaseUntil: at("lease_until"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    createdAt: at("created_at").notNull().defaultNow(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // 같은 기록 · 같은 일감은 열려 있는 것이 하나만
    uniqueIndex("digest_jobs_open_uq").on(t.entryId, t.task).where(sql`${t.state} in ('queued', 'taken')`),
    index("digest_jobs_state_created_idx").on(t.state, t.createdAt),
  ],
);

/** 원문(자막 · 본문) — 비공개. 6번에서 채운다. */
export const sourceTexts = pgTable("source_texts", {
  entryId: text("entry_id")
    .primaryKey()
    .references(() => entries.id),
  text: text("text").notNull(),
  method: text("method", { enum: ["transcript", "article"] }).notNull(),
  fetchedAt: at("fetched_at").notNull().defaultNow(),
});
