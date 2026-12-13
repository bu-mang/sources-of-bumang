// 대기열의 본체 — 집기 · 끝내기 · 현황. Nest에 기대지 않는 함수라 실제 DB에 대고 바로 시험한다.
import { JOB_MAX_ATTEMPTS, type ClaimResponse, type FinishRequest, type JobChoices, type JobsStatus } from "@sob/contract";
import { and, asc, count, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { digestJobs, entries, entryState, sourceTexts } from "../db/schema.js";

/** 집은 일감을 잡고 있는 시간 — 맥이 중간에 꺼져도 이만큼 지나면 다시 나온다 */
export const LEASE_MS = 15 * 60_000;
/** 실패한 일감이 쉬는 시간 */
export const RETRY_AFTER_MS = 60 * 60_000;
const TAG_CHOICES = 150;

const later = (now: Date, ms: number) => new Date(now.getTime() + ms);

/** 일감 하나를 집는다. 여럿이 동시에 불러도 같은 일감을 둘이 집지 않는다(skip locked). */
export async function claimJob(db: Db, worker: string, { entryId, now = new Date() }: { entryId?: string; now?: Date } = {}): Promise<ClaimResponse> {
  const ready = or(isNull(digestJobs.leaseUntil), lte(digestJobs.leaseUntil, now));

  // 잡은 채로 세 번 끊긴 일감은 멈춘다 — 안 그러면 작업자를 죽이는 일감이 끝없이 돈다.
  await db
    .update(digestJobs)
    .set({ state: "failed", error: sql`coalesce(${digestJobs.error}, '작업이 중간에 끊김')`, leaseUntil: null, updatedAt: now })
    .where(and(eq(digestJobs.state, "taken"), lte(digestJobs.leaseUntil, now), sql`${digestJobs.attempts} >= ${JOB_MAX_ATTEMPTS}`));

  const job = await db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: digestJobs.id })
      .from(digestJobs)
      .where(and(inArray(digestJobs.state, ["queued", "taken"]), ready, entryId ? eq(digestJobs.entryId, entryId) : undefined))
      .orderBy(asc(digestJobs.createdAt), asc(digestJobs.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    const [taken] = await tx
      .update(digestJobs)
      .set({ state: "taken", claimedBy: worker, leaseUntil: later(now, LEASE_MS), attempts: sql`${digestJobs.attempts} + 1`, updatedAt: now })
      .where(eq(digestJobs.id, next.id))
      .returning();
    return taken!;
  });
  if (!job) return { job: null, choices: null };

  const [row] = await db
    .select({ e: entries, s: entryState })
    .from(entries)
    .leftJoin(entryState, eq(entryState.entryId, entries.id))
    .where(eq(entries.id, job.entryId));
  const { e, s } = row!;
  return {
    job: {
      id: job.id,
      task: job.task,
      attempt: job.attempts,
      lease_until: job.leaseUntil!.toISOString(),
      entry: {
        id: e.id,
        kind: e.kind,
        title: e.title,
        url: e.url,
        note: typeof e.payload.note === "string" ? e.payload.note : null,
        body: e.body,
        created_at: e.createdAt.toISOString(),
        axes: { value: s?.axes ?? [], by: s?.axesBy ?? null },
        topics: { value: s?.topics ?? [], by: s?.topicsBy ?? null },
        tags: { value: s?.tags ?? [], by: s?.tagsBy ?? null },
      },
    },
    choices: await choices(db),
  };
}

async function choices(db: Db): Promise<JobChoices> {
  const topics = await db
    .select({ slug: sql<string>`${entries.payload}->>'slug'`, title: entries.title, status: entryState.status })
    .from(entries)
    .leftJoin(entryState, eq(entryState.entryId, entries.id))
    .where(and(eq(entries.kind, "topic"), isNull(entries.deletedAt)))
    .orderBy(asc(entries.createdAt));
  const tags = await db.execute<{ tag: string }>(
    sql`select t.tag from ${entryState} s join ${entries} e on e.id = s.entry_id and e.deleted_at is null
        cross join lateral unnest(s.tags) as t(tag) group by t.tag order by count(*) desc, t.tag limit ${TAG_CHOICES}`,
  );
  return {
    topics: topics.map((t) => ({ slug: t.slug, title: t.title ?? t.slug, status: t.status as JobChoices["topics"][number]["status"] })),
    tags: tags.rows.map((r) => r.tag),
  };
}

