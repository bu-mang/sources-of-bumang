// 내용 지문 — 서버만 계산한다(12-07). 키를 정렬한 JSON의 sha256.
import { createHash } from "node:crypto";

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** id만 빼고 기기가 보낸 내용 전부(기본값을 채운 뒤)로 계산한다. */
export function contentHash(item: { id: string } & Record<string, unknown>): string {
  const { id: _id, ...rest } = item;
  return `sha256:${createHash("sha256").update(canonical(rest)).digest("hex")}`;
}
