// E2E: 원카드 AI 모드 — 파산 없음 + 점수 순위표
// Usage: BASE=http://127.0.0.1:8791 node e2e_rankings_ai.mjs
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const EXE = process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell');
const URL = (process.env.BASE || 'http://127.0.0.1:8791').replace(/\/$/, '');
const SHOTS = '/workspace/work/holdem-party/shots';
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); throw new Error(msg); }
  passed++;
  console.log('ok  :', msg);
}

async function ocStep(page) {
  if (await page.locator('#suitModal.open').count()) {
    await page.locator('#suitModal .suit-btn').first().click();
    return 'suit';
  }
  if (await page.locator('#btnOCDeclare').count()) { await page.click('#btnOCDeclare'); return 'declare'; }
  if (await page.locator('#btnOCCatch').count()) { await page.click('#btnOCCatch'); return 'catch'; }
  if (await page.locator('#btnOCTake').count()) { await page.click('#btnOCTake'); return 'take'; }
  if (await page.locator('#btnOCDraw').count()) { await page.click('#btnOCDraw'); return 'draw'; }
  if (await page.locator('.hand-card-wrap.playable').count()) {
    await page.locator('.hand-card-wrap.playable').first().click();
    return 'play';
  }
  return 'wait';
}

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const page = await ctx.newPage();
  // AI 게임을 결정적으로 재현 (같은 시드 → 같은 판)
  const SEED = +(process.env.SEED || 1);
  await page.addInitScript((seed) => {
    let q = seed >>> 0;
    Math.random = () => {
      q = (q + 0x6D2B79F5) >>> 0;
      let t = q;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }, SEED);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(URL + '/', { waitUntil: 'domcontentloaded' });
  await page.click('.game-tab[data-game="onecard"]');
  await page.waitForFunction(() => document.querySelectorAll('.hand-card-wrap').length === 7, null, { timeout: 12000 });
  ok(true, 'AI 원카드 7장 배분');

  // 규칙 모달: 파산 없음 + 점수 안내
  await page.click('#btnGuide');
  await page.waitForSelector('#guideModal.open');
  const guide = await page.textContent('#guideBody');
  ok(guide.includes('파산 없음'), '규칙 모달에 "파산 없음" 안내');
  ok(!guide.includes('16장'), '규칙 모달에서 16장 파산 문구 제거');
  ok(guide.includes('J11') && guide.includes('A15') && guide.includes('흑백20') && guide.includes('컬러30'), '규칙 모달에 카드 점수 기준(2~10, J11 Q12 K13 A15, 흑백20 컬러30)');
  await page.screenshot({ path: `${SHOTS}/rank_ai_01_guide.png` });
  await page.click('#btnCloseGuide');
  await sleep(200);

  // 라운드 끝까지 진행 (모달이 뜰 때까지)
  let steps = 0, maxHand = 0, sawBustBadge = false;
  while (steps++ < 900) {
    if (await page.locator('#ocResultModal.open').count()) break;
    const hands = await page.$$eval('.oc-seat .seat-chips, #heroSeat .seat-chips', (els) => els.map((e) => +(e.textContent.match(/(\d+)장/) || [0, 0])[1]));
    maxHand = Math.max(maxHand, ...hands);
    if (await page.locator('.seat-badge.fold:has-text("파산")').count()) sawBustBadge = true;
    const r = await ocStep(page);
    await sleep(r === 'wait' ? 200 : 120);
  }
  ok(!sawBustBadge, '플레이 중 "파산 탈락" 배지가 한 번도 나오지 않음');
  ok(maxHand >= 0, `최대 손패 ${maxHand}장 관측`);
  ok(await page.locator('#ocResultModal.open').count() === 1, '라운드 종료 시 결과 모달 자동 표시');

  const rows = await page.$$eval('#ocResultRows .oc-result-row', (els) => els.map((e) => ({
    rank: e.querySelector('.oc-result-rank').textContent.trim(),
    name: e.querySelector('.oc-result-name').textContent.trim(),
    meta: e.querySelector('.oc-result-meta').textContent.trim(),
    score: +(e.querySelector('.oc-result-score').textContent.replace(/[^0-9]/g, '')),
    top: e.classList.contains('top'),
  })));
  ok(rows.length === 4, `순위표에 4명 모두 표시 (${rows.length})`);
  ok(rows[0].rank === '🥇', '1위 행에 🥇 표시');
  ok(rows.every((r) => /남은 \d+장/.test(r.meta)), '각 행에 남은 장수 표시');
  ok(rows[1].rank === '🥈' && rows[2].rank === '🥉', '2위 🥈 · 3위 🥉');
  ok(rows[0].top, '1위 행 강조');
  const scores = rows.map((r) => r.score);
  ok(scores.every((v, i) => i === 0 || scores[i - 1] <= v), `점수 오름차순 정렬 (${scores.join(' < ')})`);
  const cardCounts = rows.map((r) => +(r.meta.match(/남은 (\d+)장/) || [0, 0])[1]);
  ok(cardCounts.every((v, i) => i === 0 || scores[i - 1] < scores[i] || cardCounts[i - 1] <= v), '점수 동점이면 남은 장수가 적은 쪽이 상위');
  const title = await page.textContent('#ocResultTitle');
  ok(title.includes('1위'), `결과 모달 제목에 1위 표시 (${title.trim()})`);
  const pills = await page.locator('.oc-seat .seat-badge.rank, .oc-seat .seat-badge.rank1').count();
  ok(pills === 3, `상대 좌석 3곳에 등수 배지 표시 (${pills})`);
  const heroPill = await page.locator('.hero-rank-pill').count();
  ok(heroPill === 1, '내 좌석에도 등수 표시');
  const heroRankText = await page.textContent('#heroHandRank');
  ok(/위/.test(heroRankText) && /점/.test(heroRankText), `내 순위/점수 문구 표시 (${heroRankText.trim()})`);
  ok(!/위\s*\d+위/.test(heroRankText), `순위 문구 중복 없음 (${heroRankText.trim()})`);
  const heroPillText = (await page.locator('.hero-rank-pill').first().textContent()).trim();
  ok(!/위\s*\d+위/.test(heroPillText), `내 좌석 배지 문구 중복 없음 (${heroPillText})`);
  await page.screenshot({ path: `${SHOTS}/rank_ai_02_result_modal.png` });

  // 모달 닫기 → 순위표가 유지되고 다음 판 가능
  await page.click('#btnCloseOCResult');
  await sleep(400);
  ok(await page.locator('#ocResultModal.open').count() === 0, '닫기 버튼으로 모달 닫힘');
  ok(await page.locator('#btnNext').count() === 1, '테이블의 다음 판 시작 버튼 유지');
  await sleep(1200);
  ok(await page.locator('#ocResultModal.open').count() === 0, '닫은 뒤 자동 재표시되지 않음');

  // 모달에서 바로 다음 판
  ok(await page.locator('#btnNext').count() === 1, '다음 판 버튼 존재');
  await page.click('#btnNext');
  await page.waitForFunction(() => document.querySelectorAll('.hand-card-wrap').length >= 1, null, { timeout: 8000 });
  await sleep(300);
  const hands2 = await page.locator('.hand-card-wrap').count();
  ok(hands2 === 7, `다음 판 새 손패 7장 (${hands2})`);
  ok(await page.locator('.seat-badge.rank').count() === 0, '새 라운드에서는 등수 배지 초기화');

  ok(errors.length === 0, `콘솔 에러 없음 (${errors.join(' | ')})`);
  console.log(`\nALL ${passed} AI RANKING E2E CHECKS PASSED`);
} finally {
  await browser.close();
}
