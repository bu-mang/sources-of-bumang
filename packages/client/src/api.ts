// SoB API를 부르는 얇은 층. 토큰은 부를 때마다 키체인에서 꺼낸다 — 로그인하고 MCP를 다시 켤 필요가 없게.
import type { EntryDetail, IngestResponse, ItemInput, ListResponse } from "@sob/contract";
import { SCHEMA_VERSION } from "@sob/contract";
import type { Keychain } from "./keychain.js";
import { isoNow } from "./time.js";

/** MCP가 로그인하는 기기 — "나" 기기다(Claude Code 세션에서 시킨 일은 내가 한 일, 12-07 결정). */
export const DEVICE = "mac-claude";
export const DEFAULT_API_URL = "http://127.0.0.1:3400";
/** 이름을 밝힌다 — Node 기본값("node")은 서버 앞의 Cloudflare가 봇으로 보고 403으로 막는다. */
export const USER_AGENT = "sob-client/1.0";

export const LOGIN_HINT = "터미널에서 `pnpm mcp login`으로 로그인해 주세요(sources-of-bumang 폴더)";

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

export function apiBase(): string {
  return (process.env.SOB_API_URL ?? DEFAULT_API_URL).replace(/\/+$/, "");
}

/** 키체인의 계정 이름 — API 주소마다 토큰을 따로 둔다(맥 개발 API와 서버 API) */
export const accountFor = (base: string) => new URL(base).origin;

export function httpApi(keychain: Keychain, base = apiBase()): Api {
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const token = await keychain.read(accountFor(base));
    if (!token) throw new ApiError(`로그인이 안 돼 있음 — ${LOGIN_HINT}`, null);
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
    if (res.status === 401) throw new ApiError(`세션이 끝났음(30일 안 썼거나 끝냄) — ${LOGIN_HINT}`, 401);
    if (!res.ok) throw new ApiError(data?.error ?? `SoB API가 ${res.status}로 답함`, res.status);
    return data as T;
  }

  return {
    ingest: (items) => call("POST", "/ingest", { schema: SCHEMA_VERSION, device: DEVICE, sent_at: isoNow(), items }),
    list: (query) => call("GET", `/entries?${new URLSearchParams(query)}`),
    get: (id) => call("GET", `/entries/${encodeURIComponent(id)}`),
  };
}