export type FinishOutcome = { state: (typeof digestJobs.$inferSelect)["state"] } | { lost: true };

/** 집은 일감을 끝낸다. 그 사이 잠금을 잃었거나(남이 다시 집음) 기록이 지워졌으면 lost. */
export async function finishJob(db: Db, worker: string, id: number, req: FinishRequest, now = new Date()): Promise<FinishOutcome> {
  return db.transaction(async (tx) => {
    const [found] = await tx.select({ entryId: digestJobs.entryId }).from(digestJobs).where(eq(digestJobs.id, id));
    if (!found) return { lost: true };
    // 지우기(purge)와 같은 순서로 기록 → 일감을 잠근다. 지워진 기록의 원문이 뒤늦게 다시 쌓이지 않게.
    const [entry] = await tx.select({ deletedAt: entries.deletedAt }).from(entries).where(eq(entries.id, found.entryId)).for("update");
    const [job] = await tx.select().from(digestJobs).where(eq(digestJobs.id, id)).for("update");
    if (!entry || entry.deletedAt || !job) return { lost: true };
    if (job.state !== "taken" || job.claimedBy !== worker || job.attempts !== req.attempt) return { lost: true };

    const close = async (set: Partial<typeof digestJobs.$inferInsert>): Promise<FinishOutcome> => {
      const [row] = await tx
        .update(digestJobs)
        .set({ leaseUntil: null, updatedAt: now, ...set })
        .where(eq(digestJobs.id, id))
        .returning({ state: digestJobs.state });
      return { state: row!.state };
    };
    switch (req.outcome) {
      case "done": {
        if (req.source) {
          const source = { text: req.source.text, method: req.source.method, fetchedAt: now };
          await tx.insert(sourceTexts).values({ entryId: job.entryId, ...source }).onConflictDoUpdate({ target: sourceTexts.entryId, set: source });
        }
        return close({ state: "done", error: null });
      }
      case "retry":
        return job.attempts >= JOB_MAX_ATTEMPTS
          ? close({ state: "failed", error: req.error })
          : close({ state: "queued", error: req.error, leaseUntil: later(now, RETRY_AFTER_MS) });
      case "give_up":
        return close({ state: "failed", error: req.error });
      case "release":
        return close({ state: "queued", error: req.error, attempts: job.attempts - 1 });
    }
  });
}

export async function jobsStatus(db: Db): Promise<JobsStatus> {
  const counts = await db.select({ state: digestJobs.state, n: count() }).from(digestJobs).groupBy(digestJobs.state);
  const n = (state: string) => counts.find((c) => c.state === state)?.n ?? 0;
  const failures = await db
    .select({ j: digestJobs, title: entries.title, url: entries.url })
    .from(digestJobs)
    .innerJoin(entries, eq(entries.id, digestJobs.entryId))
    .where(and(eq(digestJobs.state, "failed"), isNull(entries.deletedAt)))
    .orderBy(desc(digestJobs.updatedAt))
    .limit(20);
  return {
    queued: n("queued"),
    taken: n("taken"),
    done: n("done"),
    failed: n("failed"),
    failures: failures.map(({ j, title, url }) => ({ entry_id: j.entryId, task: j.task, title, url, error: j.error, at: j.updatedAt.toISOString() })),
  };
}

/** 멈춘 일감을 다시 대기열로 — 되살린 수를 돌려준다. 같은 일감이 이미 열려 있으면 건너뛴다. */
export async function retryFailed(db: Db, now = new Date()): Promise<number> {
  const rows = await db
    .update(digestJobs)
    .set({ state: "queued", attempts: 0, leaseUntil: null, updatedAt: now })
    .where(
      and(
        eq(digestJobs.state, "failed"),
        sql`not exists (select 1 from digest_jobs o where o.entry_id = ${digestJobs.entryId} and o.task = ${digestJobs.task} and o.state in ('queued', 'taken'))`,
        sql`exists (select 1 from entries e where e.id = ${digestJobs.entryId} and e.deleted_at is null)`,
      ),
    )
    .returning({ id: digestJobs.id });
  return rows.length;
}
