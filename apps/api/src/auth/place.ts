// 어디서 온 요청인가 · 그곳에서 로그인해도 되는가 — 순수 함수라 DB 없이 시험한다.
import { BlockList, isIPv4, isIPv6 } from "node:net";
import type { LoginPolicyView } from "@sob/contract";

export type Client = {
  ip: string;
  /** 두 글자 나라 코드(Cloudflare가 붙인 것). 모르면 null */
  country: string | null;
  /** 이 맥 안에서 온 요청(개발) */
  local: boolean;
};

type Headers = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() || null;
/** ::ffff:1.2.3.4 → 1.2.3.4 */
const plain = (ip: string) => (ip.startsWith("::ffff:") && isIPv4(ip.slice(7)) ? ip.slice(7) : ip);
const isLoopback = (ip: string) => ip === "::1" || (isIPv4(ip) && ip.startsWith("127."));

/**
 * trustCloudflare면 Cloudflare가 붙인 머리말만 믿는다. 없으면 null — Cloudflare를 거치지 않은 요청이라 거절한다.
 * (배포한 서버는 Cloudflare Tunnel로만 받으므로 소켓 주소는 늘 127.0.0.1이다. 그래서 이때는 "맥 안"으로 치지 않는다.)
 */
export function resolveClient(headers: Headers, socketAddress: string | undefined, trustCloudflare: boolean): Client | null {
  if (trustCloudflare) {
    const ip = one(headers["cf-connecting-ip"]);
    if (!ip || (!isIPv4(plain(ip)) && !isIPv6(ip))) return null;
    const country = one(headers["cf-ipcountry"])?.toUpperCase() ?? null;
    return { ip: plain(ip), country, local: false };
  }
  if (!socketAddress) return null;
  const ip = plain(socketAddress);
  return { ip, country: null, local: isLoopback(ip) };
}

export type PolicyRow = { mode: LoginPolicyView["mode"]; allowIps: string[]; openUntil: Date | null };

/** open은 open_until이 지나면 kr로 본다. */
export function effectiveMode(policy: PolicyRow, now: Date): LoginPolicyView["mode"] {
  if (policy.mode === "open" && !(policy.openUntil && policy.openUntil > now)) return "kr";
  return policy.mode;
}

function inList(ip: string, list: readonly string[]): boolean {
  const blocks = new BlockList();
  for (const entry of list) {
    const [net, prefix] = entry.split("/");
    const type = isIPv4(net!) ? "ipv4" : "ipv6";
    if (prefix === undefined) blocks.addAddress(net!, type);
    else blocks.addSubnet(net!, Number(prefix), type);
  }
  return blocks.check(ip, isIPv4(ip) ? "ipv4" : "ipv6");
}

export function checkPlace(policy: PolicyRow, client: Client, now: Date): { ok: true } | { ok: false; reason: string } {
  if (client.local) return { ok: true };
  switch (effectiveMode(policy, now)) {
    case "open":
      return { ok: true };
    case "kr":
      return client.country === "KR" ? { ok: true } : { ok: false, reason: "로그인을 허용한 지역이 아님" };
    case "allowlist":
      return inList(client.ip, policy.allowIps) ? { ok: true } : { ok: false, reason: "로그인을 허용한 곳이 아님" };
  }
}
