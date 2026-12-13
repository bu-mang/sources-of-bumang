// MCP 로그인 — 내 터미널에서 직접 한다(본체는 @sob/client의 login.ts).
//   pnpm mcp login     아이디 · 비밀번호를 물어 mac-claude 기기로 로그인하고, 토큰을 맥 키체인에 둔다
//   pnpm mcp status    지금 로그인 상태
//   pnpm mcp logout    세션을 끝내고 키체인에서 지운다
import { DEVICE, authCli } from "@sob/client";

async function main(): Promise<number> {
  const [command] = process.argv.slice(2);
  const code = await authCli(command, DEVICE, "mcp");
  if (code !== null) return code;
  console.log("사용법: pnpm mcp login | pnpm mcp status | pnpm mcp logout");
  return command ? 1 : 0;
}

void main().then((code) => process.exit(code));
