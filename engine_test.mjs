// Unit tests for the shared rules engine (run: node engine_test.mjs)
import * as EG from './functions/_lib/engine.js';

let pass = 0;
function ok(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); process.exit(1); }
  pass++;
  console.log('ok  :', msg);
}
function rngFrom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function mkOC(n, seed) {
  const st = {
    game: 'onecard', street: 'lobby', roundCount: 0, direction: 1, chosenSuit: null,
    pendingAttack: 0, attackLevel: 0, oneCardPending: null, oneCardAt: 0,
    deck: [], discard: [], winners: [], currentTurn: null, dealerId: null, banner: '',
    players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, hand: [], out: false, declared: false, badge: '', badgeType: '' })),
  };
  EG.ocStartRound(st, rngFrom(seed));
  return st;
}

// ---------- One Card ----------
const deck = EG.ocDeck();
ok(deck.length === 54, 'onecard deck = 52 + 2 jokers');
ok(deck.filter(c => c.s === 'jb').length === 1 && deck.filter(c => c.s === 'jc').length === 1, 'black & color jokers exist');
ok(new Set(deck.map(EG.ocCardKey)).size === 54, 'all cards unique');
ok(EG.ocAttack({ r: 2, s: 'h' }) === 2 && EG.ocAttack({ r: 14, s: 'h' }) === 3 && EG.ocAttack({ r: 14, s: 's' }) === 5, 'attack: 2=+2, A=+3, ♠A=+5');
ok(EG.ocAttack({ r: 15, s: 'jb' }) === 5 && EG.ocAttack({ r: 16, s: 'jc' }) === 7, 'attack: jokers +5 / +7');
ok(EG.ocAttack({ r: 7, s: 's' }) === 0, 'normal card no attack');

{
  const st = mkOC(4, 1);
  ok(st.players.every(p => p.hand.length === 7), '4 players get 7 cards each');
  ok(st.deck.length === 54 - 28 - 1 && st.discard.length === 1, 'deck 25 + top discard 1');
  const st5 = mkOC(5, 2);
  ok(st5.players.every(p => p.hand.length === 5), '5 players get 5 cards each');
  const st6 = mkOC(6, 3);
  ok(st6.players.every(p => p.hand.length === 5), '6 players get 5 cards each');
  ok(st.currentTurn === st.players[0].id, 'starter is first player of round');
}

