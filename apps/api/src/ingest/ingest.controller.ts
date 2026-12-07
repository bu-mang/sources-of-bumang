import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Inject, Post } from "@nestjs/common";
import { Auth } from "../auth/auth.guard.js";
import type { AuthContext } from "../auth/auth.js";
import type { IngestResponse } from "@sob/contract";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { ingestEnvelope } from "./ingest.js";

@Controller()
export class IngestController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 묶음 하나를 받는다. 겉이 틀리면 400, 묶음의 기기가 로그인한 기기와 다르면 403, 아니면 항목마다 결과(200). */
  @Post("ingest")
  @HttpCode(200)
  async ingest(@Body() body: unknown, @Auth() auth: AuthContext): Promise<IngestResponse> {
    const outcome = await ingestEnvelope(this.db, body, { as: auth.device.id });
    if (outcome.status !== 200) {
      throw outcome.status === 403 ? new ForbiddenException(outcome.body) : new BadRequestException(outcome.body);
    }
    return outcome.body;
  }
}
