// ULID 만들기 — 모든 창구가 같은 방식으로 id를 만든다.
// 앞 10자 = 밀리초 시각(48비트), 뒤 16자 = 무작위(80비트). Crockford base32.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// Node 18+ · 브라우저 · Expo(react-native-get-random-values)에 있는 Web Crypto. Node 타입에 기대지 않는다.
type CryptoLike = { getRandomValues<T extends ArrayBufferView>(array: T): T };

function cryptoApi(): CryptoLike {
  const api = (globalThis as { crypto?: CryptoLike }).crypto;
  if (!api) throw new Error("crypto.getRandomValues가 없음 — React Native에서는 polyfill이 필요하다");
  return api;
}

export function newUlid(now: number = Date.now()): string {
  if (!Number.isInteger(now) || now < 0 || now > 2 ** 48 - 1) throw new RangeError("ULID 시각 범위를 벗어남");
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  cryptoApi().getRandomValues(bytes);
  let random = "";
  for (const byte of bytes) random += ALPHABET[byte % 32];
  return time + random;
}

/** ULID 앞부분에서 만든 시각을 읽는다. */
export function ulidTime(id: string): number {
  let t = 0;
  for (const ch of id.slice(0, 10)) t = t * 32 + ALPHABET.indexOf(ch);
  return t;
}
