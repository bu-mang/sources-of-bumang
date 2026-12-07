// 미리 적어 두는 기기. 로그인하면 처음 보는 이름은 "나" 기기로 새로 등록된다(2-c).
// AI 기기는 여기 적어 둔 것뿐이다 — 내 비밀번호로 로그인해도 그 세션이 한 일은 AI 것으로 남는다.
import { sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { devices, loginPolicy } from "./schema.js";

export const DEFAULT_DEVICES = [
  { id: "phone", actor: "me" },
  { id: "mac", actor: "me" },
  /** Claude Code 세션에서 시킨 일 — "나"로 친다(12-07) */
  { id: "mac-claude", actor: "me" },
  /** 맥 요약 · 분류 작업자 — 알아서 도는 쪽 */
  { id: "mac-digester", actor: "auto" },
] as const;

/** 로그인 허용 지역의 한 줄 — 없을 때만 넣는다(기본 kr). */
export async function seedLoginPolicy(db: Db): Promise<void> {
  await db.insert(loginPolicy).values({ id: 1 }).onConflictDoNothing();
}

export async function seedDevices(db: Db): Promise<void> {
  await db
    .insert(devices)
    .values([...DEFAULT_DEVICES])
    .onConflictDoUpdate({ target: devices.id, set: { actor: sql`excluded.actor` } });
}
