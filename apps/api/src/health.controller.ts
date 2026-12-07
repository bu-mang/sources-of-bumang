import { Controller, Get, Inject } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { DB } from "./db/db.module.js";

@Controller()
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get("health")
  async health(): Promise<{ ok: true; db: boolean }> {
    const db = await this.db.execute(sql`select 1`).then(
      () => true,
      () => false,
    );
    return { ok: true, db };
  }
}
