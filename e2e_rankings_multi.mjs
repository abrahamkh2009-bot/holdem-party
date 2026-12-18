// E2E: 원카드 멀티플레이 — 서버가 내려주는 점수 순위표가 모든 참가자 화면에 동일하게 표시되는지
// Usage: BASE=http://127.0.0.1:8791 node e2e_rankings_multi.mjs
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
function waitFn(page, fn, arg, timeout = 12000) {
  return page.waitForFunction(fn, arg, { timeout }).then(() => true).catch(() => false);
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
async function readRows(page) {
  return page.$$eval('#ocResultRows .oc-result-row', (els) => els.map((e) => ({
    rank: e.querySelector('.oc-result-rank').textContent.trim(),
    name: e.querySelector('.oc-result-name').textContent.replace('(나)', '').trim(),
    meta: e.querySelector('.oc-result-meta').textContent.trim(),
    score: +(e.querySelector('.oc-result-score').textContent.replace(/[^0-9]/g, '')),
  })));
}

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
try {
  const ctxA = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const ctxB = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const errors = [];
  for (const [n, p] of [['A', pageA], ['B', pageB]]) p.on('pageerror', (e) => errors.push(`${n}: ${e.message}`));

  await pageA.goto(URL + '/', { waitUntil: 'domcontentloaded' });
  await pageA.click('.game-tab[data-game="onecard"]');
  await pageA.click('#tabMulti');
  await waitFn(pageA, () => document.getElementById('lobbyScreen').classList.contains('open'));
  await pageA.fill('#lobbyNick', '규현');
  await pageA.click('#btnCreateRoom');
  await pageA.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => /^[A-Z0-9]{6}$/.test(document.getElementById('roomCodeChip').textContent.trim()));
  const code = (await pageA.textContent('#roomCodeChip')).trim();
  ok(/^[A-Z0-9]{6}$/.test(code), `원카드 멀티 방 생성 (${code})`);

  await pageB.goto(`${URL}/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageB, (c) => document.getElementById('roomCodeChip').textContent.trim() === c, code);
  await pageB.fill('#lobbyNick', '은소').catch(() => {});
  await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 2, null, 8000);
  ok(true, '두 명 입장');

  await pageA.click('#btnNext');
  await waitFn(pageA, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 8000);
  await waitFn(pageB, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 8000);
  ok(true, '양쪽 7장 배분 · 라운드 시작');

  // 라운드 끝까지 진행
  const LOOP = +(process.env.LOOP || 700);
  const MSLEEP = +(process.env.MSLEEP || 350);
  let moves = 0, sawBust = false;
  for (let i = 0; i < LOOP; i++) {
    if (await pageA.locator('#ocResultModal.open').count() && await pageB.locator('#ocResultModal.open').count()) break;
    if (await pageA.locator('.seat-badge.fold:has-text("파산")').count()) sawBust = true;
    let acted = false;
    for (const pg of [pageA, pageB]) {
      const r = await ocStep(pg);
      if (['play', 'suit', 'draw', 'take', 'declare', 'catch'].includes(r)) { moves++; acted = true; break; }
    }
    await sleep(acted ? MSLEEP : Math.min(400, MSLEEP));
  }
  ok(!sawBust, '멀티에서도 "파산 탈락" 배지 없음');
  console.log(`     moves=${moves}`);
  ok(await waitFn(pageA, () => !!document.querySelector('#ocResultModal.open'), null, 15000), 'A 화면에 결과 모달 표시');
  ok(await waitFn(pageB, () => !!document.querySelector('#ocResultModal.open'), null, 15000), 'B 화면에 결과 모달 표시');

  const rowsA = await readRows(pageA);
  const rowsB = await readRows(pageB);
  ok(rowsA.length === 2 && rowsB.length === 2, `양쪽 순위표 2명 (${rowsA.length}/${rowsB.length})`);
  ok(JSON.stringify(rowsA) === JSON.stringify(rowsB), '서버 순위가 두 참가자 화면에서 동일');
  ok(rowsA[0].rank === '🥇' && rowsA[1].rank === '🥈', '1위 🥇 · 2위 🥈');
  ok(rowsA[0].score <= rowsA[1].score, `점수 낮은 순 정렬 (${rowsA.map((r) => r.score).join(' <= ')})`);
  const titleA = (await pageA.textContent('#ocResultTitle')).trim();
  const titleB = (await pageB.textContent('#ocResultTitle')).trim();
  ok(titleA === titleB && titleA.includes('1위'), `양쪽 결과 제목 동일 (${titleA})`);
  ok(await pageA.locator('.hero-rank-pill').count() === 1 && await pageB.locator('.hero-rank-pill').count() === 1, '양쪽 내 좌석에 등수 표시');
  await pageA.screenshot({ path: `${SHOTS}/rank_multi_01_A.png` });
  await pageB.screenshot({ path: `${SHOTS}/rank_multi_02_B.png` });

  // 서버 응답 자체에 rankings 배열이 있는지 확인
  const api = await pageA.evaluate(async (c) => {
    const tok = localStorage.getItem('hp_token_' + c);
    const r = await fetch(`/api/room/${c}/state`, { headers: tok ? { 'X-Player-Token': tok } : {} });
    return r.json();
  }, code);
  ok(Array.isArray(api.state.rankings) && api.state.rankings.length === 2, '서버 state에 rankings 배열 포함');
  ok(api.state.players.every((p) => p.rank != null && p.score != null), '서버 state 각 플레이어에 rank/score 포함');
  ok(api.state.rankings.every((r) => typeof r.score === 'number' && typeof r.rank === 'number'), 'rankings 항목에 rank·score 숫자');

  // 다음 판: 모달에서 진행
  await pageA.click('#btnOCResultNext');
  ok(await waitFn(pageA, () => !document.querySelector('#ocResultModal.open'), null, 8000), '다음 판 버튼으로 모달 닫힘');
  ok(await waitFn(pageA, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 10000), 'A 새 라운드 7장');
  ok(await waitFn(pageB, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 10000), 'B 새 라운드 7장');
  await sleep(2500);
  ok(await pageB.locator('#ocResultModal.open').count() === 0, '새 라운드 시작 후 B 화면 모달도 닫힘');

  ok(errors.length === 0, `콘솔 에러 없음 (${errors.join(' | ')})`);
  console.log(`\nALL ${passed} MULTI RANKING E2E CHECKS PASSED`);
} finally {
  await browser.close();
}
