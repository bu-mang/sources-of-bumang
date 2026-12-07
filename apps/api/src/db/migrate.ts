// 마이그레이션 적용: pnpm --filter @sob/api db:migrate
import { join } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, requireEnv, type Db } from "./client.js";
import { seedDevices } from "./devices.js";

export const MIGRATIONS = join(__dirname, "..", "..", "drizzle");

export async function migrateAndSeed(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS });
  await seedDevices(db);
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
