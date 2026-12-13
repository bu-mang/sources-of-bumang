// 문지기 — 모든 길은 로그인한 기기의 세션이 있어야 한다. @Public()을 붙인 길(로그인 · 상태 확인)만 열려 있다.
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { IncomingMessage } from "node:http";
import type { Db } from "../db/client.js";
import { DB } from "../db/db.module.js";
import { authenticate, type AuthContext } from "./auth.js";

const IS_PUBLIC = "sob:public";
export const Public = () => SetMetadata(IS_PUBLIC, true);

type AuthedRequest = IncomingMessage & { auth?: AuthContext };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "");
    const auth = match ? await authenticate(this.db, match[1]!) : null;
    if (!auth) throw new UnauthorizedException({ error: "로그인이 필요함 — Authorization: Bearer <세션 토큰>" });
    req.auth = auth;
    return true;
  }
}

/** 이 요청을 보낸 세션과 기기 */
export const Auth = createParamDecorator((_: unknown, context: ExecutionContext): AuthContext => {
  const auth = context.switchToHttp().getRequest<AuthedRequest>().auth;
  if (!auth) throw new UnauthorizedException({ error: "로그인이 필요함" });
  return auth;
});

/** 세션 · 지역 스위치 관리는 내 기기만 — AI 기기(작업자)는 못 한다. */
export function requireMe(auth: AuthContext): void {
  if (auth.device.actor !== "me") throw new ForbiddenException({ error: "내 기기만 할 수 있음 — AI 기기는 못 함" });
}

/** 일감 집기 · 끝내기는 작업자(AI 기기)만 — 내 기기로 집으면 AI가 쓴 값이 내 값으로 남는다. */
export function requireWorker(auth: AuthContext): void {
  if (auth.device.actor !== "auto") throw new ForbiddenException({ error: "작업자 기기(mac-digester)만 할 수 있음" });
}