// controlled state helper
function ctrlOC(hands, top, extra = {}) {
  return {
    game: 'onecard', street: 'playing', roundCount: 1, direction: 1, chosenSuit: null,
    pendingAttack: 0, attackLevel: 0, oneCardPending: null, oneCardAt: 0,
    deck: extra.deck || [{ r: 5, s: 'h' }, { r: 6, s: 'h' }, { r: 8, s: 'h' }, { r: 9, s: 'h' }, { r: 10, s: 'h' }],
    discard: [top], winners: [], currentTurn: 'p0', dealerId: 'p0', banner: '',
    players: hands.map((h, i) => ({ id: 'p' + i, name: 'P' + i, hand: h, out: false, declared: false, badge: '', badgeType: '' })),
    ...extra,
  };
}
{
  // same suit / same rank play
  const st = ctrlOC([[{ r: 5, s: 's' }, { r: 9, s: 'h' }], [{ r: 3, s: 's' }], [{ r: 4, s: 'd' }]], { r: 5, s: 'h' });
  ok(EG.ocIsPlayable(st, { r: 5, s: 's' }) && EG.ocIsPlayable(st, { r: 9, s: 'h' }), 'match by suit or rank');
  ok(!EG.ocIsPlayable(st, { r: 9, s: 's' }), 'unmatched card not playable');
  let r = EG.ocPlay(st, 'p1', '3_s'); // out of turn
  ok(r.error === 'NOT_YOUR_TURN', 'out of turn rejected');
  r = EG.ocPlay(st, 'p0', '9_s'); // not in hand
  ok(r.error === 'NO_CARD', 'card not in hand rejected');
  r = EG.ocPlay(st, 'p0', '9_h');
  ok(r.ok && st.currentTurn === 'p1', 'play passes turn to next');
  ok(EG.ocCardKey(st.discard[st.discard.length - 1]) === '9_h', 'played card becomes top discard');
}
{
  // attack +2, defend with 2 stacking, take draws total
  const st = ctrlOC([
    [{ r: 2, s: 's' }, { r: 5, s: 'h' }],
    [{ r: 2, s: 'd' }, { r: 2, s: 'c' }, { r: 7, s: 'h' }],
    [{ r: 4, s: 's' }],
  ], { r: 2, s: 'h' }, { deck: Array.from({ length: 10 }, () => ({ r: 9, s: 'c' })) });
  ok(EG.ocPlay(st, 'p0', '2_s').ok, 'p0 plays 2 (+2 attack)');
  ok(st.pendingAttack === 2 && st.attackLevel === 2, 'pending attack = 2');
  ok(EG.ocIsPlayable(st, { r: 2, s: 'd' }) && !EG.ocIsPlayable(st, { r: 7, s: 'h' }), 'under attack only attack cards >= level playable');
  ok(EG.ocPlay(st, 'p1', '2_d').ok, 'p1 defends with 2 (stack)');
  ok(st.pendingAttack === 4 && st.currentTurn === 'p2', 'pending accumulates to 4');
  ok(EG.ocPlay(st, 'p2', '4_s').error === 'NOT_PLAYABLE', 'non-attack card cannot defend');
  const before = st.players[2].hand.length;
  ok(EG.ocTake(st, 'p2').ok, 'p2 takes attack');
  ok(st.players[2].hand.length === before + 4 && st.pendingAttack === 0, 'took 4 cards & attack cleared');
  ok(st.currentTurn === 'p0', 'turn passes after take');
}
{
  // ♠A +5, color joker +7, black joker +5
  const st = ctrlOC([[{ r: 14, s: 's' }, { r: 3, s: 'd' }], [{ r: 16, s: 'jc' }, { r: 3, s: 'c' }], [{ r: 2, s: 'h' }]], { r: 14, s: 's' });
  ok(EG.ocPlay(st, 'p0', '14_s').ok && st.pendingAttack === 5 && st.attackLevel === 5, '♠A = +5 attack');
  ok(EG.ocIsPlayable(st, { r: 16, s: 'jc' }) && !EG.ocIsPlayable(st, { r: 14, s: 'h' }), 'color joker (7) can defend ♠A(5); ♥A(3) cannot');
  ok(EG.ocPlay(st, 'p1', '16_jc').ok && st.pendingAttack === 12 && st.attackLevel === 7, 'stack joker: pending 5+7=12, level 7');
  const st2 = ctrlOC([[{ r: 15, s: 'jb' }, { r: 3, s: 'd' }], [{ r: 4, s: 'h' }]], { r: 4, s: 'h' });
  ok(EG.ocPlay(st2, 'p0', '15_jb').ok && st2.pendingAttack === 5 && st2.attackLevel === 5, 'black joker = +5 and wild playable');
}
{
  // 7 suit choice requires suit & restricts next
  const st = ctrlOC([[{ r: 7, s: 's' }, { r: 3, s: 'd' }], [{ r: 10, s: 'h' }, { r: 10, s: 'd' }]], { r: 7, s: 's' });
  ok(EG.ocPlay(st, 'p0', '7_s').error === 'NEED_SUIT', '7 without suit rejected');
  ok(EG.ocPlay(st, 'p0', '7_s', 'd').ok && st.chosenSuit === 'd', '7 with chosen suit d');
  ok(EG.ocIsPlayable(st, { r: 10, s: 'd' }) && !EG.ocIsPlayable(st, { r: 10, s: 'h' }), 'chosen suit restricts next player');
  const st2 = ctrlOC([[{ r: 7, s: 's' }, { r: 7, s: 'd' }], [{ r: 3, s: 'h' }]], { r: 7, s: 's' });
  ok(EG.ocPlay(st2, 'p0', '7_s', 'c').ok && EG.ocIsPlayable(st2, { r: 7, s: 'd' }), 'another 7 playable on chosen suit');
}
{
  // J skip, Q reverse, K extra, 2-player Q
  const stJ = ctrlOC([[{ r: 11, s: 'h' }, { r: 2, s: 'h' }], [{ r: 3, s: 'h' }], [{ r: 4, s: 'h' }]], { r: 11, s: 'c' });
  ok(EG.ocPlay(stJ, 'p0', '11_h').ok && stJ.currentTurn === 'p2', 'J jumps over p1');
  const stK = ctrlOC([[{ r: 13, s: 'h' }, { r: 2, s: 'h' }], [{ r: 3, s: 'h' }]], { r: 13, s: 'c' });
  ok(EG.ocPlay(stK, 'p0', '13_h').ok && stK.currentTurn === 'p0', 'K lets same player go again');
  const stQ = ctrlOC([[{ r: 12, s: 'h' }, { r: 2, s: 'h' }], [{ r: 3, s: 'h' }], [{ r: 4, s: 'h' }]], { r: 12, s: 'c' });
  ok(EG.ocPlay(stQ, 'p0', '12_h').ok && stQ.direction === -1 && stQ.currentTurn === 'p2', 'Q reverses direction (next is p2)');
  const stQ2 = ctrlOC([[{ r: 12, s: 'h' }, { r: 2, s: 'h' }], [{ r: 3, s: 'h' }]], { r: 12, s: 'c' });
  ok(EG.ocPlay(stQ2, 'p0', '12_h').ok && stQ2.direction === -1 && stQ2.currentTurn === 'p0', '2-player Q acts as skip');
}
{
  // one card declare / catch penalty / undeclared
  const st = ctrlOC([[{ r: 3, s: 'h' }, { r: 5, s: 'h' }], [{ r: 4, s: 'h' }, { r: 6, s: 'h' }]], { r: 3, s: 'c' }, { deck: [{ r: 9, s: 'd' }, { r: 9, s: 'c' }] });
  ok(EG.ocPlay(st, 'p0', '3_h').ok && st.players[0].hand.length === 1 && st.oneCardPending === 'p0', 'hand of 1 sets oneCardPending');
  ok(EG.ocDeclare(st, 'p0').ok && st.oneCardPending === null && st.players[0].declared, 'declare clears pending');
  // catch case
  const st2 = ctrlOC([[{ r: 3, s: 'h' }, { r: 5, s: 'h' }], [{ r: 4, s: 'h' }, { r: 6, s: 'h' }]], { r: 3, s: 'c' }, { deck: [{ r: 9, s: 'd' }] });
  EG.ocPlay(st2, 'p0', '3_h');
  ok(EG.ocCatch(st2, 'p0').error === 'SELF_CATCH', 'cannot catch self');
  ok(EG.ocCatch(st2, 'p1').ok && st2.players[0].hand.length === 2 && st2.oneCardPending === null, 'catch gives +1 penalty card');
  // winning by emptying hand
  const st3 = ctrlOC([[{ r: 3, s: 'h' }], [{ r: 4, s: 'h' }]], { r: 3, s: 'c' });
  ok(EG.ocPlay(st3, 'p0', '3_h').ok && st3.street === 'roundover' && st3.winners[0] === 'p0', 'emptying hand wins round');
}
{
  // bust at 16 cards
  const many = Array.from({ length: 15 }, () => ({ r: 9, s: 'c' }));
  const st = ctrlOC([[{ r: 2, s: 'h' }, { r: 5, s: 'h' }], many], { r: 2, s: 'c' }, { deck: Array.from({ length: 10 }, () => ({ r: 8, s: 'd' })) });
  // give p0 a 2 to attack p1 (p1 has 15 → takes 2 → 17 → out → p0 wins)
  ok(EG.ocPlay(st, 'p0', '2_h').ok && st.currentTurn === 'p1', 'attack on 15-card player');
  ok(EG.ocTake(st, 'p1').ok && st.players[1].out === true && st.street === 'roundover' && st.winners[0] === 'p0', '16+ cards busts and other player wins');
}
{
  // draw one when no playable card, deck reshuffle when empty
  const st = ctrlOC([[{ r: 9, s: 's' }], [{ r: 8, s: 'd' }]], { r: 5, s: 'h' }, { deck: [], discard: [{ r: 2, s: 'c' }, { r: 4, s: 'd' }, { r: 6, s: 'c' }] });
  // top discard is last element = 6_c; p0 has 9_s -> not playable -> draw one
  ok(!EG.ocIsPlayable(st, { r: 9, s: 's' }), 'no playable card case');
  const r = EG.ocDrawOne(st, 'p0');
  ok(r.ok && st.players[0].hand.length === 2, 'draw one adds a card');
  ok(st.discard.length === 1 && st.discard[0].r === 6 && st.deck.length > 0, 'discard pile reshuffled into deck on depletion (top kept)');
  // AI sanity: always returns valid action
  for (let seed = 1; seed <= 40; seed++) {
    const s2 = mkOC(3, seed);
    let guard = 0;
    while (s2.street === 'playing' && guard++ < 2000) {
      const cur = s2.players.find(p => p.id === s2.currentTurn);
      const act = EG.ocAiChoose(s2, cur.id, rngFrom(seed * 100 + guard));
      let res;
      if (act.type === 'play') { res = EG.ocPlay(s2, cur.id, act.cardId, act.suit, rngFrom(seed + guard)); if (res.error) { console.error('AI illegal play', act, res, cur.hand, s2.discard); process.exit(1); } }
      else if (act.type === 'take') res = EG.ocTake(s2, cur.id, rngFrom(seed + guard));
      else res = EG.ocDrawOne(s2, cur.id, rngFrom(seed + guard));
      if (res.error) { console.error('AI action error', act, res); process.exit(1); }
      const after = s2.players.find(p => p.id === cur.id);
      if (s2.street === 'playing' && after.hand.length === 1 && s2.oneCardPending === after.id) EG.ocDeclare(s2, after.id);
    }
    if (s2.street !== 'roundover') { console.error('AI game did not finish, seed', seed, s2.street, s2.currentTurn); process.exit(1); }
  }
  ok(true, '40 simulated AI one-card rounds all terminated legally');
}

