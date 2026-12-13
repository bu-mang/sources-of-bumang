import { WORKER_DEVICE, httpApi, macKeychain } from "@sob/client";
import { claude } from "./claude.js";
import { fetchSource } from "./source.js";
import { readGoals, work, type WorkReport } from "./work.js";

export { describeOne, work, type Deps, type Done, type WorkReport, type WorkerApi } from "./work.js";
export const workerApi = () => httpApi(macKeychain(), undefined, WORKER_DEVICE);

/** 실제 맥 · 실제 API · 실제 Claude로 대기열을 처리한다. CLI와 MCP(sob_digest)가 같이 쓴다. */
export function runDigester(options: { limit: number; entryId?: string; log?: (line: string) => void }): Promise<WorkReport> {
  return work({ api: workerApi(), ask: claude(), fetchSource, goals: readGoals, log: options.log }, options);
}
