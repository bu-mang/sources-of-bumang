// SoB API를 부르는 얇은 층. 토큰은 부를 때마다 키체인에서 꺼낸다 — 로그인하고 MCP를 다시 켤 필요가 없게.
import type { ClaimResponse, EntryDetail, FinishRequest, FinishResponse, IngestResponse, ItemInput, JobsStatus, ListResponse } from "@sob/contract";
import { SCHEMA_VERSION } from "@sob/contract";
import type { Keychain } from "./keychain.js";
import { isoNow } from "./time.js";

/** MCP가 로그인하는 기기 — "나" 기기다(Claude Code 세션에서 시킨 일은 내가 한 일, 12-07 결정). */
export const DEVICE = "mac-claude";
/** 맥 요약 · 분류 작업자가 로그인하는 기기 — AI 기기라 붙인 값이 AI 것으로 남는다. */
export const WORKER_DEVICE = "mac-digester";
export const DEFAULT_API_URL = "http://127.0.0.1:3400";
/** 이름을 밝힌다 — Node 기본값("node")은 서버 앞의 Cloudflare가 봇으로 보고 403으로 막는다. */
export const USER_AGENT = "sob-client/1.0";

const loginHint = (device: string) =>
  `터미널에서 \`pnpm ${device === WORKER_DEVICE ? "digest" : "mcp"} login\`으로 로그인해 주세요(sources-of-bumang 폴더)`;

/** 도구가 사람에게 그대로 보여 줄 수 있는 실패 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

export type Api = {
  ingest(items: ItemInput[]): Promise<IngestResponse>;
  list(query: Record<string, string>): Promise<ListResponse>;
  get(id: string): Promise<EntryDetail>;
};

/** 대기열 — 집기 · 끝내기는 작업자 기기로 로그인했을 때만 된다 */
export type JobsApi = {
  claim(entryId?: string): Promise<ClaimResponse>;
  finish(jobId: number, result: FinishRequest): Promise<FinishResponse>;
  jobs(): Promise<JobsStatus>;
  retryFailed(): Promise<{ requeued: number }>;
};

export function apiBase(): string {
  return (process.env.SOB_API_URL ?? DEFAULT_API_URL).replace(/\/+$/, "");
}

/** 키체인의 계정 이름 — API 주소마다, 기기마다 토큰을 따로 둔다(맥 개발 API와 서버 API · 나와 작업자) */
export const accountFor = (base: string, device = DEVICE) => new URL(base).origin + (device === DEVICE ? "" : `/${device}`);

export function httpApi(keychain: Keychain, base = apiBase(), device = DEVICE): Api & JobsApi {
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const token = await keychain.read(accountFor(base, device));
    if (!token) throw new ApiError(`로그인이 안 돼 있음 — ${loginHint(device)}`, null);
    let res: Response;
    try {
      res = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${token}`, "user-agent": USER_AGENT, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ApiError(`SoB API에 닿지 않음(${base}) — 맥에서는 \`pnpm api:start\`로 켜 두세요`, null);
    }
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (res.status === 401) throw new ApiError(`세션이 끝났음(30일 안 썼거나 끝냄) — ${loginHint(device)}`, 401);
    if (!res.ok) throw new ApiError(data?.error ?? `SoB API가 ${res.status}로 답함`, res.status);
    return data as T;
  }

  return {
    ingest: (items) => call("POST", "/ingest", { schema: SCHEMA_VERSION, device, sent_at: isoNow(), items }),
    list: (query) => call("GET", `/entries?${new URLSearchParams(query)}`),
    get: (id) => call("GET", `/entries/${encodeURIComponent(id)}`),
    claim: (entryId) => call("POST", "/jobs/claim", entryId ? { entry_id: entryId } : {}),
    finish: (jobId, result) => call("POST", `/jobs/${jobId}/finish`, result),
    jobs: () => call("GET", "/jobs"),
    retryFailed: () => call("POST", "/jobs/retry", {}),
  };
}
