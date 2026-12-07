// DB를 Nest에 넣는다. 데코레이터 정보 대신 토큰(DB)으로 주입해서 테스트 도구와도 잘 맞게 둔다.
import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import type { Pool } from "pg";
import { createDb, requireEnv } from "./client.js";

export const DB = Symbol("DB");
const POOL = Symbol("POOL");

@Global()
@Module({
  providers: [
    { provide: POOL, useFactory: () => createDb(requireEnv("DATABASE_URL")) },
    { provide: DB, inject: [POOL], useFactory: (conn: ReturnType<typeof createDb>) => conn.db },
  ],
  exports: [DB],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(POOL) private readonly conn: { pool: Pool }) {}

  async onApplicationShutdown(): Promise<void> {
    await this.conn.pool.end();
  }
}
