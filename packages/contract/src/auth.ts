// 인증 규약 — 내 아이디 · 비밀번호로 로그인해 기기마다 세션을 받는다(12-07 2-c 결정).
// 휴대폰 앱 · MCP · 맥 도구가 같이 쓴다.
import { z } from "zod";
import { formatIssues } from "./envelope.js";
import { DeviceId, Timestamp } from "./primitives.js";
import { ACTORS } from "./read.js";

/** 세션은 이만큼 안 쓰면 끝난다. 쓰면 그때부터 다시 센다. */
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** open 모드는 이 시간 뒤 kr로 저절로 돌아간다(기본). */
export const LOGIN_OPEN_DEFAULT_HOURS = 24;

export const LoginRequest = z.strictObject({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(500),
  /** 이 기기의 이름. 처음 보는 이름이면 "나" 기기로 새로 등록한다. 예: ipad */
  device: DeviceId,
});
export type LoginRequest = z.output<typeof LoginRequest>;

export const LoginResponse = z.strictObject({
  /** 이후 요청에 Authorization: Bearer <token>으로 붙인다. 다시 볼 수 없으니 키체인에 둔다. */
  token: z.string(),
  device: z.string(),
  actor: z.enum(ACTORS),
  expires_at: Timestamp,
});
export type LoginResponse = z.output<typeof LoginResponse>;

export const SessionView = z.strictObject({
  id: z.string(),
  device: z.string(),
  actor: z.enum(ACTORS),
  created_at: Timestamp,
  last_seen_at: Timestamp,
  expires_at: Timestamp,
  /** 지금 이 요청을 보낸 세션인지 */
  current: z.boolean(),
});
export type SessionView = z.output<typeof SessionView>;

/** 로그인 허용 지역 — kr: 한국 IP만 · allowlist: 정해 둔 IP · 대역만 · open: 어디서나(open_until까지) */
export const LOGIN_MODES = ["kr", "allowlist", "open"] as const;

export const LoginPolicyView = z.strictObject({
  mode: z.enum(LOGIN_MODES),
  allow_ips: z.array(z.string()),
  /** open일 때만 — 이 시각이 지나면 kr로 돌아간다 */
  open_until: Timestamp.nullable(),
});
export type LoginPolicyView = z.output<typeof LoginPolicyView>;

/** IP 하나 또는 대역(CIDR). 예: 203.0.113.7 · 203.0.113.0/24 · 2001:db8::/32 */
export const IpOrCidr = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()], { error: "IP나 대역(CIDR)이 아님" });

export const LoginPolicyUpdate = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("kr") }),
  z.strictObject({ mode: z.literal("allowlist"), allow_ips: z.array(IpOrCidr).min(1).max(50) }),
  z.strictObject({ mode: z.literal("open"), hours: z.number().int().min(1).max(72).default(LOGIN_OPEN_DEFAULT_HOURS) }),
]);
export type LoginPolicyUpdate = z.output<typeof LoginPolicyUpdate>;

/**
 * 감사 로그의 사건 — 로그인 · 세션 · 설정이 바뀐 일은 전부 한 줄씩 남긴다(지우지 않는다, 1년 보관).
 * 비밀번호 · 토큰 · 입력한 아이디는 남기지 않는다.
 */
export const AUTH_EVENTS = [
  "login_ok",
  "login_failed", // 아이디나 비밀번호가 틀림 — 밴을 셀 때 쓴다
  "login_banned", // 밴 된 IP가 시도함
  "login_place", // 허용한 지역이 아님
  "login_closed", // 계정 전체로 틀린 시도가 많아 닫혀 있음
  "login_invalid", // 모양이 틀림 · Cloudflare를 거치지 않음
  "ban",
  "unban",
  "unlock",
  "logout",
  "session_revoked",
  "password_set",
  "policy_set",
] as const;
export type AuthEvent = (typeof AUTH_EVENTS)[number];

export const AuthLogView = z.strictObject({
  id: z.number().int(),
  at: Timestamp,
  event: z.enum(AUTH_EVENTS),
  ip: z.string().nullable(),
  country: z.string().nullable(),
  /** 로그인하려던 기기 이름 · 세션의 기기 */
  device: z.string().nullable(),
  /** 누가 했는지 — 기기 이름, 서버 명령이면 server, 저절로면 system */
  by: z.string().nullable(),
  user_agent: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
});
export type AuthLogView = z.output<typeof AuthLogView>;

/** 로그인이 막힌 IP — 서버 명령이나 내 기기로만 푼다. */
export const BanView = z.strictObject({ ip: z.string(), banned_at: Timestamp, failures: z.number().int(), country: z.string().nullable() });
export type BanView = z.output<typeof BanView>;

const ko = z.locales.ko();

/** 들어온 값을 스키마로 읽는다. 틀리면 한국어 이유. */
export function parseWith<T extends z.ZodType>(schema: T, input: unknown): { ok: true; value: z.output<T> } | { ok: false; reason: string } {
  const parsed = schema.safeParse(input, { error: ko.localeError });
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reason: formatIssues(parsed.error) };
}
