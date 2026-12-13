// 보관소를 통째로 보낸다. 서버가 id와 지문으로 가려 주니 "무엇을 보냈는지"를 맥에 따로 적어 두지 않는다.
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Api } from "@sob/client";
import type { IngestResult, ItemInput } from "@sob/contract";
import { planVault, type Planned, type Problem } from "./vault.js";

/** 한 묶음의 크기 — 서버 본문 한도(20MB)보다 넉넉히 작게 */
const MAX_BATCH_BYTES = 5_000_000;
const MAX_BATCH_ITEMS = 100;

export type Report = {
  created: string[];
  revised: string[];
  exists: string[];
  problems: Problem[];
  /** 머리말을 새로 적은 파일 */
  headed: string[];
};

/** 기본은 이 레포 옆의 sob-vault. SOB_VAULT_DIR로 바꾼다. */
export function vaultDir(): string {
  return process.env.SOB_VAULT_DIR ?? resolve(__dirname, "../../../../sob-vault");
}

export function batches(files: Planned[], maxBytes = MAX_BATCH_BYTES, maxItems = MAX_BATCH_ITEMS): Planned[][] {
  const out: Planned[][] = [];
  let size = 0;
  for (const file of files) {
    const bytes = Buffer.byteLength(JSON.stringify(file.entry));
    const last = out.at(-1);
    if (last && last.length < maxItems && size + bytes <= maxBytes) {
      last.push(file);
      size += bytes;
    } else {
      out.push([file]);
      size = bytes;
    }
  }
  return out;
}

/** 머리말을 적는다. 읽은 뒤에 파일이 바뀌었으면 손대지 않는다. */
function writeHeader(root: string, file: Planned): void {
  const full = join(root, file.path);
  if (readFileSync(full, "utf8") !== file.oldText) throw new Error("보내는 사이에 파일이 바뀜 — 다시 보내 주세요");
  const temp = `${full}.sob-tmp`;
  writeFileSync(temp, file.newText!, { mode: statSync(full).mode });
  renameSync(temp, full);
}

export async function pushVault(api: Api, root = vaultDir()): Promise<Report> {
  const plan = planVault(root);
  const report: Report = { created: [], revised: [], exists: [], problems: [...plan.problems], headed: [] };
  if (plan.files.length === 0) return report;

  // 로그인이나 API가 안 되면 파일에 손대기 전에 여기서 멈춘다.
  await api.list({ limit: "1" });

  // id를 파일에 먼저 적고 보낸다 — 보낸 뒤 적다가 끊기면 다음에 새 id로 또 쌓인다.
  const ready: Planned[] = [];
  for (const file of plan.files) {
    try {
      if (file.newText !== undefined) {
        writeHeader(root, file);
        report.headed.push(file.path);
      }
      ready.push(file);
    } catch (error) {
      report.problems.push({ path: file.path, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const batch of batches(ready)) {
    const { results } = await api.ingest(batch.map((f) => f.entry as ItemInput));
    batch.forEach((file, index) => record(report, file.path, results.find((r) => r.index === index)));
  }
  return report;
}

function record(report: Report, path: string, result: IngestResult | undefined): void {
  if (!result) report.problems.push({ path, reason: "SoB API가 결과를 주지 않음" });
  else if (result.result === "rejected") report.problems.push({ path, reason: `거절됨 — ${result.reason ?? "이유 없음"}` });
  else report[result.result].push(path);
}

/** 사람이 읽는 결과. 그대로인 파일은 수만 센다. */
export function describe(report: Report): string {
  const lines = [
    `새로 ${report.created.length} · 새 판 ${report.revised.length} · 그대로 ${report.exists.length} · 문제 ${report.problems.length}`,
    ...report.created.map((p) => `+ ${p}`),
    ...report.revised.map((p) => `~ ${p}`),
    ...report.problems.map((p) => `✗ ${p.path}: ${p.reason}`),
  ];
  if (report.headed.length) lines.push(`머리말을 새로 적은 파일 ${report.headed.length}개 — sob-vault에서 커밋해 주세요`);
  return lines.join("\n");
}
