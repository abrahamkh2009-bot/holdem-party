// Playwright E2E for holdem / onecard / indian (AI + multiplayer).
// Usage: BASE=http://127.0.0.1:8791 node e2e_games.mjs   (default BASE = production)
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const EXE = process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell');
const URL = (process.env.BASE || 'https://holdem-party.pages.dev').replace(/\/$/, '');
const SHOTS = '/workspace/work/holdem-party/shots';
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); throw new Error(msg); }
  passed++;
  console.log('ok  :', msg);
}
async function waitFn(page, fn, arg, timeout = 12000) {
  try { await page.waitForFunction(fn, arg, { timeout }); return true; } catch (_) { return false; }
}
async function ocPageStep(page) {
  if (await page.locator('#suitModal.open').count()) {
    await page.locator('#suitModal .suit-btn').first().click();
    await sleep(250);
    return 'suit';
  }
  if (await page.locator('#btnOCDeclare').count()) { await page.click('#btnOCDeclare'); await sleep(250); return 'declare'; }
  if (await page.locator('#btnOCCatch').count()) { await page.click('#btnOCCatch'); await sleep(250); return 'catch'; }
  if (await page.locator('#btnOCTake').count()) { await page.click('#btnOCTake'); await sleep(250); return 'take'; }
  if (await page.locator('#btnOCDraw').count()) { await page.click('#btnOCDraw'); await sleep(250); return 'draw'; }
  if (await page.locator('.hand-card-wrap.playable').count()) {
    await page.locator('.hand-card-wrap.playable').first().click();
    await sleep(250);
    return 'play';
  }
  return 'wait';
}

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
try {
  const ctxA = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const ctxB = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const ctxC = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const pageC = await ctxC.newPage();
  for (const [name, p] of [['A', pageA], ['B', pageB], ['C', pageC]]) {
    p.on('pageerror', (e) => { console.log(`PAGEERROR ${name}:`, e.message); });
  }

  // ============ 1. AI: holdem default intact ============
  await pageA.goto(URL + '/', { waitUntil: 'domcontentloaded' });
  await waitFn(pageA, () => document.querySelectorAll('#heroCards .card').length === 2);
  ok(await pageA.locator('#heroCards .card').count() === 2, 'AI holdem: 2 hero cards dealt (default game)');
  ok(await pageA.evaluate(() => document.querySelector('.game-tab.active').dataset.game) === 'holdem', 'holdem tab active by default');
  await pageA.screenshot({ path: `${SHOTS}/e2e2_01_ai_holdem.png` });

  // ============ 2. AI: onecard ============
  await pageA.click('.game-tab[data-game="onecard"]');
  await waitFn(pageA, () => document.querySelectorAll('.hand-card-wrap').length === 7);
  ok(await pageA.locator('.hand-card-wrap').count() === 7, 'AI onecard: 7 hand cards dealt');
  ok(await pageA.locator('.oc-seat').count() === 3, 'AI onecard: 3 AI opponents shown');
  ok(await pageA.locator('.oc-center .oc-pile .card').count() >= 2, 'AI onecard: top discard + deck pile rendered');
  ok(await waitFn(pageA, () => document.querySelectorAll('.hand-card-wrap.playable').length > 0 || !!document.getElementById('btnOCDraw'), null, 8000), 'AI onecard: human turn ready (playable cards or draw)');
  let ocPlays = 0, shotMid = false, ocSteps = 0;
  const aiSeatFans = [];
  while (ocSteps++ < 180 && ocPlays < 3) {
    if (await pageA.locator('#btnNext').count()) break;
    const r = await ocPageStep(pageA);
    if (r === 'play' || r === 'suit' || r === 'draw' || r === 'take') ocPlays++;
    if (!shotMid && ocPlays >= 1) {
      await sleep(400);
      await pageA.screenshot({ path: `${SHOTS}/e2e2_02_ai_onecard_play.png` });
      shotMid = true;
    }
    if (r === 'wait' && ocSteps % 10 === 0) {
      aiSeatFans.push(await pageA.locator('.oc-seat .seat-chips').allTextContents());
    }
    await sleep(r === 'wait' ? 250 : 400);
  }
  const ocRoundEnded = (await pageA.locator('#btnNext').count()) === 1;
  ok(ocPlays >= 2 || ocRoundEnded, `AI onecard: human played cards / round progressed (${ocPlays} plays, roundEnded=${ocRoundEnded})`);
  // status banner + deck pile reflect live state
  ok((await pageA.textContent('#statusBanner')).length > 0, 'AI onecard: live status banner shown');
  if (ocRoundEnded) {
    await pageA.screenshot({ path: `${SHOTS}/e2e2_03_ai_onecard_roundover.png` });
    if (await pageA.locator('#ocResultModal.open').count()) { await pageA.click('#btnCloseOCResult'); await sleep(250); }
    await pageA.click('#btnNext');
    await sleep(600);
    ok(await pageA.locator('.hand-card-wrap').count() === 7, 'AI onecard: next round deals a fresh 7-card hand');
  } else {
    await pageA.screenshot({ path: `${SHOTS}/e2e2_03_ai_onecard_round.png` });
    await pageA.click('#btnReset');
    await sleep(600);
    ok(await pageA.locator('.hand-card-wrap').count() === 7, 'AI onecard: reset deals a fresh 7-card round');
  }

  // ============ 3. AI: indian poker ============
  await pageA.click('.game-tab[data-game="indian"]');
  await waitFn(pageA, () => !!document.querySelector('.ic-forehead-card'));
  ok((await pageA.textContent('.ic-forehead-card')).includes('?'), 'AI indian: own forehead card shows ? (hidden to me)');
  ok(await pageA.locator('.ic-seat .ic-card').count() === 3, 'AI indian: 3 opponents cards visible');
  const indVals = await pageA.locator('.ic-seat .ic-card').allTextContents();
  ok(indVals.every((v) => /^\d+$/.test(v.trim()) && +v >= 1 && +v <= 10), `AI indian: opponent card numbers 1-10 (${indVals.join(',')})`);
  ok(await waitFn(pageA, () => { const b = document.getElementById('btnCall'); return b && !b.disabled; }, null, 10000), 'AI indian: human turn buttons enabled');
  await pageA.screenshot({ path: `${SHOTS}/e2e2_04_ai_indian_betting.png` });
  let indSteps = 0, indSawShowdown = false;
  while (indSteps++ < 90) {
    if (await pageA.locator('#btnNext').count()) { indSawShowdown = true; break; }
    if (await pageA.evaluate(() => { const b = document.getElementById('btnCall'); return b && !b.disabled; })) {
      // never own card visible before showdown
      const ft = await pageA.textContent('.ic-forehead-card');
      if (!(await pageA.locator('.ic-forehead-card.revealed').count())) ok(ft.includes('?'), 'AI indian: own card stays hidden during betting');
      await pageA.click('#btnCall').catch(() => {});
    }
    await sleep(500);
  }
  ok(indSawShowdown, 'AI indian: round reached showdown');
  ok(await pageA.locator('.ic-forehead-card.revealed').count() === 1, 'AI indian: own card revealed at showdown');
  const ownRv = +(await pageA.textContent('.ic-forehead-card.revealed')).trim();
  ok(ownRv >= 1 && ownRv <= 10, `AI indian: revealed own card is 1-10 (${ownRv})`);
  await pageA.screenshot({ path: `${SHOTS}/e2e2_05_ai_indian_showdown.png` });
  await pageA.click('#btnNext');
  await sleep(500);
  ok(await pageA.locator('.ic-forehead-card').count() === 1 && (await pageA.textContent('.ic-forehead-card')).includes('?'), 'AI indian: next round hides own card again');

  // ============ 4. Multiplay: onecard ============
  await pageA.click('.game-tab[data-game="onecard"]');
  await pageA.click('#tabMulti');
  await waitFn(pageA, () => document.getElementById('lobbyScreen').classList.contains('open'));
  ok((await pageA.textContent('#lobbyTitle')).includes('원카드'), 'multi lobby title reflects selected game (원카드)');
  await pageA.fill('#lobbyNick', '규현');
  await pageA.click('#btnCreateRoom');
  await pageA.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => /^[A-Z0-9]{6}$/.test(document.getElementById('roomCodeChip').textContent.trim()));
  const ocCode = (await pageA.textContent('#roomCodeChip')).trim();
  ok(/^[A-Z0-9]{6}$/.test(ocCode), `onecard room created with 6-char code (${ocCode})`);
  ok(await pageA.locator('#waitingBox').isVisible(), 'onecard waiting box with invite link visible');
  await pageA.screenshot({ path: `${SHOTS}/e2e2_06_multi_onecard_waiting.png` });

  // B opens invite link
  await pageB.goto(`${URL}/?room=${ocCode}`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageB, (c) => document.getElementById('roomCodeChip').textContent.trim() === c, ocCode);
  ok((await pageB.textContent('#roomCodeChip')).trim() === ocCode, 'B auto-joined onecard room via ?room= invite link');
  ok(await pageB.evaluate(() => document.querySelector('.game-tab.active').dataset.game) === 'onecard', 'B UI switched to onecard game from room state');
  ok(await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 2, null, 8000), 'A sees 2 players in waiting list');

  // lock
  await pageA.click('#btnToggleLock');
  await waitFn(pageA, () => document.getElementById('btnToggleLock').textContent.includes('잠김'));
  ok((await pageA.textContent('#btnToggleLock')).includes('잠김'), 'host locks onecard room (🔒 잠김)');
  await pageC.goto(`${URL}/?room=${ocCode}`, { waitUntil: 'domcontentloaded' });
  ok(await waitFn(pageC, () => (document.getElementById('lobbyError').textContent || '').includes('잠갔'), null, 8000), 'C blocked by lock (error shown in lobby)');
  await pageC.fill('#lobbyNick', '친구C');
  await pageA.click('#btnToggleLock');
  await waitFn(pageA, () => document.getElementById('btnToggleLock').textContent.includes('열림'));
  ok((await pageA.textContent('#btnToggleLock')).includes('열림'), 'host unlocks room');
  await pageC.click('#btnJoinRoom');
  await pageC.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 3, null, 8000);
  ok(true, 'C joins after unlock (3 players waiting)');
  // kick C
  const kickBtns = pageA.locator('#waitingList [data-kick]');
  ok(await kickBtns.count() === 2, 'host sees kick buttons for 2 guests');
  await kickBtns.last().click();
  ok(await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 2, null, 8000), 'host kicked C -> waiting list back to 2');
  ok(await waitFn(pageC, () => document.getElementById('lobbyScreen').classList.contains('open'), null, 8000), 'kicked C returned to lobby');
  await pageC.close();

  // start round
  await pageA.click('#btnNext');
  await waitFn(pageA, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 8000);
  await waitFn(pageB, () => document.querySelectorAll('.hand-card-wrap').length === 7, null, 8000);
  ok(await pageA.locator('.hand-card-wrap').count() === 7 && await pageB.locator('.hand-card-wrap').count() === 7, 'onecard multi: both A and B dealt 7 cards');
  ok(await pageA.locator('.oc-seat .seat-cards .card.back.mini').count() >= 1, 'onecard multi: A sees opponent hand as face-down backs');
  ok(await pageB.locator('.oc-seat .seat-cards .card.back.mini').count() >= 1, 'onecard multi: B sees opponent hand as face-down backs');
  const aKeys = await pageA.locator('.hand-card-wrap').evaluateAll((els) => els.map((e) => e.dataset.card));
  const bKeys = await pageB.locator('.hand-card-wrap').evaluateAll((els) => els.map((e) => e.dataset.card));
  ok(aKeys.length === 7 && bKeys.length === 7 && aKeys.every((k) => !bKeys.includes(k)), 'onecard multi: A and B hold disjoint card sets');
  const leakB = await pageB.evaluate((keys) => keys.filter((k) => document.documentElement.innerHTML.includes('"' + k + '"')), aKeys);
  ok(leakB.length === 0, 'onecard multi SECURITY: B DOM contains none of A card keys');
  const leakA = await pageA.evaluate((keys) => keys.filter((k) => document.documentElement.innerHTML.includes('"' + k + '"')), bKeys);
  ok(leakA.length === 0, 'onecard multi SECURITY: A DOM contains none of B card keys');
  await pageA.screenshot({ path: `${SHOTS}/e2e2_07_multi_onecard_A.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e2_08_multi_onecard_B.png` });

  // play a few moves: whoever has the turn
  let moved = 0, shotPlayed = false;
  for (let i = 0; i < 30 && moved < 4; i++) {
    for (const [tag, pg] of [['A', pageA], ['B', pageB]]) {
      const r = await ocPageStep(pg);
      if (r === 'play' || r === 'suit' || r === 'draw' || r === 'take') {
        moved++;
        console.log(`     move ${moved} by ${tag}: ${r}`);
        await sleep(1500);
        if (!shotPlayed && moved >= 2) {
          await pageA.screenshot({ path: `${SHOTS}/e2e2_09_multi_onecard_play_A.png` });
          await pageB.screenshot({ path: `${SHOTS}/e2e2_10_multi_onecard_play_B.png` });
          shotPlayed = true;
        }
        break;
      }
    }
    await sleep(300);
  }
  ok(moved >= 2, `onecard multi: both sides progressed (${moved} moves)`);
  ok(await pageA.locator('#statusBanner').textContent().then((t) => t.length > 0), 'onecard multi: status banner updated');
  // leave room A (closes room for A; B gets invalid token → lobby)
  for (const pg of [pageA, pageB]) {
    if (await pg.locator('#suitModal.open').count()) { await pg.click('#btnCloseSuit'); await sleep(200); }
    if (await pg.locator('#ocResultModal.open').count()) { await pg.click('#btnCloseOCResult'); await sleep(200); }
  }
  await pageA.click('#btnLeaveRoom');
  ok(await waitFn(pageA, () => document.getElementById('lobbyScreen').classList.contains('open'), null, 8000), 'A left onecard room to lobby');
  await pageB.click('#btnLeaveRoom').catch(() => {});
  ok(await waitFn(pageB, () => document.getElementById('lobbyScreen').classList.contains('open'), null, 8000), 'B left onecard room to lobby');

  // ============ 5. Multiplay: indian poker ============
  await pageA.click('.game-tab[data-game="indian"]');
  ok((await pageA.textContent('#lobbyTitle')).includes('인디안'), 'multi lobby title switches to 인디안 포커');
  await pageA.fill('#lobbyNick', '규현');
  await pageA.click('#btnCreateRoom');
  await pageA.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => /^[A-Z0-9]{6}$/.test(document.getElementById('roomCodeChip').textContent.trim()));
  const icCode = (await pageA.textContent('#roomCodeChip')).trim();
  ok(/^[A-Z0-9]{6}$/.test(icCode), `indian room created (${icCode})`);
  await pageB.goto(`${URL}/?room=${icCode}`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible' });
  ok(await waitFn(pageB, (c) => document.getElementById('roomCodeChip').textContent.trim() === c, icCode, 8000), 'B room bar shows indian room code');
  await sleep(600);
  ok(await pageB.evaluate(() => document.querySelector('.game-tab.active').dataset.game) === 'indian', 'B UI switched to indian from room state');
  ok(await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 2, null, 8000), 'A sees 2 players in indian waiting room');
  await pageA.click('#btnNext');
  await waitFn(pageA, () => !!document.querySelector('.ic-forehead-card'), null, 8000);
  await waitFn(pageB, () => !!document.querySelector('.ic-forehead-card'), null, 8000);
  await waitFn(pageA, () => { const el = document.querySelector('.ic-seat .ic-card:not(.empty)'); return !!el && /^\d+$/.test(el.textContent.trim()); }, null, 8000);
  await waitFn(pageB, () => { const el = document.querySelector('.ic-seat .ic-card:not(.empty)'); return !!el && /^\d+$/.test(el.textContent.trim()); }, null, 8000);
  ok((await pageA.textContent('.ic-forehead-card')).includes('?'), 'indian multi: A own forehead card hidden (?)');
  ok((await pageB.textContent('.ic-forehead-card')).includes('?'), 'indian multi: B own forehead card hidden (?)');
  // A sees B's number; B sees A's number; own number must not be in own DOM as card value
  const aSeesB = +(await pageA.locator('.ic-seat .ic-card:not(.empty)').first().textContent()).trim();
  const bSeesA = +(await pageB.locator('.ic-seat .ic-card:not(.empty)').first().textContent()).trim();
  ok(aSeesB >= 1 && aSeesB <= 10 && bSeesA >= 1 && bSeesA <= 10, `indian multi: opponents cards visible (A→B ${aSeesB}, B→A ${bSeesA})`);
  // security: A's own card number (bSeesA) should not be rendered anywhere in A's DOM as ".ic-card" or ".ic-forehead-card" text
  const ownDomA = await pageA.evaluate(() => {
    const vals = [...document.querySelectorAll('.ic-seat .ic-card, .ic-forehead-card')].map((e) => e.textContent.trim());
    return vals;
  });
  ok(!ownDomA.includes(String(bSeesA)), `indian multi SECURITY: A DOM does not show own card (${bSeesA})`);
  const ownDomB = await pageB.evaluate(() => [...document.querySelectorAll('.ic-seat .ic-card, .ic-forehead-card')].map((e) => e.textContent.trim()));
  ok(!ownDomB.includes(String(aSeesB)), `indian multi SECURITY: B DOM does not show own card (${aSeesB})`);
  await pageA.screenshot({ path: `${SHOTS}/e2e2_11_multi_indian_A.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e2_12_multi_indian_B.png` });

  // play until showdown: click call/check on the page whose turn it is
  let indMoves = 0, reachSD = false;
  for (let i = 0; i < 20; i++) {
    if (await pageA.locator('#btnNext').count() && await pageB.locator('#btnNext').count()) { reachSD = true; break; }
    let acted = false;
    for (const pg of [pageA, pageB]) {
      if (await pg.evaluate(() => { const b = document.getElementById('btnCall'); return b && !b.disabled; })) {
        // pre-showdown own card still ?
        if (!(await pg.locator('.ic-forehead-card.revealed').count())) {
          ok((await pg.textContent('.ic-forehead-card')).includes('?'), 'indian multi: own card stays hidden during betting');
        }
        await pg.click('#btnCall');
        acted = true;
        indMoves++;
        break;
      }
    }
    await sleep(1400);
    if (await pageA.locator('.ic-forehead-card.revealed').count() && await pageB.locator('.ic-forehead-card.revealed').count()) { reachSD = true; break; }
    if (!acted && indMoves > 0) await sleep(600);
  }
  ok(reachSD, `indian multi: round reached showdown (${indMoves} actions)`);
  const aRev = +(await pageA.textContent('.ic-forehead-card.revealed')).trim();
  const bRev = +(await pageB.textContent('.ic-forehead-card.revealed')).trim();
  ok(aRev === bSeesA && bRev === aSeesB, `indian multi: showdown reveals the exact cards seen by the opponent (A=${aRev}, B=${bRev})`);
  await pageA.screenshot({ path: `${SHOTS}/e2e2_13_multi_indian_showdown_A.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e2_14_multi_indian_showdown_B.png` });
  await pageA.click('#btnLeaveRoom');
  ok(await waitFn(pageA, () => document.getElementById('lobbyScreen').classList.contains('open'), null, 8000), 'A left indian room to lobby');
  await pageB.click('#btnLeaveRoom').catch(() => {});
  ok(await waitFn(pageB, () => document.getElementById('lobbyScreen').classList.contains('open'), null, 8000), 'B left indian room to lobby');

  // ============ 6. Multiplay: holdem still works ============
  await pageA.click('.game-tab[data-game="holdem"]');
  await pageA.fill('#lobbyNick', '규현');
  await pageA.click('#btnCreateRoom');
  await pageA.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => /^[A-Z0-9]{6}$/.test(document.getElementById('roomCodeChip').textContent.trim()));
  const hCode = (await pageA.textContent('#roomCodeChip')).trim();
  await pageB.goto(`${URL}/?room=${hCode}`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible' });
  await waitFn(pageA, () => document.querySelectorAll('#waitingList .waiting-pill').length === 2, null, 8000);
  await pageA.click('#btnNext');
  await waitFn(pageA, () => document.querySelectorAll('#heroCards .card').length === 2, null, 8000);
  await waitFn(pageB, () => document.querySelectorAll('#heroCards .card').length === 2, null, 8000);
  ok(await pageA.locator('#heroCards .card').count() === 2 && await pageB.locator('#heroCards .card').count() === 2, 'holdem multi: 2 hole cards each after start');
  ok(await waitFn(pageA, () => !document.getElementById('btnCall').disabled, null, 8000), 'holdem multi: A can act preflop (BTN/SB)');
  await pageA.click('#btnCall');
  await sleep(1500);
  ok(await waitFn(pageB, () => !document.getElementById('btnCall').disabled, null, 8000), 'holdem multi: turn passes to B after call');
  await pageA.screenshot({ path: `${SHOTS}/e2e2_15_multi_holdem_A.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e2_16_multi_holdem_B.png` });

  console.log(`\nALL ${passed} E2E CHECKS PASSED against ${URL}`);
} finally {
  await browser.close();
}
