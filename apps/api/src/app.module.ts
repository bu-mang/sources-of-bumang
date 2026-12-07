import { Module } from "@nestjs/common";
import { DbModule } from "./db/db.module.js";
import { HealthController } from "./health.controller.js";
import { IngestController } from "./ingest/ingest.controller.js";
import { EntriesController } from "./read/entries.controller.js";

@Module({
  imports: [DbModule],
  controllers: [IngestController, EntriesController, HealthController],
})
export class AppModule {}
