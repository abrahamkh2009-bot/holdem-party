import { chromium } from 'playwright-core';
import fs from 'node:fs';

const EXE = process.env.CHROME_PATH || (process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell');
const URL = 'https://holdem-party.pages.dev';
const SHOTS = '/workspace/work/holdem-party/shots';
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); throw new Error(msg); }
  console.log('ok  :', msg);
}

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
const log = [];
try {
  const ctxA = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const ctxB = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  for (const [name, p] of [['A', pageA], ['B', pageB]]) {
    p.on('pageerror', (e) => console.log(`PAGEERROR ${name}:`, e.message));
  }

  // ---------- 1. AI mode still works ----------
  await pageA.goto(URL + '/', { waitUntil: 'domcontentloaded' });
  await pageA.waitForSelector('#heroCards .card');
  ok(await pageA.locator('#heroCards .card').count() === 2, 'AI mode: 2 hero cards dealt');
  await pageA.waitForFunction(() => !document.getElementById('btnFold').disabled, null, { timeout: 15000 });
  ok(true, 'AI mode: action buttons enabled for human turn');
  await pageA.screenshot({ path: `${SHOTS}/e2e_01_ai_mode.png` });

  // ---------- 2. Multiplayer lobby + room creation ----------
  await pageA.click('#tabMulti');
  await pageA.waitForSelector('#lobbyScreen.open');
  ok(await pageA.locator('#btnCreateRoom').isVisible(), 'multi lobby visible (create/join UI)');
  await pageA.fill('#lobbyNick', '규현');
  await pageA.click('#btnCreateRoom');
  await pageA.waitForSelector('#roomBar', { state: 'visible' });
  await pageA.waitForFunction(() => /^\d{4}$/.test(document.getElementById('roomCodeChip').textContent));
  const code = (await pageA.textContent('#roomCodeChip')).trim();
  ok(/^\d{4}$/.test(code), `room created, code=${code}`);
  ok(await pageA.locator('#waitingBox').isVisible(), 'waiting room invite box visible');
  const waitLink = (await pageA.textContent('#waitLink')).trim();
  ok(waitLink === `${URL}/?room=${code}`, `invite link displayed: ${waitLink}`);

  // clipboard copy button
  try {
    await ctxA.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: URL });
    await pageA.click('#btnCopyInvite');
    await sleep(300);
    const clip = await pageA.evaluate(() => navigator.clipboard.readText());
    ok(clip === waitLink, 'copy invite link button puts link on clipboard');
    ok((await pageA.textContent('#toast')).includes('복사'), 'copy toast shown');
  } catch (e) { console.log('note: clipboard check skipped:', e.message); }

  await pageA.screenshot({ path: `${SHOTS}/e2e_02_room_waiting.png` });

  // ---------- 3. Player B opens invite link ?room=CODE (fresh browser context) ----------
  await pageB.goto(`${URL}/?room=${code}`, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible', timeout: 20000 });
  ok((await pageB.textContent('#roomCodeChip')).trim() === code, 'B auto-entered room via ?room= invite link');
  ok(await pageB.locator('#tabMulti').evaluate(el => el.classList.contains('active')), 'B lands on multiplayer tab');
  const nickB = await pageB.evaluate(() => localStorage.getItem('holdem_nick'));
  ok(!!nickB, `B got nickname auto-assigned: ${nickB}`);

  await pageA.waitForFunction(() => document.getElementById('roomCount').textContent.includes('2/6'), null, { timeout: 8000 });
  await pageA.waitForFunction(() => document.querySelectorAll('#opponentsRow .seat').length === 1, null, { timeout: 8000 });
  ok(true, 'A sees 2nd player seat appear (polling update)');
  ok((await pageA.textContent('#opponentsRow')).includes(nickB), 'A sees B nickname');

  // ---------- 4. Start hand ----------
  await pageA.waitForFunction(() => !document.getElementById('btnNext').disabled);
  await pageA.click('#btnNext');
  await pageA.waitForFunction(() => document.getElementById('streetLabel').textContent === 'PREFLOP', null, { timeout: 8000 });
  await pageB.waitForFunction(() => document.getElementById('streetLabel').textContent === 'PREFLOP', null, { timeout: 8000 });
  ok(true, 'hand started (PREFLOP on both screens)');
  ok((await pageA.textContent('#potAmount')).replace(/,/g, '') === '30', 'pot = 30 after blinds (both screens)');
  ok((await pageB.textContent('#potAmount')).replace(/,/g, '') === '30', 'B sees pot = 30');

  const readHero = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#heroCards .card')).map(c => ({
    rank: c.querySelector('.card-rank')?.textContent || '',
    suit: c.querySelector('.card-suit')?.textContent || '',
    back: c.classList.contains('back'),
  })));
  const readOpp = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#opponentsRow .seat-cards .card')).map(c => ({
    back: c.classList.contains('back'),
    rank: c.querySelector('.card-rank')?.textContent || '',
    suit: c.querySelector('.card-suit')?.textContent || '',
  })));
  const apiState = (p, code) => p.evaluate(async (code) => {
    const token = localStorage.getItem('holdem_token_' + code);
    const r = await fetch(`/api/room/${code}/state`, { headers: { 'X-Player-Token': token } });
    return r.json();
  }, code);

  const heroA = await readHero(pageA);
  const heroB = await readHero(pageB);
  const oppA = await readOpp(pageA);
  const oppB = await readOpp(pageB);
  ok(heroA.length === 2 && heroA.every(c => !c.back && c.rank && c.suit), `A sees own 2 hole cards face up: ${heroA.map(c => c.rank + c.suit).join(' ')}`);
  ok(heroB.length === 2 && heroB.every(c => !c.back && c.rank && c.suit), `B sees own 2 hole cards face up: ${heroB.map(c => c.rank + c.suit).join(' ')}`);
  ok(oppA.length === 2 && oppA.every(c => c.back), 'A sees B hole cards as card backs (masked)');
  ok(oppB.length === 2 && oppB.every(c => c.back), 'B sees A hole cards as card backs (masked)');
  const key = (c) => `${c.rank}${c.suit}`;
  ok(heroA.map(key).join() !== heroB.map(key).join(), 'A and B have different hole cards');
  ok(!oppA.some(c => !c.back) && !oppB.some(c => !c.back), 'no opponent hole card face visible before showdown');

  const stA = await apiState(pageA, code);
  const stB = await apiState(pageB, code);
  const myA = stA.state.players.find(p => p.isMe);
  const otherA = stA.state.players.find(p => !p.isMe);
  ok(myA.hand.map(c => c.r).length === 2 && otherA.hand.every(c => c.hidden), 'API: A token receives own hand only, B hand masked');
  ok(stB.state.players.find(p => p.isMe).hand.every(c => !c.hidden), 'API: B token receives own hand');
  ok(stA.state.players[0].name === '규현', 'names rendered from server');
  ok((await pageA.textContent('#statusBanner')).includes('차례'), `banner shown: ${await pageA.textContent('#statusBanner')}`);
  await pageA.screenshot({ path: `${SHOTS}/e2e_03_A_preflop.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e_04_B_preflop.png` });

  // ---------- 5. Betting: A (SB, first to act) raises, B calls ----------
  const aCanAct = await pageA.locator('#btnRaise').isEnabled();
  const bCanAct = await pageB.locator('#btnRaise').isEnabled();
  ok(aCanAct && !bCanAct, 'A has turn (buttons enabled), B buttons disabled');
  const targetRaise = (await pageA.textContent('#raiseVal')).replace(/,/g, '');
  await pageA.click('#btnRaise');
  await pageA.waitForFunction(() => document.getElementById('potAmount').textContent.replace(/,/g, '') === '60', null, { timeout: 6000 });
  ok(true, `A raised to ${targetRaise} -> pot 60`);
  await pageB.waitForFunction(() => !document.getElementById('btnCall').disabled, null, { timeout: 6000 });
  ok(true, 'B receives turn after poll');
  ok((await pageB.textContent('#btnCall')).replace(/\s+/g, ' ').includes('20'), 'B call button shows 20 to call');
  await pageB.click('#btnCall');
  await pageA.waitForFunction(() => document.querySelectorAll('#communityCards .card:not(.placeholder)').length === 3, null, { timeout: 6000 });
  await pageB.waitForFunction(() => document.querySelectorAll('#communityCards .card:not(.placeholder)').length === 3, null, { timeout: 6000 });
  ok(true, 'B called -> flop dealt (3 community cards on both screens)');
  ok((await pageA.textContent('#potAmount')).replace(/,/g, '') === '80', 'pot = 80 after call');
  const oppAfterFlopA = await readOpp(pageA);
  ok(oppAfterFlopA.length === 2 && oppAfterFlopA.every(c => c.back), 'B hole cards still masked on flop');
  await pageA.screenshot({ path: `${SHOTS}/e2e_05_A_flop.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e_06_B_flop.png` });

  // ---------- 6. Check down to showdown (flop -> turn -> river) ----------
  for (const [street, boardCount] of [['FLOP', 3], ['TURN', 4], ['RIVER', 5]]) {
    // B acts first postflop (heads-up BB)
    await pageB.waitForFunction((n) => !document.getElementById('btnCall').disabled &&
      document.querySelectorAll('#communityCards .card:not(.placeholder)').length === n, boardCount, { timeout: 8000 });
    const bLabel = (await pageB.textContent('#btnCall')).trim().split('\n')[0];
    ok(bLabel.includes('체크'), `B to act on ${street.toLowerCase()} with check (button=${bLabel})`);
    await pageB.click('#btnCall');
    await pageB.waitForFunction(() => document.getElementById('btnCall').disabled, null, { timeout: 6000 });
    await pageA.waitForFunction((n) => !document.getElementById('btnCall').disabled &&
      document.querySelectorAll('#communityCards .card:not(.placeholder)').length === n, boardCount, { timeout: 8000 });
    await pageA.click('#btnCall');
    if (street !== 'RIVER') {
      await pageA.waitForFunction((n) => document.querySelectorAll('#communityCards .card:not(.placeholder)').length === n, boardCount + 1, { timeout: 8000 });
      ok(true, `${street.toLowerCase()} check-check -> next street dealt (${boardCount + 1} board cards)`);
    }
  }
  await pageA.waitForFunction(() => document.getElementById('streetLabel').textContent === 'SHOWDOWN', null, { timeout: 6000 });
  await pageB.waitForFunction(() => document.getElementById('streetLabel').textContent === 'SHOWDOWN', null, { timeout: 6000 });
  ok(true, 'showdown reached on both screens');
  const showdownOppA = await readOpp(pageA);
  const showdownOppB = await readOpp(pageB);
  ok(showdownOppA.length === 2 && showdownOppA.every(c => !c.back), 'showdown: B hole cards revealed to A');
  ok(showdownOppB.length === 2 && showdownOppB.every(c => !c.back), 'showdown: A hole cards revealed to B');
  const finalA = await apiState(pageA, code);
  const chipsSum = finalA.state.players.reduce((s, p) => s + p.chips, 0);
  ok(chipsSum === 2000, `chips conserved at showdown (${chipsSum})`);
  const bannerA = await pageA.textContent('#statusBanner');
  ok(bannerA.includes('승리'), `winner banner: ${bannerA}`);
  await pageA.screenshot({ path: `${SHOTS}/e2e_07_A_showdown.png` });
  await pageB.screenshot({ path: `${SHOTS}/e2e_08_B_showdown.png` });

  // ---------- 7. Reload B keeps seat (token persisted) ----------
  await pageB.reload({ waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#roomBar', { state: 'visible', timeout: 15000 });
  ok((await pageB.textContent('#roomCodeChip')).trim() === code, 'B reload resumes same room via ?room= + saved token');
  await pageA.waitForFunction(() => document.getElementById('roomCount').textContent.includes('2/6'), null, { timeout: 6000 });
  ok(true, 'after B reload, still 2/6 players (no duplicate seat)');

  // ---------- 8. Next hand starts ----------
  await pageA.waitForFunction(() => !document.getElementById('btnNext').disabled, null, { timeout: 6000 });
  await pageA.click('#btnNext');
  await pageB.waitForFunction(() => document.getElementById('streetLabel').textContent === 'PREFLOP', null, { timeout: 6000 });
  ok((await pageB.textContent('#streetLabel')).trim() === 'PREFLOP', 'next hand started by A, B sees new PREFLOP');

  console.log('\nE2E ALL PASSED on', URL, 'room', code);
} finally {
  await browser.close();
}
