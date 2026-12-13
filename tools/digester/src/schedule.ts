// 세 시간마다 — 맥의 launchd에 맡긴다. 자는 동안은 안 돌고, 깨어나면 밀린 것을 한 번만 돈다.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { apiBase } from "@sob/client";
import { vaultDir } from "./work.js";

const LABEL = "xyz.bumang.sob.digester";
const EVERY_SECONDS = 3 * 60 * 60;
const plistPath = () => join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`);
const logPath = () => join(homedir(), "Library/Logs", "sob-digester.log");
const domain = () => `gui/${process.getuid!()}`;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function plist({ node, cli, api, vault, log }: Record<"node" | "cli" | "api" | "vault" | "log", string>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(cli)}</string><string>run</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>SOB_API_URL</key><string>${xml(api)}</string><key>SOB_VAULT_DIR</key><string>${xml(vault)}</string></dict>
  <key>StartInterval</key><integer>${EVERY_SECONDS}</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

function unload(): void {
  try {
    execFileSync("launchctl", ["bootout", `${domain()}/${LABEL}`], { stdio: "ignore" });
  } catch {
    // 켜져 있지 않았음
  }
}

export function scheduleOn(): string {
  const path = plistPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, plist({ node: process.execPath, cli: join(__dirname, "cli.js"), api: apiBase(), vault: vaultDir(), log: logPath() }));
  unload();
  execFileSync("launchctl", ["bootstrap", domain(), path]);
  return `✓ 세 시간마다 ${apiBase()}의 대기열을 처리함 — 기록은 ${logPath()}`;
}

export function scheduleOff(): string {
  unload();
  rmSync(plistPath(), { force: true });
  return "✓ 자동 요약을 끔";
}
