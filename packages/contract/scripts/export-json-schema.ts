// 적재 규약을 JSON Schema로 내보낸다 — TypeScript가 아닌 창구(단축어 · 다른 언어)용.
// 실행: pnpm --filter @sob/contract schema:export
// 결과: schema/ingest-v1.json (보내는 묶음) · schema/ingest-response-v1.json (서버의 답)
// 주의: "같은 값이 두 번" 같은 zod refine 검사는 JSON Schema에 담기지 않는다. 최종 판정은 서버가 한다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Envelope, IngestResponse, SCHEMA_VERSION } from "../src/index.js";

const outDir = join(__dirname, "..", "schema");
mkdirSync(outDir, { recursive: true });

const targets = [
  { file: `ingest-v${SCHEMA_VERSION}.json`, schema: Envelope, title: "SoB 적재 묶음", io: "input" as const },
  { file: `ingest-response-v${SCHEMA_VERSION}.json`, schema: IngestResponse, title: "SoB 적재 답", io: "output" as const },
];

for (const { file, schema, title, io } of targets) {
  const json = { title, ...z.toJSONSchema(schema, { io, target: "draft-2020-12" }) };
  writeFileSync(join(outDir, file), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`→ schema/${file}`);
}
