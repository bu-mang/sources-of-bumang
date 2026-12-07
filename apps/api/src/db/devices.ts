// 기기 목록 — 2-c(토큰) 전까지는 여기 있는 이름만 받는다.
import { sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { devices } from "./schema.js";

export const DEFAULT_DEVICES = [
  { id: "phone", actor: "me" },
  { id: "mac", actor: "me" },
  /** Claude Code 세션에서 시킨 일 — "나"로 친다(12-07) */
  { id: "mac-claude", actor: "me" },
  /** 맥 요약 · 분류 작업자 — 알아서 도는 쪽 */
  { id: "mac-digester", actor: "auto" },
] as const;

export async function seedDevices(db: Db): Promise<void> {
  await db
    .insert(devices)
    .values([...DEFAULT_DEVICES])
    .onConflictDoUpdate({ target: devices.id, set: { actor: sql`excluded.actor` } });
}
