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
  // 기본은 이 기기 안에서만. 서버의 컨테이너에서는 HOST=0.0.0.0 — 포트는 밖으로 열지 않고 nginx만 들어온다.
  const host = process.env.HOST ?? "127.0.0.1";
  await app.listen(port, host);
  console.log(`SoB API — http://${host}:${port}`);
}

void main();
