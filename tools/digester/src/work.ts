// 일하는 순서 — 일감 집기 → 원문 → Claude → 다듬기 → /ingest → 일감 끝내기. 한 번에 하나씩 한다.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ApiError, isoNow, type Api, type JobsApi } from "@sob/client";
import { JOB_MAX_ATTEMPTS, newUlid, type FinishRequest, type ItemInput, type JobChoices, type JobView, type SourceText } from "@sob/contract";
import type { Ask } from "./claude.js";
import { CannotDo, ClaudeUnavailable, TryLater } from "./errors.js";
import type { FetchSource } from "./source.js";
import {
  CLASSIFY_SYSTEM,
  DIGEST_SYSTEM,
  classifyPrompt,
  classifySchema,
  cleanAxes,
  cleanTags,
  cleanTopics,
  digestBody,
  digestPrompt,
  digestSchema,
  suggestion,
  type Sorted,
} from "./write.js";

export type WorkerApi = Pick<Api, "ingest"> & Pick<JobsApi, "claim" | "finish">;
export type Deps = { api: WorkerApi; ask: Ask; fetchSource: FetchSource; goals: () => string | null; now?: () => Date; log?: (line: string) => void };
export type Done = { entryId: string; task: JobView["task"]; result: "done" | "later" | "failed" | "lost"; detail: string };
export type WorkReport = { done: Done[]; stopped: string | null };

export const vaultDir = () => process.env.SOB_VAULT_DIR ?? resolve(__dirname, "../../../../sob-vault");

