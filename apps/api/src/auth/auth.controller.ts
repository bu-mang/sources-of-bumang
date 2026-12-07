import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, Inject, NotFoundException, Param, Post, Put, Query, Req } from "@nestjs/common";
import { LoginPolicyUpdate, parseWith, type AuthLogView, type BanView, type LoginPolicyView, type LoginResponse, type SessionView } from "@sob/contract";
import type { IncomingMessage } from "node:http";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { getPolicy, listBans, listSessions, login, logout, readLog, revokeSessions, setPolicy, unban, type AuthContext } from "./auth.js";
import { Auth, Public, requireMe } from "./auth.guard.js";
import { resolveClient } from "./place.js";

/** 배포한 서버는 Cloudflare Tunnel 뒤에서만 받는다 — 그때 TRUST_CLOUDFLARE=1 */
const trustCloudflare = () => process.env.TRUST_CLOUDFLARE === "1";

@Controller("auth")
export class AuthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 아이디 · 비밀번호 · 기기 이름 → 그 기기의 세션 토큰. 허용한 지역에서만. */
  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: IncomingMessage): Promise<LoginResponse> {
    const client = resolveClient(req.headers, req.socket.remoteAddress, trustCloudflare());
    const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null;
    const outcome = await login(this.db, body, client, new Date(), { userAgent });
    if (outcome.status !== 200) throw new HttpException(outcome.body, outcome.status);
    return outcome.body;
  }

  /** 지금 세션이 누구인지 — 앱이 토큰이 살아 있는지 볼 때 */
  @Get("me")
  me(@Auth() auth: AuthContext): { device: string; actor: string; expires_at: string } {
    return { device: auth.device.id, actor: auth.device.actor, expires_at: auth.expiresAt.toISOString() };
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Auth() auth: AuthContext): Promise<void> {
    await logout(this.db, auth);
  }

  /** 살아 있는 세션 목록 — 잃어버린 기기를 찾아 끝낼 때 */
  @Get("sessions")
  async sessions(@Auth() auth: AuthContext): Promise<SessionView[]> {
    requireMe(auth);
    return listSessions(this.db, auth.sessionId);
  }

  @Delete("sessions/:id")
  @HttpCode(204)
  async revoke(@Auth() auth: AuthContext, @Param("id") id: string): Promise<void> {
    requireMe(auth);
    if ((await revokeSessions(this.db, { id }, auth.device.id)) === 0) throw new NotFoundException({ error: "살아 있는 세션이 아님" });
  }

  @Get("login-policy")
  async policy(@Auth() auth: AuthContext): Promise<LoginPolicyView> {
    requireMe(auth);
    return getPolicy(this.db);
  }

  /** 지역 스위치 — {mode: "kr"} · {mode: "allowlist", allow_ips: [...]} · {mode: "open", hours: 24} */
  @Put("login-policy")
  async setPolicy(@Auth() auth: AuthContext, @Body() body: unknown): Promise<LoginPolicyView> {
    requireMe(auth);
    const parsed = parseWith(LoginPolicyUpdate, body);
    if (!parsed.ok) throw new BadRequestException({ error: parsed.reason });
    return setPolicy(this.db, parsed.value, auth.device.id);
  }

  /** 로그인이 막힌 IP — 5번 틀리면 들어온다 */
  @Get("bans")
  async bans(@Auth() auth: AuthContext): Promise<BanView[]> {
    requireMe(auth);
    return listBans(this.db);
  }

  /** 밴 풀기 — 여행지에서 막혔을 때 로그인된 휴대폰으로 풀 수 있다 */
  @Delete("bans/:ip")
  @HttpCode(204)
  async unban(@Auth() auth: AuthContext, @Param("ip") ip: string): Promise<void> {
    requireMe(auth);
    if (!(await unban(this.db, ip, auth.device.id))) throw new NotFoundException({ error: "막힌 IP가 아님" });
  }

  /** 감사 로그 — 최근 것부터. ?limit=100&before=<id> */
  @Get("log")
  async log(@Auth() auth: AuthContext, @Query("limit") limit?: string, @Query("before") before?: string): Promise<AuthLogView[]> {
    requireMe(auth);
    const n = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) : undefined);
    return readLog(this.db, { limit: n(limit), before: n(before) });
  }
}
