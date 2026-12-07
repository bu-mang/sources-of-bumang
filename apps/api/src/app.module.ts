import { Module } from "@nestjs/common";
import { DbModule } from "./db/db.module.js";
import { HealthController } from "./health.controller.js";
import { IngestController } from "./ingest/ingest.controller.js";

@Module({
  imports: [DbModule],
  controllers: [IngestController, HealthController],
})
export class AppModule {}
