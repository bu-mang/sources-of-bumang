// SoB MCP 서버 — Claude Code가 stdio로 띄운다. 개인 설정(~/.claude-personal)에만 등록한다.
// 표준 출력은 MCP 통신 전용이다. 기록은 표준 오류로만 남긴다.
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { apiBase, httpApi, macKeychain } from "@sob/client";
import { runDigester, workerApi } from "@sob/digester";
import { pushVault } from "@sob/vault-sync";
import { INSTRUCTIONS, registerTools } from "./tools.js";

async function main(): Promise<void> {
  const server = new McpServer({ name: "sob", version: "0.0.1" }, { instructions: INSTRUCTIONS });
  const api = httpApi(macKeychain());
  registerTools(server, api, () => pushVault(api), { run: runDigester, status: () => workerApi().jobs() });
  await server.connect(new StdioServerTransport());
  console.error(`SoB MCP 켜짐 — API ${apiBase()}`);
}

main().catch((error) => {
  console.error("SoB MCP를 켜지 못함:", error);
  process.exit(1);
});
