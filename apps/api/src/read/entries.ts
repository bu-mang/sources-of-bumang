// GET /entries · GET /entries/:id 의 본체 — entries(지금 보기) + entry_state(접어 둔 지금 상태)만 본다.
import type { EntryDetail, EntryView, ListQuery, ListResponse } from "@sob/contract";
import { and, arrayContains, asc, desc, eq, gt, gte, ilike, inArray, isNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { devices, entries, entryState, events } from "../db/schema.js";

const SNIPPET = 200;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** payload 가운데 따로 보여 주는 칸 — 나머지는 extra로 */
const SHOWN = new Set(["note", "status", "axes", "topics", "tags", "visibility"]);

type EntryRow = typeof entries.$inferSelect;
type StateRow = typeof entryState.$inferSelect;

export class BadCursor extends Error {}

function toView(e: EntryRow, s: StateRow | null): EntryView {
  const payload = e.payload ?? {};
  return {
    id: e.id,
    kind: e.kind,
    title: e.title,
    url: e.url,
    note: typeof payload.note === "string" ? payload.note : null,
    snippet: e.body ? e.body.slice(0, SNIPPET) : null,
    created_at: e.createdAt.toISOString(),
    received_at: e.receivedAt.toISOString(),
    rev: e.rev,
    status: s?.status ?? null,
    visibility: s?.visibility ?? "private",
    axes: { value: s?.axes ?? [], by: s?.axesBy ?? null },
    topics: { value: s?.topics ?? [], by: s?.topicsBy ?? null },
    tags: { value: s?.tags ?? [], by: s?.tagsBy ?? null },
    resaved: s?.resavedCount ?? 0,
    views: { count: s?.viewCount ?? 0, last_at: iso(s?.lastViewedAt) },
    hype: { count: s?.hypeCount ?? 0, up_at: iso(s?.hypeUpAt), down_at: iso(s?.hypeDownAt) },
    extra: Object.fromEntries(Object.entries(payload).filter(([key]) => !SHOWN.has(key))),
  };
}

// 커서 = 마지막 기록의 (정렬 값, 생긴 시각, id). id만으로는 생긴 순서가 아니다(vault-sync가 옛 파일에 새 id를 붙인다).
type Cursor = { s: ListQuery["sort"]; k: number; c: string; i: string };

/** 정렬마다 앞에 붙는 값 — recent는 없다(생긴 시각, id만) */
const sortKey = {
  recent: null,
  hype: sql`coalesce(${entryState.hypeCount}, 0)`,
  views: sql`coalesce(${entryState.viewCount}, 0)`,
} as const;
const sortValue = (sort: ListQuery["sort"], s: StateRow | null) =>
  sort === "hype" ? (s?.hypeCount ?? 0) : sort === "views" ? (s?.viewCount ?? 0) : 0;

function encodeCursor(sort: ListQuery["sort"], e: EntryRow, s: StateRow | null): string {
  const cursor: Cursor = { s: sort, k: sortValue(sort, s), c: e.createdAt.toISOString(), i: e.id };
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function decodeCursor(cursor: string, sort: ListQuery["sort"]): Cursor {
  let parsed: Partial<Cursor> | null = null;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<Cursor>;
  } catch {
    // 아래에서 거절
  }
  if (
    parsed &&
    typeof parsed.c === "string" &&
    typeof parsed.i === "string" &&
    typeof parsed.k === "number" &&
    !Number.isNaN(Date.parse(parsed.c))
  ) {
    if (parsed.s !== sort) throw new BadCursor("cursor의 순서(sort)가 이번 조건과 다름 — 같은 sort로 이어 받아 주세요");
    return { s: sort, k: parsed.k, c: parsed.c, i: parsed.i };
  }
  throw new BadCursor("cursor가 올바르지 않음 — 앞 페이지 답의 next_cursor를 그대로 보내 주세요");
}

const escapeLike = (term: string) => term.replace(/[\\%_]/g, (ch) => `\\${ch}`);

export async function listEntries(db: Db, q: ListQuery): Promise<ListResponse> {
  const where: SQL[] = [isNull(entries.deletedAt)];
  if (q.kind) where.push(inArray(entries.kind, q.kind));
  if (q.axis) where.push(arrayContains(entryState.axes, [q.axis]));
  if (q.topic) where.push(arrayContains(entryState.topics, [q.topic]));
  if (q.tag) where.push(arrayContains(entryState.tags, [q.tag]));
  if (q.status) where.push(eq(entryState.status, q.status));
  if (q.seen !== undefined) where.push(q.seen ? gt(entryState.viewCount, 0) : sql`coalesce(${entryState.viewCount}, 0) = 0`);
  if (q.hyped !== undefined) where.push(q.hyped ? gt(entryState.hypeCount, 0) : sql`coalesce(${entryState.hypeCount}, 0) = 0`);
  if (q.from) where.push(gte(entries.createdAt, new Date(q.from)));
  if (q.to) where.push(lte(entries.createdAt, new Date(q.to)));
  if (q.unclassified) {
    // 요약본 · 주제는 분류하지 않는 종류라 뺀다(대기열 규칙과 같게).
    where.push(notInArray(entries.kind, ["digest", "topic"]));
    where.push(or(isNull(entryState.axesBy), isNull(entryState.topicsBy), isNull(entryState.tagsBy))!);
  }
  if (q.q) {
    // 띄어 쓴 말이 모두 들어 있어야 한다. 한국어 부분 일치는 pg_trgm 색인이 받친다.
    for (const term of q.q.split(/\s+/).filter(Boolean)) {
      const pattern = `%${escapeLike(term)}%`;
      where.push(
        or(
          ilike(entries.title, pattern),
          ilike(entries.body, pattern),
          ilike(entries.url, pattern),
          sql`${entries.payload}->>'note' ilike ${pattern}`,
        )!,
      );
    }
  }
  const key = sortKey[q.sort];
  if (q.cursor) {
    const { k, c, i } = decodeCursor(q.cursor, q.sort);
    where.push(
      key
        ? sql`(${key}, ${entries.createdAt}, ${entries.id}) < (${k}::int, ${c}::timestamptz, ${i})`
        : sql`(${entries.createdAt}, ${entries.id}) < (${c}::timestamptz, ${i})`,
    );
  }

  const rows = await db
    .select({ e: entries, s: entryState })
    .from(entries)
    .leftJoin(entryState, eq(entryState.entryId, entries.id))
    .where(and(...where))
    .orderBy(...(key ? [desc(key)] : []), desc(entries.createdAt), desc(entries.id))
    .limit(q.limit + 1);

  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => toView(r.e, r.s)),
    next_cursor: rows.length > q.limit && last ? encodeCursor(q.sort, last.e, last.s) : null,
  };
}

