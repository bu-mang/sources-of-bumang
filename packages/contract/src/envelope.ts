// 묶음(envelope) — 기기가 POST /ingest로 한 번에 보내는 단위, 그리고 서버의 답.
import { z } from "zod";
import { Entry, KINDS } from "./entry.js";
import { Event } from "./event.js";
import { DeviceId, Timestamp, Ulid } from "./primitives.js";

/** 규약 판. 바꿀 때는 올리고 PLANNING에 남긴다. */
export const SCHEMA_VERSION = 1 as const;
export const MAX_ITEMS = 500;

/** 묶음에 담기는 것 — 기록 아홉 종류 또는 사건 */
export const Item = z.discriminatedUnion("kind", [Entry, Event], {
  error: (issue) =>
    issue.code === "invalid_union"
      ? `kind는 ${[...KINDS, "event"].join(" · ")} 중 하나`
      : undefined,
});
export type Item = z.output<typeof Item>;
export type ItemInput = z.input<typeof Item>;

const Header = {
  schema: z.literal(SCHEMA_VERSION, { error: `규약 판(schema)은 ${SCHEMA_VERSION}이어야 함` }),
  device: DeviceId,
  sent_at: Timestamp,
};

/** 기기가 보내는 묶음 (보낼 때 타입 맞추기용 — 하나라도 틀리면 통째로 실패) */
export const Envelope = z.strictObject({
  ...Header,
  items: z.array(Item).min(1).max(MAX_ITEMS),
});
export type Envelope = z.output<typeof Envelope>;
export type EnvelopeInput = z.input<typeof Envelope>;

/** 받는 쪽은 겉만 먼저 보고, 항목은 하나씩 따로 판정한다. */
const EnvelopeShell = z.strictObject({
  ...Header,
  items: z.array(z.unknown()).min(1, { error: "items가 비어 있음" }).max(MAX_ITEMS),
});

const ko = z.locales.ko();

/** zod 오류를 사람이 읽는 한 줄로. 예: "url: http(s) 주소가 아님 · axes.0: 잘못된 입력…" */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.map(String).join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join(" · ");
}

export type CheckedItem =
  | { index: number; id: string | null; ok: true; item: Item }
  | { index: number; id: string | null; ok: false; reason: string };

export type CheckedEnvelope =
  | { ok: false; reason: string }
  | {
      ok: true;
      device: string;
      sent_at: string;
      items: CheckedItem[];
    };

/**
 * 받은 묶음을 판정한다. 겉(규약 판 · 기기 · 보낸 시각)이 틀리면 통째로 거절하고,
 * 겉이 맞으면 항목마다 따로 통과 · 거절을 매긴다 — 하나가 틀려도 나머지는 받는다.
 */
export function checkEnvelope(input: unknown): CheckedEnvelope {
  const shell = EnvelopeShell.safeParse(input, { error: ko.localeError });
  if (!shell.success) return { ok: false, reason: formatIssues(shell.error) };

  const items = shell.data.items.map((raw, index): CheckedItem => {
    const rawId = typeof raw === "object" && raw !== null && "id" in raw ? raw.id : undefined;
    const id = Ulid.safeParse(rawId).success ? (rawId as string) : null;
    const parsed = Item.safeParse(raw, { error: ko.localeError });
    return parsed.success
      ? { index, id, ok: true, item: parsed.data }
      : { index, id, ok: false, reason: formatIssues(parsed.error) };
  });

  return { ok: true, device: shell.data.device, sent_at: shell.data.sent_at, items };
}

// ── 서버의 답 ──────────────────────────────────────────

/** 새로 받음 · 이미 있음 · 새 판 · 거절 */
export const INGEST_RESULTS = ["created", "exists", "revised", "rejected"] as const;

export const IngestResult = z.strictObject({
  index: z.number().int().min(0),
  /** id를 읽을 수 없었던 항목은 null */
  id: Ulid.nullable(),
  result: z.enum(INGEST_RESULTS),
  /** 거절일 때만 */
  reason: z.string().optional(),
  /** 다른 기록으로 합쳐졌을 때 그 기록의 id — 예: 같은 URL을 다시 저장하면 기존 북마크로 합쳐진다(이미 있음) */
  ref: Ulid.optional(),
});
export type IngestResult = z.output<typeof IngestResult>;

export const IngestResponse = z.strictObject({ results: z.array(IngestResult) });
export type IngestResponse = z.output<typeof IngestResponse>;

/** 묶음 겉이 틀렸을 때(HTTP 400)의 답 */
export const IngestError = z.strictObject({ error: z.string() });
export type IngestError = z.output<typeof IngestError>;
