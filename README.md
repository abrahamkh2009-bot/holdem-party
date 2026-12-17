# 🃏 Holdem Party — 친구랑 같이 치는 텍사스 홀덤 웹게임

피클 앱 없이 **웹 링크 하나**로 친구들이 함께 플레이할 수 있는 독립 멀티플레이어 텍사스 홀덤 게임입니다.

- **🤖 혼자 (AI)**: 브라우저에서 바로 3명의 AI와 플레이 (서버 통신 없음)
- **👥 같이 (멀티)**: 방 만들기 → 4자리 방 코드/초대 링크(`?room=XXXX`) 공유 → 최대 6명이 같은 테이블에서 플레이

## 접속 주소

- https://holdem-party.pages.dev

## 기술 구성

- **프론트엔드**: 정적 단일 페이지 (`public/index.html`) — Cloudflare Pages
- **백엔드**: Cloudflare Pages Functions (`functions/api/[[path]].js`)
- **방 상태 저장**: Cloudflare D1 (SQLite) — `rooms` 테이블 (방 코드 → JSON 게임 상태 + version)
- **공정성/보안**:
  - 덱 셔플·카드 배분·핸드 평가·사이드팟 정산은 모두 서버에서 수행
  - 각 플레이어는 입장 시 발급되는 랜덤 `playerToken`(32자 hex)으로 본인 홀카드만 서버에서 받음
  - 다른 사람의 홀카드는 쇼다운 전까지 `{ hidden: true }`로 마스킹
  - 상태 변경은 `version` 기반 낙관적 동시성 제어로 원자적 처리

## API

| Method | Path | 설명 |
|---|---|---|
| POST | `/api/room` | 방 생성 (`{ name }`) → `{ code, token, state }` |
| POST | `/api/room/:code/join` | 방 입장 (`{ name }`, `X-Player-Token`으로 재접속) |
| GET | `/api/room/:code/state` | 내 시점으로 마스킹된 방 상태 |
| POST | `/api/room/:code/start` | 다음 판 시작 (2명 이상) |
| POST | `/api/room/:code/action` | `fold` / `check` / `call` / `raise` |
| POST | `/api/room/:code/leave` | 방 나가기 |

## 개발/배포

```bash
npm install
npx wrangler d1 execute holdem-party-db --local --file=schema.sql
npx wrangler pages dev public
npx wrangler pages deploy public --project-name holdem-party
```
