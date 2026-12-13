# sources-of-bumang — SoB (Sources of Bumang)

삶의 맥락(목표 · 영감 · 마음 · 생활 · 커리어)을 쌓고 엮는 **내 시스템**이다.
기기마다 쌓은 기록을 한 DB로 모으고, 여러 창구(Claude Code · 휴대폰 앱 · 맥 앱 · 블로그)로 읽고 쓰고 엮는다.
기획과 결정의 정본은 `PLANNING.md`다.

## 원칙

1. **로컬이 상류, DB는 하류.** 기록의 원본은 각 기기의 로컬에 있다. DB는 그것을 모아 읽기 · 검색 · 시각화 · 인사이트 조합을 맡는다.
2. **기기마다 공통 형태로 DB에 바로 넣는다.** 맥을 거치지 않는다. 공통 형태(**적재 규약**)는 `packages/contract`의 zod 스키마 하나이고, 모든 창구가 같이 쓴다. **규약이 이 시스템의 심장이다** — 바꿀 때는 `schema` 번호를 올리고 PLANNING에 남긴다.
3. **항목마다 고유 id**(기기에서 만드는 ULID). 같은 id는 다시 넣지 않는다. 같은 id인데 `hash`(서버가 계산하는 내용 지문)가 다르면 새 판으로 남긴다.
4. **쌓기만 하는 기록**(링크 · 영상 · 일기 · 대화 · 메모)은 어느 기기에서나 생긴다. **고쳐 쓰는 문서**(목표 같은 정본)는 한 곳에서만 고친다.
5. **상태가 바뀌면 원래 항목을 고치지 않는다.** `kind: event` 한 줄을 새로 보낸다(예: 영상을 열어 봄 · hype 올림). DB가 사건을 모아 지금 상태를 만든다.
6. **Claude가 만든 결과**(인사이트 · 돌아보기)도 먼저 맥 보관소(`sob-vault/`)에 파일로 남기고 다시 흘려보낸다.
7. **분류는 나무가 아니라 갈래 넷**(종류 · 축 · 주제 · 태그), 각각 한 층. 종류는 여덟(bookmark · diary · note · conversation · doc · digest · insight · topic)으로 닫혀 있고, **새 종류는 필수 필드나 처리 방식이 다를 때만** 만든다.
8. **북마크 앱이면서 맥락 앱이다.** 파일을 올리지 않는다. URL과 메타데이터를 저장하고, 맥 작업자가 요약본(digest)을 붙인다.
9. **깔때기.** 저장할 때는 필수 필드만 있으면 된다. 축 · 주제 · 태그가 비어 있으면 맥 작업자가 사건으로 채운다. 내가 붙인 게 이기고, 주제는 있는 것 중에서 고르며 새 주제는 제안만 한다.

## 동기화

- 자동은 **주 1회**. 그 밖에는 **보내라고 할 때**.
- 휴대폰에서 저장하는 링크 · 영상은 **바로** 올린다.

## 데이터와 비밀 — 반드시 지킬 것

- **이 레포는 GitHub 공개다.** 실제 기록을 넣지 않는다. 시험 데이터는 지어낸 것만 쓴다. 실제 기록은 `sob-vault/`(비공개)와 DB에만 있다.
- `.env`, 토큰, 기기 키, DB 덤프는 커밋하지 않는다. 커밋 전에 비밀 점검을 한다.
- 개인 기록을 읽는 MCP 서버는 **개인 설정 세션**(`~/.claude-personal`)에만 연결한다. 회사 계정이 쓰는 `~/.claude`에는 등록하지 않는다. bumang-workspace(`~/Work/private`) 전체가 `.envrc`로 개인 설정을 쓴다(12-07).
- MCP 로그인은 **유저가 터미널에서 직접**(`pnpm mcp login`) 한다. 비밀번호를 Claude 대화에 넣지 않는다. 토큰은 맥 키체인에만 둔다.
- **요약 · 분류 작업자는 Claude Code를 도구를 전부 끈 채**(`claude -p --tools ""`에 설정 · MCP · 스킬도 끔, 개인 설정) 돌린다. 옵션은 `tools/digester/src/claude.ts`의 `LOCKED` — 빼지 않는다(`--bare`는 구독 로그인을 못 써서 안 쓴다). 요약할 글은 남이 쓴 것이라 그 안의 지시를 따르게 두지 않는다. 원문 가져오기와 DB 쓰기는 코드가 한다.
- 서버: DB는 블로그와 데이터베이스 · 역할을 나눈다. DB 포트는 밖에 열지 않는다. API는 나 한 사람만 쓴다 — 내 아이디 · 비밀번호로 로그인한 기기마다 세션, 로그인은 허용한 지역에서만. 백업은 암호화한다.

## 구조 (계획 — 1단계에서 만든다)

