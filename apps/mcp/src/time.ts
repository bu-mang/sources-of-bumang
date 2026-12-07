/** 이 맥의 시간대를 붙인 ISO 시각 — 규약은 시간대가 붙은 시각만 받는다. 예: 2026-12-07T21:05:03.120+09:00 */
export function isoNow(now = new Date()): string {
  const offset = -now.getTimezoneOffset();
  const local = new Date(now.getTime() + offset * 60_000).toISOString().slice(0, -1);
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}
