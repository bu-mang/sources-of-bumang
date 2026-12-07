import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";

async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  // 상담 기록 md처럼 긴 본문도 받게
  app.useBodyParser("json", { limit: "20mb" });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3400);
  // 배포(5단계) 전까지는 맥 안에서만 연다. 배포 때는 Cloudflare Tunnel 뒤에서 TRUST_CLOUDFLARE=1로.
  await app.listen(port, "127.0.0.1");
  console.log(`SoB API — http://127.0.0.1:${port}`);
}

void main();
