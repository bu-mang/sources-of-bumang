// DB 시험 공통 — 시험 DB(sob_test)를 처음 상태로 만들고 예시 묶음을 보낸다.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IngestResponse } from "@sob/contract";
import { sql } from "drizzle-orm";
import { createDb, requireEnv, type Db } from "../src/db/client.js";
import { migrateAndSeed } from "../src/db/migrate.js";
import { ingestEnvelope } from "../src/ingest/ingest.js";

const FIXTURES = join(__dirname, "..", "..", "..", "packages", "contract", "fixtures", "valid");
export const fixture = (name: string) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as Record<string, any>;
export const ALL_FIXTURES = [
  "01-phone-bookmark.json",
  "02-vault-conversation.json",
  "03-phone-diary.json",
  "04-digester-digest-and-funnel.json",
  "05-phone-viewed-and-hype.json",
  "06-mac-every-kind.json",
];

export async function openTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const { db, pool } = createDb(requireEnv("TEST_DATABASE_URL"));
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await migrateAndSeed(db);
  return { db, close: () => pool.end() };
}

export async function clear(db: Db): Promise<void> {
  await db.execute(
    sql`truncate entry_state, digest_jobs, source_texts, events, revisions, entries, sessions, auth_log, login_bans, owner restart identity cascade`,
  );
  // 로그인으로 새로 생긴 기기는 지우고, 지역 스위치는 기본(kr)으로
  await db.execute(sql`delete from devices where id not in ('phone', 'mac', 'mac-claude', 'mac-digester')`);
  await db.execute(sql`update login_policy set mode = 'kr', allow_ips = '{}', open_until = null`);
}

export async function send(db: Db, envelope: unknown): Promise<IngestResponse> {
  const outcome = await ingestEnvelope(db, envelope);
  if (outcome.status !== 200) throw new Error(`묶음 거절: ${outcome.body.error}`);
  return outcome.body;
}

export async function sendAll(db: Db): Promise<void> {
  for (const name of ALL_FIXTURES) await send(db, fixture(name));
}