export type GetOutcome = { found: EntryDetail } | { missing: "none" | "deleted" };

export async function getEntry(db: Db, id: string): Promise<GetOutcome> {
  const [row] = await db
    .select({ e: entries, s: entryState })
    .from(entries)
    .leftJoin(entryState, eq(entryState.entryId, entries.id))
    .where(eq(entries.id, id));
  if (!row) return { missing: "none" };
  if (row.e.deletedAt) return { missing: "deleted" };

  const digests = await db
    .select({ id: entries.id, title: entries.title, payload: entries.payload, createdAt: entries.createdAt })
    .from(entries)
    .where(and(eq(entries.kind, "digest"), sql`${entries.payload}->>'ref' = ${id}`, isNull(entries.deletedAt)))
    .orderBy(asc(entries.createdAt));

  const history = await db
    .select({ e: events, actor: devices.actor })
    .from(events)
    .innerJoin(devices, eq(devices.id, events.device))
    .where(eq(events.ref, id))
    .orderBy(asc(events.createdAt), asc(events.id));

  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    found: {
      ...toView(row.e, row.s),
      body: row.e.body,
      digests: digests.map((d) => ({
        id: d.id,
        title: d.title,
        depth: str(d.payload.depth),
        made_by: str(d.payload.made_by),
        created_at: d.createdAt.toISOString(),
      })),
      events: history.map(({ e, actor }) => ({
        id: e.id,
        type: e.type,
        change: e.change,
        note: e.note,
        device: e.device,
        by: actor,
        created_at: e.createdAt.toISOString(),
      })),
    },
  };
}
