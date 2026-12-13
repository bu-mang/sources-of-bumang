import { Module } from "@nestjs/common";
import { DbModule } from "./db/db.module.js";
import { HealthController } from "./health.controller.js";
import { APP_GUARD } from "@nestjs/core";
import { AuthController } from "./auth/auth.controller.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { IngestController } from "./ingest/ingest.controller.js";
import { JobsController } from "./jobs/jobs.controller.js";
import { EntriesController } from "./read/entries.controller.js";

@Module({
  imports: [DbModule],
  controllers: [AuthController, IngestController, EntriesController, JobsController, HealthController],
  // 모든 길에 문지기 — @Public()만 예외
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