/** 목표 — 보관소의 정본을 바로 읽는다. 없으면 목표 없이 요약한다. */
export function readGoals(): string | null {
  try {
    return readFileSync(join(vaultDir(), "goals.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim().slice(0, 20_000) || null;
  } catch {
    return null;
  }
}

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 요약본 id는 북마크마다 하나로 정해 둔다 — 중간에 끊겨 다시 보내도 요약본이 둘이 되지 않고 새 판이 된다. */
export function digestId(bookmarkId: string): string {
  const hash = createHash("sha256").update(`digest:${bookmarkId}`).digest();
  return bookmarkId.slice(0, 10) + [...hash.subarray(0, 16)].map((b) => ALPHABET[b % 32]).join("");
}

/** 빈 칸(아직 아무도 안 정한 칸)만 사건으로 채운다. */
function sortingEvents(entry: JobView["entry"], sorted: Sorted, choices: JobChoices, source: string, now: Date, note: string | null): ItemInput[] {
  const values = { axes: cleanAxes(sorted.axes), topics: cleanTopics(sorted.topics, choices), tags: cleanTags(sorted.tags) };
  const items: ItemInput[] = [];
  for (const type of ["axes", "topics", "tags"] as const) {
    if (entry[type].by !== null || values[type].length === 0) continue;
    items.push({
      kind: "event",
      id: newUlid(now.getTime()),
      ref: entry.id,
      created_at: isoNow(now),
      source,
      type,
      change: { [type]: values[type] },
      ...(note && items.length === 0 ? { note } : {}),
    } as ItemInput);
  }
  return items;
}

type Made = { items: ItemInput[]; source?: SourceText; detail: string };

async function makeDigest(job: JobView, choices: JobChoices, { ask, fetchSource, goals }: Deps, now: Date): Promise<Made> {
  const { entry } = job;
  if (!entry.url) throw new CannotDo("주소가 없는 북마크");
  const source = await fetchSource(entry.url, { last: job.attempt >= JOB_MAX_ATTEMPTS });
  if (!source.text && !source.title && !source.description && !entry.title && !entry.note) {
    throw new CannotDo(`읽을 것이 없음 — ${source.why_shallow ?? "원문을 못 읽음"}`);
  }
  const { prompt, clipped } = digestPrompt(entry, source, choices, goals());
  const { value, model } = await ask({ system: DIGEST_SYSTEM, prompt, schema: digestSchema(choices) });
  const how = source.text ? (source.videoId ? "youtube-transcript" : source.text.method) : "shallow";
  const from = `digester:${how}`;
  const title = (source.title ?? entry.title)?.replace(/\s+/g, " ").trim().slice(0, 300);
  const digest: ItemInput = {
    kind: "digest",
    id: digestId(entry.id),
    ref: entry.id,
    created_at: isoNow(now),
    source: from,
    ...(title ? { title } : {}),
    body: digestBody(value, source, clipped),
    made_by: model,
    depth: source.text ? "deep" : "shallow",
  };
  return {
    items: [digest, ...sortingEvents(entry, value, choices, from, now, null)],
    source: source.text ?? undefined,
    detail: source.text ? "깊은 요약" : `얕은 요약(${source.why_shallow ?? "원문을 못 읽음"})`,
  };
}

async function makeSorting(job: JobView, choices: JobChoices, { ask }: Deps, now: Date): Promise<Made> {
  const { entry } = job;
  if (!entry.body && !entry.title) throw new CannotDo("분류할 글이 없음");
  const { value } = await ask({ system: CLASSIFY_SYSTEM, prompt: classifyPrompt(entry, choices), schema: classifySchema(choices) });
  const items = sortingEvents(entry, value, choices, "digester:classify", now, suggestion(value.new_topic));
  return { items, detail: items.length ? `${items.length}칸 채움` : "채울 칸 없음" };
}

async function workOne(job: JobView, choices: JobChoices, deps: Deps): Promise<{ done: Done; stop: string | null }> {
  const { api, now = () => new Date() } = deps;
  const base = { entryId: job.entry.id, task: job.task };
  const finish = async (req: FinishRequest, result: Done["result"], detail: string, stop: string | null = null) => {
    try {
      const { state } = await api.finish(job.id, req);
      return { done: { ...base, result: state === "failed" ? "failed" : result, detail }, stop };
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) return { done: { ...base, result: "lost" as const, detail: error.message }, stop };
      throw error;
    }
  };
  const attempt = job.attempt;
  let made: Made;
  try {
    made = await (job.task === "digest" ? makeDigest(job, choices, deps, now()) : makeSorting(job, choices, deps, now()));
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 1000) || "알 수 없는 오류";
    if (error instanceof ClaudeUnavailable) return finish({ outcome: "release", attempt, error: reason }, "later", reason, reason);
    if (error instanceof CannotDo) return finish({ outcome: "give_up", attempt, error: reason }, "failed", reason);
    // 예상 못 한 오류도 한 번의 실패로 친다 — 일감 하나가 나머지를 막지 않게.
    return finish({ outcome: "retry", attempt, error: error instanceof TryLater ? reason : `예상 못 한 오류 — ${reason}`.slice(0, 1000) }, "later", reason);
  }
  if (made.items.length > 0) {
    const { results } = await api.ingest(made.items);
    const refused = results.find((r) => r.result === "rejected");
    if (refused) {
      const reason = `SoB가 받지 않음 — ${refused.reason ?? "이유 없음"}`.slice(0, 1000);
      return finish({ outcome: "give_up", attempt, error: reason }, "failed", reason);
    }
  }
  return finish({ outcome: "done", attempt, ...(made.source ? { source: made.source } : {}) }, "done", made.detail);
}

/** 대기열을 limit개까지 처리한다. entryId를 주면 그 기록의 일감만. */
export async function work(deps: Deps, { limit, entryId }: { limit: number; entryId?: string }): Promise<WorkReport> {
  const done: Done[] = [];
  while (done.length < limit) {
    const { job, choices } = await deps.api.claim(entryId);
    if (!job || !choices) break;
    const { done: one, stop } = await workOne(job, choices, deps);
    done.push(one);
    deps.log?.(describeOne(one));
    if (stop) return { done, stopped: stop };
  }
  return { done, stopped: null };
}

const MARK = { done: "✓", later: "…", failed: "✗", lost: "–" } as const;
/** 기록의 제목이나 내용은 적지 않는다 — 로그 파일에 남는다. */
export const describeOne = (d: Done) => `${MARK[d.result]} ${d.task === "digest" ? "요약" : "분류"} ${d.entryId} — ${d.detail}`;
