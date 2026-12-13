// 보관소 보내기
//   pnpm vault push            지금 보낸다(머리말이 없는 파일에는 id · kind · created_at을 적는다)
//   pnpm vault push --dry-run  무엇이 나갈지만 본다 — 파일도 DB도 안 건드린다
//   pnpm vault schedule on     매주 일요일 21시에 자동으로(launchd) · off로 끈다
// 로그인은 MCP와 같이 쓴다(pnpm mcp login).
import { apiBase, httpApi, macKeychain } from "@sob/client";
import { describe, pushVault, vaultDir } from "./push.js";
import { scheduleOff, scheduleOn } from "./schedule.js";
import { planVault } from "./vault.js";

const USAGE = "사용법: pnpm vault push [--dry-run] | pnpm vault schedule on | pnpm vault schedule off";

async function main(args: string[]): Promise<number> {
  switch (args.join(" ")) {
    case "push": {
      const report = await pushVault(httpApi(macKeychain()));
      console.log(`${new Date().toLocaleString("ko-KR")} · ${vaultDir()} → ${apiBase()}\n${describe(report)}`);
      return report.problems.length ? 1 : 0;
    }
    case "push --dry-run": {
      const plan = planVault(vaultDir());
      for (const f of plan.files) {
        console.log(`${f.newText ? "머리말 새로" : "그대로     "} ${f.entry.kind.padEnd(12)} ${f.entry.created_at}  ${f.path} — ${f.entry.title}`);
      }
      for (const p of plan.problems) console.log(`✗ ${p.path}: ${p.reason}`);
      console.log(`보낼 파일 ${plan.files.length}개 · 문제 ${plan.problems.length}개 (아무것도 바꾸지 않음)`);
      return plan.problems.length ? 1 : 0;
    }
    case "schedule on":
      console.log(scheduleOn());
      return 0;
    case "schedule off":
      console.log(scheduleOff());
      return 0;
    default:
      console.log(USAGE);
      return args.length ? 1 : 0;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
