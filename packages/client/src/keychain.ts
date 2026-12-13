// 세션 토큰은 맥 키체인에 둔다. 파일에 적지 않는다.
// 맥 내장 명령 security를 쓴다. 토큰을 넣을 때는 명령 줄 인자 대신 표준 입력으로 넘긴다(ps에 안 보이게).
import { execFile, spawn } from "node:child_process";

export const KEYCHAIN_SERVICE = "sources-of-bumang";
/** security가 "항목 없음"일 때 내는 종료 코드 */
const NOT_FOUND = 44;

export type Keychain = {
  read(account: string): Promise<string | null>;
  save(account: string, token: string): Promise<void>;
  remove(account: string): Promise<boolean>;
};

function run(args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (input === undefined) {
      execFile("security", args, (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") return reject(error);
        resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
      });
      return;
    }
    const child = spawn("security", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(input);
  });
}

/** 공백 · 따옴표가 섞이면 security -i가 잘못 읽는다 — 토큰과 계정 이름은 이 모양만 받는다. */
const SAFE = /^[A-Za-z0-9_.:/\-]+$/;

export function macKeychain(service = KEYCHAIN_SERVICE): Keychain {
  return {
    async read(account) {
      const { code, stdout, stderr } = await run(["find-generic-password", "-s", service, "-a", account, "-w"]);
      if (code === NOT_FOUND) return null;
      if (code !== 0) throw new Error(`키체인을 읽지 못함: ${stderr.trim()}`);
      return stdout.trim() || null;
    },
    async save(account, token) {
      if (!SAFE.test(account) || !SAFE.test(token)) throw new Error("키체인에 넣을 수 없는 글자가 있음");
      const { code, stderr } = await run(["-i"], `add-generic-password -U -s ${service} -a ${account} -w ${token}\n`);
      if (code !== 0 || stderr.trim()) throw new Error(`키체인에 넣지 못함: ${stderr.trim()}`);
    },
    async remove(account) {
      const { code, stderr } = await run(["delete-generic-password", "-s", service, "-a", account]);
      if (code === NOT_FOUND) return false;
      if (code !== 0) throw new Error(`키체인에서 지우지 못함: ${stderr.trim()}`);
      return true;
    },
  };
}
