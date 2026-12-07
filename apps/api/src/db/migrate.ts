// 마이그레이션 적용: pnpm --filter @sob/api db:migrate
import { join } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, requireEnv, type Db } from "./client.js";
import { seedDevices, seedLoginPolicy } from "./devices.js";
import { rebuildStates } from "../state/refresh.js";

export const MIGRATIONS = join(__dirname, "..", "..", "drizzle");

export async function migrateAndSeed(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await seedDevices(db);
  await seedLoginPolicy(db);
  // 지금 상태를 사건으로 전부 다시 접는다 — 표에 칸이 늘었거나 접는 규칙이 바뀌어도 맞게.
  // 나 한 사람의 기록이라 몇 만 건이어도 배포 때 한 번 도는 정도는 괜찮다.
  await rebuildStates(db);
}

if (require.main === module) {
  const { db, pool } = createDb(requireEnv("DATABASE_URL"));
  migrateAndSeed(db)
    .then(() => console.log("마이그레이션과 기기 목록 적용 완료"))
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
