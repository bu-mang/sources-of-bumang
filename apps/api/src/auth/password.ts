// 비밀번호 해시 — argon2id(Node 24 내장). PHC 문자열로 저장한다: $argon2id$v=19$m=65536,t=3,p=4$<소금>$<해시>
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

/** RFC 9106 권장값 둘째(64MiB · 3회 · 병렬 4) — 이 맥에서 30ms 안팎 */
const PARAMS = { memory: 65536, passes: 3, parallelism: 4 };
const TAG_LENGTH = 32;

type Params = typeof PARAMS;
const b64 = (buf: Buffer) => buf.toString("base64").replace(/=+$/, "");

function derive(password: string, nonce: Buffer, params: Params, tagLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2("argon2id", { message: password, nonce, tagLength, ...params }, (error, key) =>
      error ? reject(error) : resolve(Buffer.from(key)),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const key = await derive(password, nonce, PARAMS, TAG_LENGTH);
  const { memory: m, passes: t, parallelism: p } = PARAMS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(nonce)}$${b64(key)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = PHC.exec(stored);
  if (!match) return false;
  const [, m, t, p, salt, hash] = match;
  const expected = Buffer.from(hash!, "base64");
  const key = await derive(password, Buffer.from(salt!, "base64"), { memory: Number(m), passes: Number(t), parallelism: Number(p) }, expected.length);
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** 계정이 없을 때도 같은 시간을 쓰려고 비교하는 가짜 해시(아무 비밀번호와도 맞지 않는다) */
let dummy: Promise<string> | null = null;
export const dummyHash = () => (dummy ??= hashPassword(randomBytes(32).toString("hex")));
