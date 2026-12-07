// 지금 상태 저장 — 기록 하나의 사건을 전부 읽어 접고 entry_state를 통째로 바꾼다.
// /ingest의 같은 트랜잭션 안에서 부른다. 다시 만들기(rebuild)도 같은 함수를 쓴다.
import { eq, isNull } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import { devices, entries, entryState, events } from "../db/schema.js";
import { foldState, type FoldEvent } from "./fold.js";

export async function refreshState(tx: Tx | Db, entryId: string): Promise<void> {
  const [entry] = await tx
    .select({ kind: entries.kind, payload: entries.payload, actor: devices.actor })
    .from(entries)
    .innerJoin(devices, eq(devices.id, entries.firstDevice))
    .where(eq(entries.id, entryId));
  if (!entry) return;

  const rows: FoldEvent[] = await tx
    .select({ id: events.id, type: events.type, change: events.change, createdAt: events.createdAt, actor: devices.actor })
    .from(events)
    .innerJoin(devices, eq(devices.id, events.device))
    .where(eq(events.ref, entryId));

  const state = { ...foldState(entry, rows), updatedAt: new Date() };
  await tx
    .insert(entryState)
    .values({ entryId, ...state })
    .onConflictDoUpdate({ target: entryState.entryId, set: state });
}

/** 지금 상태를 사건으로 다시 만든다. onlyMissing이면 아직 상태가 없는 기록만(마이그레이션 직후 채우기). */
export async function rebuildStates(db: Db, { onlyMissing = false } = {}): Promise<number> {
  const base = db.select({ id: entries.id }).from(entries).leftJoin(entryState, eq(entryState.entryId, entries.id));
  const targets = onlyMissing ? await base.where(isNull(entryState.entryId)) : await base;
  for (const { id } of targets) await db.transaction((tx) => refreshState(tx, id));
  return targets.length;
}
