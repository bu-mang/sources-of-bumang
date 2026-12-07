import { BadRequestException, Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";
import type { IngestResponse } from "@sob/contract";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { ingestEnvelope } from "./ingest.js";

@Controller()
export class IngestController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 묶음 하나를 받는다. 겉이 틀리면 400, 아니면 항목마다 결과(200). */
  @Post("ingest")
  @HttpCode(200)
  async ingest(@Body() body: unknown): Promise<IngestResponse> {
    const outcome = await ingestEnvelope(this.db, body);
    if (outcome.status === 400) throw new BadRequestException(outcome.body);
    return outcome.body;
  }
}
