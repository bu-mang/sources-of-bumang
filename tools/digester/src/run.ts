// 바깥 프로그램(yt-dlp · claude) 부르기 — 셸을 거치지 않고, 환경 변수는 꼭 필요한 것만 넘긴다(토큰이 딸려 가지 않게).
import { spawn } from "node:child_process";
import { homedir, tmpdir, userInfo } from "node:os";

export type RunResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean };
export type RunOptions = { input?: string; timeoutMs: number; cwd?: string; env?: Record<string, string> };
export type Run = (command: string, args: string[], options: RunOptions) => Promise<RunResult>;

const MAX_OUTPUT = 100 * 1024 * 1024;

export const run: Run = (command, args, { input, timeoutMs, cwd, env }) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOME: homedir(),
        USER: userInfo().username,
        TMPDIR: tmpdir(),
        LANG: "ko_KR.UTF-8",
        PATH: `/opt/homebrew/bin:${homedir()}/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
        ...env,
      },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      size += d.length;
      if (size > MAX_OUTPUT) child.kill("SIGKILL");
      else out.push(d);
    });
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), timedOut });
    });
    // 상대가 먼저 끝나 파이프가 닫혀도(EPIPE) 여기서 죽지 않는다 — 결과는 종료 코드로 본다.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
