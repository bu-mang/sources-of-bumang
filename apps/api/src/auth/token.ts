// 세션 토큰 — 무작위 32바이트. DB엔 SHA-256 해시만 둔다(무작위 256비트라 느린 해시가 필요 없다).
import { createHash, randomBytes } from "node:crypto";

export const TOKEN_PREFIX = "sob_";
export const newToken = () => `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
