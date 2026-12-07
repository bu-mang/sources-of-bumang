import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { checkPlace, effectiveMode, resolveClient, type PolicyRow } from "../src/auth/place.js";
import { hashToken, newToken } from "../src/auth/token.js";

const NOW = new Date("2026-12-08T09:00:00+09:00");
const kr: PolicyRow = { mode: "kr", allowIps: [], openUntil: null };

describe("어디서 온 요청인가", () => {
  it("Cloudflare를 믿을 때 — 머리말로 IP · 나라를 읽고, 없으면 거절(null)", () => {
    expect(resolveClient({ "cf-connecting-ip": "203.0.113.10", "cf-ipcountry": "kr" }, "127.0.0.1", true)).toEqual({
      ip: "203.0.113.10",
      country: "KR",
      local: false,
    });
    // 터널 뒤라 소켓 주소는 127.0.0.1이지만 "맥 안"으로 치지 않는다
    expect(resolveClient({}, "127.0.0.1", true)).toBeNull();
    expect(resolveClient({ "cf-connecting-ip": "not-an-ip" }, "127.0.0.1", true)).toBeNull();
  });

  it("개발 중 — 소켓 주소만 본다. 맥 안(루프백)만 local", () => {
    expect(resolveClient({ "cf-ipcountry": "KR" }, "::ffff:127.0.0.1", false)).toEqual({ ip: "127.0.0.1", country: null, local: true });
    expect(resolveClient({}, "::1", false)?.local).toBe(true);
    expect(resolveClient({}, "192.168.0.5", false)).toEqual({ ip: "192.168.0.5", country: null, local: false });
  });
});

describe("그곳에서 로그인해도 되는가", () => {
  const at = (ip: string, country: string | null) => ({ ip, country, local: false });

  it("kr — 한국만, 맥 안은 언제나", () => {
    expect(checkPlace(kr, at("203.0.113.10", "KR"), NOW).ok).toBe(true);
    expect(checkPlace(kr, at("198.51.100.7", "US"), NOW).ok).toBe(false);
    expect(checkPlace(kr, at("198.51.100.7", null), NOW).ok).toBe(false);
    expect(checkPlace(kr, { ip: "127.0.0.1", country: null, local: true }, NOW).ok).toBe(true);
  });

  it("allowlist — IP 하나 · IPv4 대역 · IPv6 대역", () => {
    const list: PolicyRow = { mode: "allowlist", allowIps: ["198.51.100.7", "203.0.113.0/24", "2001:db8::/32"], openUntil: null };
    expect(checkPlace(list, at("198.51.100.7", "US"), NOW).ok).toBe(true);
    expect(checkPlace(list, at("203.0.113.200", "KR"), NOW).ok).toBe(true);
    expect(checkPlace(list, at("2001:db8:1::5", "JP"), NOW).ok).toBe(true);
    expect(checkPlace(list, at("203.0.114.1", "KR"), NOW).ok).toBe(false); // 한국이어도 목록 밖이면 안 됨
  });

  it("open — 정한 시각까지만, 지나면 kr", () => {
    const open: PolicyRow = { mode: "open", allowIps: [], openUntil: new Date(NOW.getTime() + 60_000) };
    expect(checkPlace(open, at("198.51.100.7", "US"), NOW).ok).toBe(true);
    const later = new Date(NOW.getTime() + 120_000);
    expect(effectiveMode(open, later)).toBe("kr");
    expect(checkPlace(open, at("198.51.100.7", "US"), later).ok).toBe(false);
  });
});

describe("비밀번호 · 토큰", () => {
  it("argon2id — 맞는 것만 통과, 저장 형식은 PHC", async () => {
    const stored = await hashPassword("correct horse battery staple");
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
    expect(await verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(await verifyPassword("correct horse battery stapl", stored)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
    expect(await hashPassword("same")).not.toBe(await hashPassword("same")); // 소금이 다르다
  });

  it("세션 토큰 — sob_ + 무작위, DB엔 해시만", () => {
    const token = newToken();
    expect(token).toMatch(/^sob_[A-Za-z0-9_-]{43}$/);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(newToken()).not.toBe(token);
  });
});
