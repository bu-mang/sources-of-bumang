// 요약 · 분류 작업자
//   pnpm digest login          작업자(mac-digester)로 로그인 — 내 터미널에서 한 번
//   pnpm digest status         로그인 상태
//   pnpm digest logout
//   pnpm digest queue          대기열 현황과 멈춘 일감의 이유
//   pnpm digest run [개수]      지금 처리한다(기본 20개까지)
//   pnpm digest retry          멈춘 일감을 다시 대기열로
//   pnpm digest schedule on    세 시간마다 자동으로(launchd) · off로 끈다
// SOB_API_URL로 다른 API(서버)를 가리킨다.
import { WORKER_DEVICE, apiBase, authCli } from "@sob/client";
import { runDigester, workerApi } from "./index.js";
import { scheduleOff, scheduleOn } from "./schedule.js";

const USAGE = "사용법: pnpm digest login | status | logout | queue | run [개수] | retry | schedule on | schedule off";
const DEFAULT_LIMIT = 20;

async function main(args: string[]): Promise<number> {
  const [command, option] = args;
  const auth = await authCli(command, WORKER_DEVICE, "digest");
  if (auth !== null) return auth;

  switch (command) {
    case "run": {
      const limit = option === undefined ? DEFAULT_LIMIT : Number(option);
      if (!Number.isInteger(limit) || limit < 1) break;
      console.log(`${new Date().toLocaleString("ko-KR")} · ${apiBase()}`);
      const report = await runDigester({ limit, log: console.log });
      if (report.stopped) console.log(`멈춤 — ${report.stopped}`);
      else if (report.done.length === 0) console.log("기다리는 일감 없음");
      return report.stopped ? 1 : 0;
    }
    case "queue": {
      const s = await workerApi().jobs();
      console.log(`기다림 ${s.queued} · 하는 중 ${s.taken} · 끝남 ${s.done} · 멈춤 ${s.failed}`);
      for (const f of s.failures) console.log(`✗ ${f.title ?? f.url ?? f.entry_id} — ${f.error ?? "이유 없음"}`);
      return 0;
    }
    case "retry":
      console.log(`다시 대기열로: ${(await workerApi().retryFailed()).requeued}개`);
      return 0;
    case "schedule":
      if (option !== "on" && option !== "off") break;
      console.log(option === "on" ? scheduleOn() : scheduleOff());
      return 0;
  }
  console.log(USAGE);
  return command ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
