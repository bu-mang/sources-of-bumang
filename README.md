# sources-of-bumang (SoB)

삶의 맥락을 쌓고 엮는 개인 시스템. 기기마다 쌓은 기록을 공통 형태로 한 DB에 모으고, Claude Code · 휴대폰 앱 · 맥 앱 · 블로그로 읽고 쓰고 엮는다.

## 구조

![SoB 배포 지도 — 맥의 글과 북마크가 Cloudflare를 거쳐 서버의 SoB API로 들어가고, DB는 블로그와 PostgreSQL 하나를 나눠 쓰며, 암호화한 백업이 S3로 간다](docs/architecture.svg)

pnpm workspace로 묶은 모노레포다.

| 프로젝트 | 하는 일 | 도는 곳 |
|---|---|---|
| [`packages/contract`](packages/contract) | 적재 규약 — 주고받는 기록의 모양(zod)과 TypeScript 타입 | 나머지가 모두 씀 |
| [`apps/api`](apps/api) | 받기 · 저장 · 검색 · 로그인 (NestJS · Drizzle · PostgreSQL) | 서버 |
| [`packages/client`](packages/client) | API를 부르는 공통 코드, 토큰은 맥 키체인에서 | `mcp` · `vault-sync` · `digester`가 같이 씀 |
| [`apps/mcp`](apps/mcp) | Claude Code가 SoB에 저장하고 찾는 도구 | 맥 |
| [`tools/vault-sync`](tools/vault-sync) | 글 파일을 한꺼번에 서버로 보냄 | 맥, 주 1회와 부를 때 |
| [`tools/digester`](tools/digester) | 북마크를 읽어 요약하고, 빈 축 · 주제 · 태그를 채움 | 맥, 세 시간마다와 부를 때 |

서버 설정과 암호화 백업은 [`deploy/`](deploy)에 있다. 실제 기록은 이 레포에 없다.

## 문서

- 원칙과 구조: [`CLAUDE.md`](CLAUDE.md)
- 기획과 결정: [`PLANNING.md`](PLANNING.md)
- 요약 · 분류 작업자의 구조: [`docs/digester.html`](docs/digester.html)(내려받아 브라우저로 연다)
