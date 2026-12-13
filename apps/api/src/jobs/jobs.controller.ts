import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, Post } from "@nestjs/common";
import { ClaimRequest, FinishRequest, parseWith, type ClaimResponse, type FinishResponse, type JobsStatus } from "@sob/contract";
import { Auth, requireWorker } from "../auth/auth.guard.js";
import type { AuthContext } from "../auth/auth.js";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { claimJob, finishJob, jobsStatus, retryFailed } from "./jobs.js";

@Controller("jobs")
export class JobsController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 대기열 현황과 멈춘 일감의 이유 */
  @Get()
  status(): Promise<JobsStatus> {
    return jobsStatus(this.db);
  }

  /** 일감 하나 집기 — 없으면 job: null */
  @Post("claim")
  @HttpCode(200)
  async claim(@Body() body: unknown, @Auth() auth: AuthContext): Promise<ClaimResponse> {
    requireWorker(auth);
    const parsed = parseWith(ClaimRequest, body ?? {});
    if (!parsed.ok) throw new BadRequestException({ error: parsed.reason });
    return claimJob(this.db, auth.device.id, { entryId: parsed.value.entry_id });
  }

  /** 멈춘 일감 전부 다시 대기열로 */
  @Post("retry")
  @HttpCode(200)
  async retry(): Promise<{ requeued: number }> {
    return { requeued: await retryFailed(this.db) };
  }

  /** 집은 일감 끝내기. 그 사이 잠금을 잃었으면 409 */
  @Post(":id/finish")
  @HttpCode(200)
  async finish(@Param("id", ParseIntPipe) id: number, @Body() body: unknown, @Auth() auth: AuthContext): Promise<FinishResponse> {
    requireWorker(auth);
    const parsed = parseWith(FinishRequest, body);
    if (!parsed.ok) throw new BadRequestException({ error: parsed.reason });
    const outcome = await finishJob(this.db, auth.device.id, id, parsed.value);
    if ("lost" in outcome) throw new ConflictException({ error: "이 일감을 더는 잡고 있지 않음(시간이 지났거나 기록이 지워짐)" });
    return outcome;
  }
}
