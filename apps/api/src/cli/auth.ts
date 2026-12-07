// 서버 명령 — 계정 · 지역 스위치 · 세션. 서버(또는 개발 중엔 이 맥)에서만 돈다.
//   pnpm auth set-password [--logout-all]     계정 만들기 · 비밀번호 바꾸기 (물어봄, 화면에 안 보임)
//   pnpm auth policy                          지금 지역 스위치
//   pnpm auth policy kr | open [시간] | allowlist <IP·대역> …
//   pnpm auth sessions                        살아 있는 세션
//   pnpm auth revoke <세션 id | 기기 이름>     세션 끝내기
//   pnpm auth bans                            로그인이 막힌 IP
//   pnpm auth unban <IP>                      밴 풀기
//   pnpm auth unlock                          계정 전체 잠금(1시간에 20번) 풀기
//   pnpm auth log [줄 수]                     감사 로그(최근 것부터)
// 여기서 바꾼 일은 감사 로그에 by=server로 남는다.
import { createInterface } from "node:readline";
import { LOGIN_OPEN_DEFAULT_HOURS, LoginPolicyUpdate, parseWith } from "@sob/contract";
import { eq } from "drizzle-orm";
import { getPolicy, listBans, listSessions, MIN_PASSWORD_LENGTH, readLog, revokeSessions, setOwner, setPolicy, unban, unlock } from "../auth/auth.js";

const BY = "server";
import { createDb, requireEnv } from "../db/client.js";
import { owner } from "../db/schema.js";

// 파이프로 들어오면(스크립트 · 시험) 한 줄씩 읽는다.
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

const USAGE = `사용법:
  pnpm auth set-password [--logout-all]
  pnpm auth policy [kr | open [시간] | allowlist <IP·대역> …]
  pnpm auth sessions
  pnpm auth revoke <세션 id | 기기 이름>
  pnpm auth bans
  pnpm auth unban <IP>
  pnpm auth unlock
  pnpm auth log [줄 수]`;

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  const { db, pool } = createDb(requireEnv("DATABASE_URL"));
  try {
    switch (command) {
      case "set-password": {
        const [current] = await db.select({ username: owner.username }).from(owner).where(eq(owner.id, 1));
        const typed = (await ask(`아이디${current ? ` (지금: ${current.username}, 그대로면 엔터)` : ""}: `)).trim();
        const username = typed || current?.username;
        if (!username) throw new Error("아이디가 비어 있음");
        const password = await ask(`비밀번호 (${MIN_PASSWORD_LENGTH}자 이상): `, { hidden: true });
        const again = await ask("한 번 더: ", { hidden: true });
        if (password !== again) throw new Error("두 비밀번호가 다름");
        await setOwner(db, username, password, BY);
        console.log(`✓ 계정 ${current ? "바꿈" : "만듦"}: ${username}`);
        if (args.includes("--logout-all")) console.log(`✓ 세션 ${await revokeSessions(db, { all: true }, BY)}개 끝냄 — 기기마다 다시 로그인`);
        return 0;
      }
      case "policy": {
        if (args.length > 0) {
          const [mode, ...rest] = args;
          const update =
            mode === "open"
              ? { mode, hours: rest[0] ? Number(rest[0]) : LOGIN_OPEN_DEFAULT_HOURS }
              : mode === "allowlist"
                ? { mode, allow_ips: rest }
                : { mode };
          const parsed = parseWith(LoginPolicyUpdate, update);
          if (!parsed.ok) throw new Error(parsed.reason);
          await setPolicy(db, parsed.value, BY);
        }
        const policy = await getPolicy(db);
        const detail =
          policy.mode === "open"
            ? `어디서나 — ${policy.open_until}까지, 그 뒤 kr`
            : policy.mode === "allowlist"
              ? `정해 둔 곳만 — ${policy.allow_ips.join(", ")}`
              : "한국 IP만";
        console.log(`로그인 허용: ${policy.mode} (${detail})`);
        return 0;
      }
      case "sessions": {
        const rows = await listSessions(db, null);
        if (rows.length === 0) console.log("살아 있는 세션 없음");
        for (const s of rows) console.log(`${s.id}  ${s.device.padEnd(14)} ${s.actor.padEnd(4)}  마지막 ${s.last_seen_at}  만료 ${s.expires_at}`);
        return 0;
      }
      case "revoke": {
        const target = args[0];
        if (!target) throw new Error("세션 id나 기기 이름을 주세요");
        const n = /^[0-9A-HJKMNP-TV-Z]{26}$/.test(target)
          ? await revokeSessions(db, { id: target }, BY)
          : await revokeSessions(db, { device: target }, BY);
        console.log(n > 0 ? `✓ 세션 ${n}개 끝냄` : "끝낼 세션 없음");
        return 0;
      }
      case "bans": {
        const bans = await listBans(db);
        if (bans.length === 0) console.log("막힌 IP 없음");
        for (const b of bans) console.log(`${b.ip.padEnd(40)} ${b.country ?? "??"}  ${b.failures}번 틀림  ${b.banned_at}`);
        return 0;
      }
      case "unban": {
        const ip = args[0];
        if (!ip) throw new Error("풀어 줄 IP를 주세요");
        console.log((await unban(db, ip, BY)) ? `✓ ${ip} 풂 — 틀린 횟수도 처음부터 다시 셈` : `${ip}는 막혀 있지 않음`);
        return 0;
      }
      case "unlock":
        await unlock(db, BY);
        console.log("✓ 계정 전체 잠금 풂 — 틀린 시도는 여기서부터 다시 셈(기록은 감사 로그에 남음)");
        return 0;
      case "log": {
        const rows = await readLog(db, { limit: args[0] ? Number(args[0]) : 30 });
        for (const r of rows.reverse()) {
          const where = [r.ip, r.country].filter(Boolean).join(" ");
          const detail = Object.keys(r.detail).length ? JSON.stringify(r.detail) : "";
          console.log(`${r.at}  ${r.event.padEnd(15)} ${(r.device ?? "-").padEnd(13)} ${where.padEnd(22)} ${r.by ? `by ${r.by} ` : ""}${detail}`);
        }
        return 0;
      }
      default:
        console.log(USAGE);
        return command ? 1 : 0;
    }
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  } finally {
    await pool.end();
  }
}

void main().then((code) => process.exit(code));
