# 🃏 Holdem Party — 친구랑 같이 치는 웹게임 3종

피클 앱 없이 **웹 링크 하나**로 친구들이 함께 플레이할 수 있는 독립 멀티플레이어 웹게임입니다.

| 게임 | 소개 |
|---|---|
| 🃏 **텍사스 홀덤** | 52장, 블라인드·베팅·쇼다운·사이드팟 |
| 🎴 **원카드** | 52장 + 조커 2장, 공격 누적(+2/+3/+5/+7)·7 무늬선택·J/Q/K 특수카드·원카드 선언·파산 없음(장수 제한 없이 계속 플레이)·라운드 종료 시 남은 패 점수로 1~N등 순위 |
| 🪶 **인디안 포커** | 1~10 숫자 카드 2벌(20장), 앤티 50칩, 내 이마 카드는 나만 못 봄, 다이 시 10이면 -500칩 페널티 |

- **🤖 혼자 (AI)**: 브라우저에서 바로 3명의 AI와 플레이 (서버 통신 없음) — 3종 모두 지원
- **👥 같이 (멀티)**: 방 만들기 → 6자리 영숫자 방 코드/초대 링크(`?room=CODE`) 공유 → 최대 6명이 같은 테이블에서 플레이
- 방장 입장 잠금(`🔒`), 방장 강퇴(`✕`) 3종 모두 지원

## 접속 주소

- https://holdem-party.pages.dev

## 기술 구성

- **프론트엔드**: 정적 단일 페이지 (`public/index.html`) + 공유 규칙 엔진 (`public/engine.js`) — Cloudflare Pages
- **백엔드**: Cloudflare Pages Functions (`functions/api/[[path]].js`, 규칙 엔진 `functions/_lib/engine.js`)
- **방 상태 저장**: Cloudflare D1 (SQLite) — `rooms` 테이블 (방 코드 → JSON 게임 상태 + version, 게임 종류는 state.game에 저장)
- **공정성/보안**:
  - 덱 셔플·카드 배분·핸드 평가·정산·모든 규칙 검증은 서버에서 수행
  - 각 플레이어는 입장 시 발급되는 랜덤 `playerToken`(32자 hex)으로 요청
  - 홀덤: 다른 사람의 홀카드는 쇼다운 전까지 `{ hidden: true }`로 마스킹
  - 원카드: 각 플레이어에게 자기 손패만, 다른 플레이어는 장수만(`hidden`) 전송
  - 인디안 포커: 요청자 자신의 카드는 쇼다운 전까지 `card: null` — 서버 응답에 절대 포함하지 않음 (다른 사람 카드만 공개)
  - 상태 변경은 `version` 기반 낙관적 동시성 제어로 원자적 처리

## API

| Method | Path | 설명 |
|---|---|---|
| POST | `/api/room` | 방 생성 (`{ name, game? }`, game: `holdem`\|`onecard`\|`indian`, 기본 holdem) → `{ code, token, state }` |
| POST | `/api/room/:code/join` | 방 입장 (`{ name }`, `X-Player-Token`으로 재접속) |
| GET | `/api/room/:code/state` | 내 시점으로 마스킹된 방 상태 |
| POST | `/api/room/:code/start` | 판 시작/다음 판 (2명 이상) |
| POST | `/api/room/:code/action` | 홀덤: `fold`/`check`/`call`/`raise` · 원카드: `play {cardId, suit?}`/`take`/`draw`/`onecard`/`catch` · 인디안: `fold`/`check`/`call`/`raise` |
| POST | `/api/room/:code/leave` | 방 나가기 |
| POST | `/api/room/:code/lock` | 방장 입장 잠금 토글 |
| POST | `/api/room/:code/kick` | 방장 강퇴 (`{ playerId }`) |

## 개발/배포

```bash
npm run sync   # functions/_lib/engine.js → public/engine.js 복사 (필수)
node engine_test.mjs          # 규칙 엔진 단위 테스트
npm install
npx wrangler d1 execute holdem-party-db --local --file=schema.sql
npx wrangler pages dev public # 로컬 서버
python3 test_games.py http://127.0.0.1:8787   # API 테스트
BASE=http://127.0.0.1:8787 node e2e_games.mjs  # Playwright E2E (AI + 멀티 3종)
npx wrangler pages deploy public --project-name holdem-party
```

배포 토큰은 vault의 `CF_HOLDEM_TOKEN`을 `CLOUDFLARE_API_TOKEN`으로 넘겨 사용합니다.
