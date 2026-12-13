// Claude 부르기 — 도구 · 설정 · MCP · 스킬을 전부 끄고 글만 읽힌다.
// 원래 정한 --bare는 개인 구독 로그인을 못 써서(API 키만) 같은 일을 하는 옵션을 하나씩 준다(12-14).
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { formatIssues } from "@sob/contract";
import { ClaudeUnavailable, TryLater } from "./errors.js";
import { run as realRun, type Run } from "./run.js";

export const MODEL = process.env.SOB_DIGEST_MODEL ?? "sonnet";
/** 늘 개인 설정 — 물려받은 CLAUDE_CONFIG_DIR(회사 것일 수 있다)은 쓰지 않는다. */
const CONFIG_DIR = process.env.SOB_CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude-personal");
const BIN = process.env.SOB_CLAUDE_BIN ?? join(homedir(), ".local/bin/claude");
const TIMEOUT_MS = 5 * 60_000;

export const LOCKED = ["--tools", "", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"];

export type Ask = <T extends z.ZodType>(request: { system: string; prompt: string; schema: T }) => Promise<{ value: z.output<T>; model: string }>;

const UNAVAILABLE = /not logged in|\/login|usage limit|limit reached|hit your|credit balance|authenticat|overloaded|API Error: (401|403|429|5\d\d)|connection error/i;

type Output = { is_error?: boolean; result?: string; structured_output?: unknown; modelUsage?: Record<string, { canonicalModel?: string }> };

export function claude(run: Run = realRun): Ask {
  return async ({ system, prompt, schema }) => {
    // 빈 폴더에서 돈다 — 근처의 CLAUDE.md가 딸려 들어가지 않게.
    const cwd = await mkdtemp(join(tmpdir(), "sob-digester-claude-"));
    try {
      const { $schema: _, ...json } = z.toJSONSchema(schema) as Record<string, unknown>;
      // 글과 목표는 표준 입력으로만 — 명령 줄 인자는 다른 프로그램이 볼 수 있다(ps).
      const res = await run(
        BIN,
        ["-p", ...LOCKED, "--model", MODEL, "--output-format", "json", "--json-schema", JSON.stringify(json), "--system-prompt", system],
        { input: prompt, timeoutMs: TIMEOUT_MS, cwd, env: { CLAUDE_CONFIG_DIR: CONFIG_DIR } },
      ).catch((error: Error) => {
        throw new ClaudeUnavailable(`Claude를 켜지 못함 — ${error.message}`);
      });
      if (res.timedOut) throw new TryLater("Claude가 5분 안에 끝내지 못함");

      let out: Output = {};
      try {
        out = JSON.parse(res.stdout) as Output;
      } catch {
        // 아래에서 실패로 본다
      }
      if (res.code !== 0 || out.is_error || out.structured_output === undefined || out.structured_output === null) {
        const reason = (out.result || res.stderr || `종료 코드 ${res.code}`).trim().slice(0, 300);
        if (UNAVAILABLE.test(reason)) throw new ClaudeUnavailable(`Claude를 쓸 수 없음 — ${reason}`);
        throw new TryLater(`Claude가 답을 못 만듦 — ${reason}`);
      }
      const parsed = schema.safeParse(out.structured_output);
      if (!parsed.success) throw new TryLater(`Claude 답의 모양이 틀림 — ${formatIssues(parsed.error).slice(0, 300)}`);
      const [name, usage] = Object.entries(out.modelUsage ?? {})[0] ?? [];
      return { value: parsed.data, model: usage?.canonicalModel ?? name ?? MODEL };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
}
