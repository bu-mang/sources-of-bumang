// md 파일 맨 위의 머리말(--- 사이의 YAML). 이름은 적재 규약의 필드 이름 그대로다.
import { parse } from "yaml";

export type Doc = { header: Record<string, unknown>; body: string; hasHeader: boolean };

const HEADER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** 머리말과 본문을 나눈다. 머리말이 깨져 있으면 던진다 — 본문인 척 보내지 않는다. */
export function readDoc(text: string): Doc {
  const match = HEADER.exec(text);
  if (!match) return { header: {}, body: text, hasHeader: false };
  let header: unknown;
  try {
    header = parse(match[1] ?? "") ?? {};
  } catch (error) {
    throw new Error(`머리말을 읽지 못함 — ${String(error instanceof Error ? error.message : error).split("\n")[0]}`);
  }
  if (typeof header !== "object" || Array.isArray(header)) throw new Error("머리말이 '이름: 값' 모양이 아님");
  return { header: header as Record<string, unknown>, body: text.slice(match[0].length), hasHeader: true };
}

/** 없는 칸만 머리말에 더한다. 원래 있던 줄과 본문은 한 글자도 바꾸지 않는다. */
export function addToHeader(text: string, fields: Record<string, string>): string {
  const lines = Object.entries(fields).map(([key, value]) => `${key}: ${value}\n`).join("");
  if (!lines) return text;
  if (!HEADER.test(text)) return `---\n${lines}---\n\n${text}`;
  return text.replace(/^---[ \t]*\r?\n/, (open) => open + lines);
}

/** 제목은 머리말 title → 첫 줄의 # 제목. 제목으로 쓴 # 줄은 본문에서 뺀다. */
export function splitTitle(body: string): { title?: string; body: string } {
  const trimmed = body.trim();
  const match = /^#[ \t]+(.+?)[ \t]*(?:\r?\n|$)/.exec(trimmed);
  return match ? { title: match[1]!, body: trimmed.slice(match[0].length).trim() } : { body: trimmed };
}
