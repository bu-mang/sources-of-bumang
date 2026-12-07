import { BadRequestException, Controller, GoneException, Get, Inject, NotFoundException, Param, Query } from "@nestjs/common";
import { Ulid, parseListQuery, type EntryDetail, type ListResponse } from "@sob/contract";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { BadCursor, getEntry, listEntries } from "./entries.js";

@Controller("entries")
export class EntriesController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 목록 — ?kind=bookmark&seen=false&tag=강의&q=장면&sort=hype&limit=50&cursor=… */
  @Get()
  async list(@Query() query: Record<string, unknown>): Promise<ListResponse> {
    const parsed = parseListQuery(query);
    if (!parsed.ok) throw new BadRequestException({ error: parsed.reason });
    try {
      return await listEntries(this.db, parsed.query);
    } catch (error) {
      if (error instanceof BadCursor) throw new BadRequestException({ error: error.message });
      throw error;
    }
  }

  /** 기록 하나 — 본문 전체, 붙은 요약본, 사건 기록 */
  @Get(":id")
  async get(@Param("id") id: string): Promise<EntryDetail> {
    if (!Ulid.safeParse(id).success) throw new BadRequestException({ error: "id가 ULID가 아님" });
    const outcome = await getEntry(this.db, id);
    if ("found" in outcome) return outcome.found;
    if (outcome.missing === "deleted") throw new GoneException({ error: "지워진 기록" });
    throw new NotFoundException({ error: "없는 기록" });
  }
}
