// MCP 로그인 — 내 터미널에서 직접 한다. 비밀번호가 Claude 대화를 거치지 않게 로그인은 MCP 도구로 만들지 않는다.
//   pnpm mcp login     아이디 · 비밀번호를 물어 mac-claude 기기로 로그인하고, 토큰을 맥 키체인에 둔다
//   pnpm mcp status    지금 로그인 상태
//   pnpm mcp logout    세션을 끝내고 키체인에서 지운다
// SOB_API_URL로 다른 API(서버)를 가리킬 수 있다. 기본은 맥 개발 API(127.0.0.1:3400).
import { createInterface } from "node:readline";
import type { LoginResponse } from "@sob/contract";
import { DEVICE, USER_AGENT, accountFor, apiBase, macKeychain } from "@sob/client";

// 파이프로 들어오면(시험) 한 줄씩 읽는다.
let piped: string[] | null = null;
async function pipedLine(): Promise<string> {
  if (!piped) {
    piped = [];
    for await (const line of createInterface({ input: process.stdin })) piped.push(line);
  }
  return piped.shift() ?? "";
}

async function ask(question: string, { hidden = false } = {}): Promise<string> {
  process.stdout.write(question);
  if (!process.stdin.isTTY) {
    const line = await pipedLine();
    process.stdout.write("\n");
    return line;
  }
  if (!hidden) {
    const rl = createInterface({ input: process.stdin });
    const line = await new Promise<string>((resolve) => rl.once("line", resolve));
    rl.close();
    return line;
  }
  // 비밀번호는 화면에 찍지 않는다.
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let buffer = "";
    const done = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done(), resolve(buffer);
        if (ch === "\u0003") return done(), reject(new Error("취소함"));
        if (ch === "\u007f" || ch === "\b") buffer = buffer.slice(0, -1);
        else buffer += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function request(base: string, path: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetch(base + path, {
      ...init,
      headers: { ...(init?.headers as Record<string, string> | undefined), "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    throw new Error(`SoB API에 닿지 않음(${base}) — 맥에서는 \`pnpm api:start\`로 켜 두세요`);
  }
}

const errorOf = (body: unknown) => (body && typeof body === "object" && "error" in body ? String(body.error) : "알 수 없는 오류");

async function main(): Promise<number> {
  const [command] = process.argv.slice(2);
  const base = apiBase();
  const account = accountFor(base);
  const keychain = macKeychain();
  try {
    switch (command) {
      case "login": {
        console.log(`SoB 로그인 — ${base}, 기기 ${DEVICE}`);
        const username = (await ask("아이디: ")).trim();
        const password = await ask("비밀번호: ", { hidden: true });
        const { status, body } = await request(base, "/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username, password, device: DEVICE }),
        });
        if (status !== 200) throw new Error(`${errorOf(body)} (${status})`);
        const login = body as LoginResponse;
        await keychain.save(account, login.token);
        console.log(`✓ 로그인함 — ${login.device}(${login.actor}). 토큰은 맥 키체인에(${account}). 30일 안 쓰면 끝남`);
        return 0;
      }
      case "status": {
        const token = await keychain.read(account);
        if (!token) {
          console.log(`로그인 안 됨 — pnpm mcp login (${base})`);
          return 1;
        }
        const { status, body } = await request(base, "/auth/me", { headers: { authorization: `Bearer ${token}` } });
        if (status !== 200) {
          console.log(`세션이 살아 있지 않음 — pnpm mcp login (${errorOf(body)})`);
          return 1;
        }
        const me = body as { device: string; actor: string; expires_at: string };
        console.log(`✓ 로그인돼 있음 — ${me.device}(${me.actor}), ${base}, 만료 ${me.expires_at}(쓰면 늦춰짐)`);
        return 0;
      }
      case "logout": {
        const token = await keychain.read(account);
        if (token) await request(base, "/auth/logout", { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => null);
        console.log((await keychain.remove(account)) ? "✓ 로그아웃 — 키체인에서도 지움" : "로그인돼 있지 않았음");
        return 0;
      }
      default:
        console.log("사용법: pnpm mcp login | pnpm mcp status | pnpm mcp logout");
        return command ? 1 : 0;
    }
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

void main().then((code) => process.exit(code));
