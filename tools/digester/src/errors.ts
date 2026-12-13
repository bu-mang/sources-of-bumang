/** 지금은 안 되지만 나중에는 될 수 있는 일(막힘 · 끊김) — 한 시간 뒤 다시 */
export class TryLater extends Error {}
/** 다시 해도 안 될 일(지워진 글 · 못 읽는 형식) — 이유를 남기고 멈춘다 */
export class CannotDo extends Error {}
/** 일감 탓이 아닌 일(Claude 로그인 · 사용 한도) — 일감을 돌려놓고 이번 실행을 끝낸다 */
export class ClaudeUnavailable extends Error {}