```
sources-of-bumang/
├── packages/contract/   # zod 적재 규약 (entry · event · ingest 묶음) — 모든 창구가 공유
├── apps/api/            # NestJS + Drizzle + PostgreSQL — /ingest(2-a ✓), /entries · /entries/:id(2-b ✓), /auth 로그인 · 세션(2-c ✓)
├── apps/mcp/            # Claude Code용 MCP 서버(3 ✓) — sob_add · sob_search · sob_get · sob_mark · sob_push · sob_digest
├── packages/client/     # 맥에서 API를 부르는 공통 층 — 키체인 토큰 · 묶음 보내기(MCP · vault-sync · digester가 같이 씀)
├── tools/vault-sync/    # sob-vault의 md → 규약 → /ingest (4 ✓, 명시적 · 주 1회 자동은 배포 뒤 켬)
├── tools/digester/      # 맥 요약 · 분류 작업자(6) — 대기열 → 원문 → claude -p(도구 끔) → 요약본 · 분류 사건 /ingest. 구조: docs/digester.html
├── apps/mobile/         # (2단계) Expo — 공유 시트로 링크·영상 바로 올리기, 일기, 안 본 목록
└── apps/mac/            # (5단계) 메뉴바 빠른 기록
```

## 스택 · 포트

- pnpm 모노레포 · TypeScript strict · NestJS + Drizzle + PostgreSQL · zod · MCP(공식 TypeScript SDK v2 `@modelcontextprotocol/server`) · 다음 단계에 Expo, Next(블로그).
- 로컬 포트: API **3400** / PostgreSQL **5435** (루트 포트 레지스트리와 같게).
- 버전(12-07): Node 24 · pnpm 12.26 · TypeScript 7 · zod 4.6 · vitest 5. 패키지는 CommonJS로 빌드(`module: nodenext`, 상대 import에 `.js`).
- **버전은 다른 레포에 맞추지 않고 최신으로 한다**(유저 12-07). 단 `@types/node`는 맥의 Node 판(24)에 맞춘다.
- **pnpm 12의 공급망 보호는 켜 둔다** — 나온 지 하루 안 된 패키지는 설치하지 않고, 의존성의 설치 스크립트는 `pnpm-workspace.yaml`의 `allowBuilds`에서 하나씩 정한다(지금: `esbuild: false` — 바이너리는 플랫폼 패키지로 이미 깔린다).
- 명령: `pnpm test` · `pnpm typecheck` · `pnpm build` · `pnpm --filter @sob/contract schema:export`(JSON Schema 다시 만들기 — 규약을 고치면 같이 커밋).
- API · DB: `pnpm db:up`(Docker로 PostgreSQL 19, 127.0.0.1:5435 — 개발 DB `sob`, 시험 DB `sob_test`) · `pnpm db:migrate` · `pnpm api:start`(127.0.0.1:3400). 비밀번호는 `apps/api/.env`(커밋 안 함, `.env.example` 참고). API 시험은 DB가 떠 있어야 돈다.
- 표를 바꾸면 `pnpm --filter @sob/api db:generate`로 마이그레이션을 만들어 같이 커밋한다(`apps/api/drizzle/`).
- 인증: 모든 길은 세션이 있어야 한다(`/health` · `/auth/login`만 열림). 계정 · 지역 스위치 · 세션은 서버 명령 `pnpm auth set-password` · `pnpm auth policy [kr | open [시간] | allowlist <IP·대역> …]` · `pnpm auth sessions` · `pnpm auth revoke <세션 id | 기기>` · `pnpm auth bans` · `pnpm auth unban <IP>`(5번 틀린 IP의 밴 풀기) · `pnpm auth unlock`(계정 전체 잠금 풀기) · `pnpm auth log [줄 수]`(감사 로그). 비밀번호는 시험에도 지어낸 것만 쓴다.
- MCP: `pnpm mcp login` · `pnpm mcp status` · `pnpm mcp logout`(토큰은 맥 키체인, `SOB_API_URL`로 다른 API). Claude Code에는 개인 설정에 `sob`로 등록돼 있다(`node apps/mcp/dist/main.js` — MCP 코드를 바꾸면 `pnpm build` 뒤 세션을 다시 켠다). API가 떠 있어야 한다(5번 배포 전엔 `pnpm api:start`).
- 보관소 보내기: `pnpm vault push` · `pnpm vault push --dry-run`(미리 보기) · `pnpm vault schedule on | off`(매주 일요일 21시 — 5번 배포 뒤 `SOB_API_URL`을 서버로 해서 켠다). 로그인은 MCP와 같이 쓴다. 보관소는 이 레포 옆의 `sob-vault`(`SOB_VAULT_DIR`로 바꿈). 폴더 → 종류 표는 `tools/vault-sync/src/vault.ts`.
- 요약 · 분류 작업자: `pnpm digest login | status | logout | queue | run [개수] | retry | schedule on | off`(세 시간마다). MCP와 달리 **작업자 기기 `mac-digester`로 따로 로그인**한다. 맥에 `yt-dlp`(Homebrew)가 있어야 한다. 모델은 `SOB_DIGEST_MODEL`(기본 `sonnet`).

## 일하는 법

- 한국어 우선(코드 주석 · 문서 · 커밋), Conventional Commits, 커밋 identity `Bumang-Cyber`.
- 결정이 나오면 `PLANNING.md` 맨 위에 **결정 / 이유 / 상태**로 남긴다. 과거 결정은 지우지 않고 상태만 바꾼다.