// ---------- Indian Poker ----------
{
  const deck = EG.icDeck(rngFrom(7));
  ok(deck.length === 20, 'indian deck = 2 sets of 1..10 (20 cards)');
  const counts = {};
  for (const c of deck) counts[c.r] = (counts[c.r] || 0) + 1;
  ok(Object.keys(counts).length === 10 && Object.values(counts).every(v => v === 2), 'two copies of each 1..10');
}
function mkIC(n) {
  return {
    game: 'indian', street: 'lobby', roundCount: 0, pot: 0, currentBet: 0, minRaise: 50, ante: 50,
    dealerId: null, currentTurn: null, winners: [], lastDiePenalty: null, banner: '',
    players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, chips: 1000, card: null, bet: 0, totalBet: 0, folded: false, allIn: false, acted: false, badge: '', badgeType: '', diePenalty: 0 })),
  };
}
{
  const st = mkIC(3);
  EG.icStartRound(st, rngFrom(11));
  ok(st.players.every(p => p.card && p.card.r >= 1 && p.card.r <= 10), 'everyone dealt 1 card');
  ok(st.pot === 150 && st.players.every(p => p.chips === 950), 'ante 50 x 3 = pot 150');
  ok(st.street === 'betting' && st.currentTurn === st.players[1].id, 'first to act = left of dealer');
  ok(EG.icAction(st, 'p0', 'check').error === 'NOT_YOUR_TURN', 'out of turn rejected');
  ok(EG.icAction(st, 'p1', 'raise', 100).ok && st.currentBet === 100 && st.pot === 250 && st.players[1].chips === 850, 'raise to 100 (adds 100 above ante)');
  ok(EG.icAction(st, 'p2', 'call').ok && st.players[2].chips === 850 && st.pot === 350, 'call 100');
  ok(EG.icAction(st, 'p0', 'call').ok && st.street === 'showdown', 'all matched after calls -> showdown');
  const maxR = Math.max(...st.players.map(p => p.card.r));
  const winners = st.players.filter(p => p.card.r === maxR);
  ok(winners.every(w => st.winners.includes(w.id)), 'highest card wins');
  ok(st.players.reduce((s, p) => s + p.chips, 0) === 3000, 'chips conserved after showdown (with possible ties)');
  ok(st.winners.length === 1 ? st.players.find(p => p.id === st.winners[0]).chips === 850 + 450 : true, 'winner receives pot');
}
{
  // fold penalty when holding 10
  const st = mkIC(2);
  EG.icStartRound(st, rngFrom(3));
  // force cards
  st.players[0].card = { r: 4, s: 'a' };
  st.players[1].card = { r: 10, s: 'a' };
  st.currentTurn = 'p1'; st.currentBet = 100; st.players[1].bet = 50; st.players[0].bet = 50;
  st.pot = 100 + 50; // 150 including a bet? simpler: set p1 bet 100? keep consistent
  st.players[1].bet = 100; st.players[1].chips = 900; st.pot = 200;
  const chipsBefore = st.players[1].chips;
  const r = EG.icAction(st, 'p1', 'fold');
  ok(r.ok && st.players[1].diePenalty === 500 && st.players[1].chips === chipsBefore - 500, 'folding with a 10 costs extra 500 chips');
  ok(st.street === 'showdown' && st.winners[0] === 'p0' && st.lastDiePenalty.playerId === 'p1', 'single remaining player wins pot; penalty recorded');
  ok(st.pot === 200 + 500 && st.players[0].chips === 950 + 700, 'penalty goes into pot and is awarded');
}
{
  // tie split
  const st = mkIC(2);
  EG.icStartRound(st, rngFrom(5));
  st.players[0].card = { r: 8, s: 'a' };
  st.players[1].card = { r: 8, s: 'b' };
  EG.icAction(st, st.currentTurn, 'call'); // 2 players: after call, other has acted? ensure end
  if (st.street === 'betting') EG.icAction(st, st.currentTurn, 'check');
  ok(st.street === 'showdown' && st.winners.length === 2, 'tie -> both winners');
  ok(st.players.every(p => p.chips === 1000), 'tie splits pot evenly');
}
{
  // AI sanity 40 rounds
  for (let seed = 1; seed <= 40; seed++) {
    const rng = rngFrom(seed * 7 + 1);
    const st = mkIC(3);
    EG.icStartRound(st, rng);
    let guard = 0;
    while (st.street === 'betting' && guard++ < 200) {
      const cur = st.players.find(p => p.id === st.currentTurn);
      const act = EG.icAiChoose(st, cur.id, rng);
      const r = EG.icAction(st, cur.id, act.type, act.amount);
      if (r.error) { console.error('Indian AI error', act, r); process.exit(1); }
    }
    if (st.street !== 'showdown') { console.error('Indian AI did not finish', seed); process.exit(1); }
    if (st.players.reduce((s, p) => s + p.chips, 0) !== 3000) { console.error('chips not conserved', seed); process.exit(1); }
  }
  ok(true, '40 simulated AI indian-poker rounds all ended at showdown with chips conserved');
}
console.log(`\nALL ${pass} ENGINE TESTS PASSED`);
