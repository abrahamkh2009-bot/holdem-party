// Shared rules engine for One Card (원카드) and Indian Poker (인디안 포커).
// Pure functions on plain JSON-serializable state objects.
// Used by the Pages Function (multiplayer, authoritative) and copied verbatim to
// public/engine.js for the browser AI mode. Keep this file dependency-free.

export const OC_SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
export const OC_RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
// 파산(장수 초과 탈락) 규칙 없음: 손패가 몇 장이든 탈락하지 않고 계속 플레이한다.
// 덱이 바닥나면 버린 카드 더미를 리셔플해 계속 뽑는다(ocDrawFrom).

export const IC_ANTE = 50;
export const IC_START = 1000;
export const IC_DIE_PENALTY = 500;

export function shuffleArr(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ============================================================
// 원카드 (One Card)
// ============================================================

export function ocCardKey(c) { return `${c.r}_${c.s}`; }

export function ocDeck() {
  const d = [];
  for (const s of ['s', 'h', 'd', 'c']) for (let r = 2; r <= 14; r++) d.push({ r, s });
  d.push({ r: 15, s: 'jb' }); // 흑백 조커 (+5)
  d.push({ r: 16, s: 'jc' }); // 컬러 조커 (+7)
  return d;
}

export function ocIsJoker(c) { return !!c && (c.s === 'jb' || c.s === 'jc'); }

// 카드 점수: 2~10 = 숫자, J=11, Q=12, K=13, A=15, 흑백조커=20, 컬러조커=30
export function ocCardPoints(c) {
  if (!c) return 0;
  if (c.s === 'jb') return 20;
  if (c.s === 'jc') return 30;
  if (c.r === 14) return 15;
  if (c.r === 11 || c.r === 12 || c.r === 13) return c.r;
  return c.r >= 2 && c.r <= 10 ? c.r : 0;
}

// 손패 점수 합계
export function ocHandPoints(hand) {
  let sum = 0;
  for (const c of hand || []) sum += ocCardPoints(c);
  return sum;
}

// 라운드 결과 순위: 점수 낮은 순(1등) → 동점이면 남은 장수 적은 순 → 같으면 공동 등수
export function ocRankings(st) {
  const winIds = st.winners || [];
  const rows = st.players
    .filter((p) => !p.leaveAfterRound)
    .map((p) => ({
      id: p.id,
      name: p.name,
      cards: (p.hand || []).length,
      score: ocHandPoints(p.hand),
      out: !!p.out,
      winner: winIds.includes(p.id),
    }));
  rows.sort((a, b) => a.score - b.score || a.cards - b.cards || a.name.localeCompare(b.name));
  let rank = 0;
  let prev = null;
  rows.forEach((row, i) => {
    if (!prev || row.score !== prev.score || row.cards !== prev.cards) rank = i + 1;
    row.rank = rank;
    prev = row;
  });
  return rows;
}

// 공격 수치: 2:+2, A:+3, ♠A:+5, 흑백조커:+5, 컬러조커:+7
export function ocAttack(c) {
  if (!c) return 0;
  if (c.s === 'jb') return 5;
  if (c.s === 'jc') return 7;
  if (c.r === 2) return 2;
  if (c.r === 14) return c.s === 's' ? 5 : 3;
  return 0;
}

export function ocCardLabel(c) {
  if (!c) return '';
  if (c.s === 'jb') return '흑백조커';
  if (c.s === 'jc') return '컬러조커';
  const rank = OC_RANK_LABEL[c.r] || String(c.r);
  return `${OC_SUIT_SYM[c.s] || ''}${rank}`;
}

export function ocIsPlayable(st, card) {
  if (!card) return false;
  // 공격 방어 중: 직전 공격 이상의 공격 카드만 낼 수 있음 (누적)
  if (st.pendingAttack > 0) return ocAttack(card) >= st.attackLevel;
  const top = st.discard && st.discard.length ? st.discard[st.discard.length - 1] : (st.topCard || null);
  if (ocIsJoker(card)) return true; // 조커는 아무 때나
  if (st.chosenSuit) return card.s === st.chosenSuit || card.r === 7;
  if (!top) return true;
  if (ocIsJoker(top)) return true; // 조커 위에는 아무 카드나
  return card.s === top.s || card.r === top.r;
}

export function ocDrawFrom(st, count, rng = Math.random) {
  const out = [];
  for (let i = 0; i < count; i++) {
    if (!st.deck.length) {
      if (st.discard.length > 1) {
        const top = st.discard.pop();
        st.deck = shuffleArr(st.discard.slice(), rng);
        st.discard = [top];
      } else break; // 남은 카드 없음
    }
    out.push(st.deck.pop());
  }
  return out;
}

function ocActiveIdxs(st) {
  const res = [];
  st.players.forEach((p, i) => { if (!p.out) res.push(i); });
  return res;
}

// Advance `steps` active seats in the current direction from fromIdx.
function ocAdvanceBy(st, fromIdx, steps) {
  const act = ocActiveIdxs(st);
  if (!act.length) return -1;
  const dir = st.direction || 1;
  const len = act.length;
  let pos = act.indexOf(fromIdx);
  if (pos < 0) {
    const n = st.players.length;
    for (let k = 1; k <= n; k++) {
      const idx = ((fromIdx + dir * k) % n + n) % n;
      if (!st.players[idx].out) { pos = act.indexOf(idx); steps -= 1; break; }
    }
    if (pos < 0) pos = 0;
  }
  return act[((pos + dir * steps) % len + len) % len];
}

function ocEndRound(st, winnerId, bannerOverride) {
  st.street = 'roundover';
  st.currentTurn = null;
  st.pendingAttack = 0;
  st.attackLevel = 0;
  st.oneCardPending = null;
  st.chosenSuit = null;
  st.winners = winnerId ? [winnerId] : [];
  const w = st.players.find((p) => p.id === winnerId);
  st.banner = bannerOverride || (w ? `🏆 ${w.name} 님 승리!` : '라운드 종료');
  // 남은 패 점수로 1~N위 산정 (점수 낮을수록 상위, 동점이면 장수 적은 순)
  st.rankings = ocRankings(st);
  if (!winnerId && st.rankings.length) {
    // 승자 없이 종료(카드 소진)된 경우 1위를 라운드 승자로 표시
    st.winners = st.rankings.filter((r) => r.rank === 1).map((r) => r.id);
    for (const r of st.rankings) r.winner = st.winners.includes(r.id);
  }
  st.players = st.players.filter((p) => !p.leaveAfterRound);
}

// 뽑을 수 있는 카드 수(덱 + 바닥 더미, 단 맨 위 카드는 제외)
function ocCardsToDraw(st) {
  return (st.deck || []).length + Math.max(0, (st.discard || []).length - 1);
}

// 덱·바닥이 모두 마르면 더 이상 뽑을 카드가 없으므로 라운드를 끝내고 남은 패 점수로 순위를 매긴다.
function ocEndIfNoCards(st) {
  if (st.street !== 'playing') return false;
  if (ocCardsToDraw(st) > 0) return false;
  ocEndRound(st, null, '🂠 뽑을 카드가 없어 라운드 종료 — 남은 패 점수로 순위를 정했어요');
  return true;
}

export function ocStartRound(st, rng = Math.random) {
  st.players = st.players.filter((p) => !p.leaveAfterRound);
  if (st.players.length < 2) { st.street = 'lobby'; return false; }
  st.roundCount = (st.roundCount || 0) + 1;
  const n = st.players.length;
  const handSize = n >= 5 ? 5 : 7; // 5~6인은 5장
  const deck = shuffleArr(ocDeck(), rng);
  for (const p of st.players) {
    p.hand = [];
    p.out = false;
    p.declared = false;
    p.badge = '';
    p.badgeType = '';
    p.leaveAfterRound = false;
  }
  for (let k = 0; k < handSize; k++) for (const p of st.players) p.hand.push(deck.pop());
  const starterIdx = (st.roundCount - 1) % n;
  st.dealerId = st.players[starterIdx].id;
  st.discard = [deck.pop()];
  st.deck = deck;
  st.chosenSuit = null;
  st.pendingAttack = 0;
  st.attackLevel = 0;
  st.direction = 1;
  st.oneCardPending = null;
  st.oneCardAt = 0;
  st.winners = [];
  st.rankings = [];
  st.street = 'playing';
  st.currentTurn = st.dealerId;
  st.banner = `${st.players[starterIdx].name} 님부터 시작! 카드를 내세요`;
  return true;
}

export function ocPlay(st, playerId, cardId, suit, rng = Math.random) {
  if (st.street !== 'playing') return { error: 'NOT_PLAYING', message: '진행 중인 라운드가 없습니다' };
  if (st.currentTurn !== playerId) return { error: 'NOT_YOUR_TURN', message: '내 차례가 아닙니다' };
  const idx = st.players.findIndex((p) => p.id === playerId);
  const p = st.players[idx];
  if (!p || p.out) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };
  const ci = p.hand.findIndex((c) => ocCardKey(c) === String(cardId));
  if (ci < 0) return { error: 'NO_CARD', message: '손에 없는 카드입니다' };
  const card = p.hand[ci];
  if (!ocIsPlayable(st, card)) {
    return {
      error: 'NOT_PLAYABLE',
      message: st.pendingAttack > 0
        ? `공격을 막으려면 +${st.attackLevel} 이상의 공격 카드가 필요해요`
        : '이 카드는 지금 낼 수 없어요',
    };
  }
  const isSeven = card.r === 7 && !ocIsJoker(card);
  let chosen = null;
  if (isSeven) {
    if (!['s', 'h', 'd', 'c'].includes(suit)) return { error: 'NEED_SUIT', message: '7을 냈어요. 무늬를 선택하세요' };
    chosen = suit;
  }
  const atk = ocAttack(card);
  p.hand.splice(ci, 1);
  st.discard.push(card);
  st.chosenSuit = chosen;
  if (atk > 0) {
    st.pendingAttack = (st.pendingAttack || 0) + atk;
    st.attackLevel = atk;
  }
  p.declared = false;
  if (isSeven) { p.badge = `7 → ${OC_SUIT_SYM[chosen]}`; p.badgeType = 'play'; }
  else if (card.s === 'jb') { p.badge = '흑백조커 +5'; p.badgeType = 'raise'; }
  else if (card.s === 'jc') { p.badge = '컬러조커 +7'; p.badgeType = 'raise'; }
  else if (atk > 0) { p.badge = `${ocCardLabel(card)} +${atk}`; p.badgeType = 'raise'; }
  else { p.badge = ocCardLabel(card); p.badgeType = 'play'; }

  if (p.hand.length === 0) { ocEndRound(st, p.id); return { ok: true }; }
  if (p.hand.length === 1) { st.oneCardPending = p.id; st.oneCardAt = Date.now(); }

  let steps = 1;
  if (!isSeven) {
    if (card.r === 11) steps = 2; // J 점프
    else if (card.r === 12) { // Q 방향 전환
      st.direction = -(st.direction || 1);
      if (ocActiveIdxs(st).length === 2) steps = 2; // 2인일 땐 한 번 더
    } else if (card.r === 13) steps = 0; // K 한 번 더
  }
  const nextIdx = ocAdvanceBy(st, idx, steps);
  st.currentTurn = st.players[nextIdx].id;
  const np = st.players[nextIdx];
  if (st.pendingAttack > 0) st.banner = `⚔️ ${np.name} 님! 공격 +${st.pendingAttack} — 방어하거나 받으세요`;
  else if (steps === 0) st.banner = `${np.name} 님 한 번 더! (K)`;
  else st.banner = `${np.name} 님 차례`;
  if (p.hand.length === 1) st.banner += ` · ${p.name} 원카드! 버튼을 누르세요`;
  if (ocEndIfNoCards(st)) return { ok: true };
  return { ok: true };
}

export function ocTake(st, playerId, rng = Math.random) {
  if (st.street !== 'playing') return { error: 'NOT_PLAYING', message: '진행 중인 라운드가 없습니다' };
  if (st.currentTurn !== playerId) return { error: 'NOT_YOUR_TURN', message: '내 차례가 아닙니다' };
  const idx = st.players.findIndex((p) => p.id === playerId);
  const p = st.players[idx];
  if (!p || p.out) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };
  if (!(st.pendingAttack > 0)) return { error: 'NO_ATTACK', message: '받을 공격이 없습니다' };
  const count = st.pendingAttack;
  const drawn = ocDrawFrom(st, count, rng);
  p.hand.push(...drawn);
  st.pendingAttack = 0;
  st.attackLevel = 0;
  if (st.oneCardPending === p.id) st.oneCardPending = null;
  p.declared = false;
  p.badge = `+${drawn.length}장 받음`;
  p.badgeType = 'draw';
  const ni = ocAdvanceBy(st, idx, 1);
  st.currentTurn = st.players[ni].id;
  st.banner = `${p.name}님이 ${drawn.length}장 받음 (${p.hand.length}장) — ${st.players[ni].name} 님 차례`;
  if (ocEndIfNoCards(st)) return { ok: true };
  return { ok: true };
}

export function ocDrawOne(st, playerId, rng = Math.random) {
  if (st.street !== 'playing') return { error: 'NOT_PLAYING', message: '진행 중인 라운드가 없습니다' };
  if (st.currentTurn !== playerId) return { error: 'NOT_YOUR_TURN', message: '내 차례가 아닙니다' };
  if (st.pendingAttack > 0) return { error: 'MUST_DEFEND', message: '공격 중에는 뽑을 수 없어요. 방어하거나 받으세요' };
  const idx = st.players.findIndex((p) => p.id === playerId);
  const p = st.players[idx];
  if (!p || p.out) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };
  const drawn = ocDrawFrom(st, 1, rng);
  if (!drawn.length) {
    if (ocEndIfNoCards(st)) return { ok: true };
    const ni = ocAdvanceBy(st, idx, 1);
    st.currentTurn = st.players[ni].id;
    st.banner = `덱이 비었어요 — ${st.players[ni].name} 님 차례`;
    return { ok: true };
  }
  p.hand.push(drawn[0]);
  if (st.oneCardPending === p.id) st.oneCardPending = null;
  p.declared = false;
  p.badge = '+1장 뽑음';
  p.badgeType = 'draw';
  const ni = ocAdvanceBy(st, idx, 1);
  st.currentTurn = st.players[ni].id;
  st.banner = `${p.name}님이 1장 뽑음 (${p.hand.length}장) — ${st.players[ni].name} 님 차례`;
  if (ocEndIfNoCards(st)) return { ok: true };
  return { ok: true };
}

export function ocDeclare(st, playerId) {
  if (st.street !== 'playing') return { error: 'NOT_PLAYING', message: '진행 중인 라운드가 없습니다' };
  const p = st.players.find((x) => x.id === playerId);
  if (!p || p.out) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };
  if (p.hand.length !== 1) return { error: 'NOT_ONE_CARD', message: '손패가 1장일 때만 원카드를 선언할 수 있어요' };
  if (st.oneCardPending === p.id) st.oneCardPending = null;
  p.declared = true;
  p.badge = '원카드!';
  p.badgeType = 'onecard';
  st.banner = `🔔 ${p.name} 님 원카드!`;
  return { ok: true };
}

export function ocCatch(st, catcherId, rng = Math.random) {
  if (st.street !== 'playing') return { error: 'NOT_PLAYING', message: '진행 중인 라운드가 없습니다' };
  if (!st.oneCardPending) return { error: 'NO_TARGET', message: '지적할 대상이 없어요' };
  const target = st.players.find((p) => p.id === st.oneCardPending);
  if (!target || target.hand.length !== 1 || target.out) {
    st.oneCardPending = null;
    return { error: 'NO_TARGET', message: '지적할 대상이 없어요' };
  }
  if (target.id === catcherId) return { error: 'SELF_CATCH', message: '본인은 지적할 수 없어요' };
  const catcher = st.players.find((p) => p.id === catcherId);
  const drawn = ocDrawFrom(st, 1, rng);
  target.hand.push(...drawn);
  target.declared = false;
  target.badge = '원카드 미선언 +1장';
  target.badgeType = 'fold';
  st.oneCardPending = null;
  st.banner = `👀 ${catcher ? catcher.name : '?'}님이 지적! ${target.name} 원카드 미선언 → +1장`;
  return { ok: true };
}

// Remove a player mid-round (leave / kick). Returns 'ok'.
export function ocRemovePlayer(st, playerId) {
  const idx = st.players.findIndex((p) => p.id === playerId);
  if (idx < 0) return 'ok';
  const p = st.players[idx];
  if (st.street === 'playing') {
    p.out = true;
    p.leaveAfterRound = true;
    p.badge = '나감';
    p.badgeType = 'fold';
    if (st.oneCardPending === p.id) st.oneCardPending = null;
    const alive = st.players.filter((q) => !q.out);
    if (alive.length <= 1) {
      ocEndRound(st, alive[0] ? alive[0].id : null);
      return 'ok';
    }
    if (st.currentTurn === p.id) {
      const dir = st.direction || 1;
      const n = st.players.length;
      let ni = -1;
      for (let k = 1; k <= n; k++) {
        const q = (idx + dir * k % n + n) % n;
        if (!st.players[q].out) { ni = q; break; }
      }
      st.currentTurn = st.players[ni].id;
      const np = st.players[ni];
      st.banner = st.pendingAttack > 0
        ? `⚔️ ${np.name} 님! 공격 +${st.pendingAttack} — 방어하거나 받으세요`
        : `${np.name} 님 차례`;
    }
    return 'ok';
  }
  st.players.splice(idx, 1);
  if (st.dealerId === p.id) st.dealerId = null;
  if (st.players.length < 2) {
    st.street = 'lobby';
    st.currentTurn = null;
    st.winners = [];
    st.pendingAttack = 0;
    st.attackLevel = 0;
    st.oneCardPending = null;
    st.banner = st.players.length === 1 ? '친구가 나갔어요. 다시 모이면 시작!' : '빈 테이블';
  }
  return 'ok';
}

function ocPickSuit(p, card, rng) {
  if (card.r !== 7) return undefined;
  const cnt = { s: 0, h: 0, d: 0, c: 0 };
  for (const c of p.hand) {
    if (c === card) continue;
    if (c.s === 's' || c.s === 'h' || c.s === 'd' || c.s === 'c') cnt[c.s]++;
  }
  const best = Object.entries(cnt).sort((a, b) => b[1] - a[1]);
  if (best[0][1] === 0) return ['s', 'h', 'd', 'c'][Math.floor(rng() * 4) % 4];
  return best[0][0];
}

// Pick an action for an AI player. Returns { type: 'play'|'take'|'draw', cardId?, suit? }.
export function ocAiChoose(st, playerId, rng = Math.random) {
  const p = st.players.find((x) => x.id === playerId);
  if (!p) return { type: 'take' };
  const playable = p.hand.filter((c) => ocIsPlayable(st, c));
  if (st.pendingAttack > 0) {
    if (!playable.length) return { type: 'take' };
    playable.sort((a, b) => ocAttack(a) - ocAttack(b));
    const c = playable[0];
    return { type: 'play', cardId: ocCardKey(c), suit: ocPickSuit(p, c, rng) };
  }
  if (!playable.length) return { type: 'draw' };
  const nextOpp = st.players.reduce((m, q) => (q.id !== p.id && !q.out ? Math.min(m, q.hand.length) : m), 99);
  const score = (c) => {
    const atk = ocAttack(c);
    let s = 0;
    if (atk > 0) s += nextOpp <= 2 ? 100 : 28 + atk;
    if (c.r === 13) s += 24;
    else if (c.r === 11) s += 18;
    else if (c.r === 12) s += 8;
    else if (c.r === 7) s += 4;
    if (c.r >= 2 && c.r <= 10) s += c.r * 0.6;
    if (ocIsJoker(c)) s -= 4;
    return s + rng() * 2;
  };
  playable.sort((a, b) => score(b) - score(a));
  const c = playable[0];
  return { type: 'play', cardId: ocCardKey(c), suit: ocPickSuit(p, c, rng) };
}

// ============================================================
// 인디안 포커 (Indian Poker)
// ============================================================

export function icDeck(rng = Math.random) {
  const d = [];
  for (let copy = 0; copy < 2; copy++) for (let r = 1; r <= 10; r++) d.push({ r, s: copy === 0 ? 'a' : 'b' });
  return shuffleArr(d, rng);
}

export function icStartRound(st, rng = Math.random) {
  st.players = st.players.filter((p) => !p.leaveAfterHand);
  if (st.players.length < 2) { st.street = 'lobby'; return false; }
  st.roundCount = (st.roundCount || 0) + 1;
  const n = st.players.length;
  const ante = st.ante || IC_ANTE;
  st.ante = ante;
  for (const p of st.players) {
    if (p.chips == null) p.chips = IC_START;
    if (p.chips < ante) p.chips = IC_START; // auto re-buy
  }
  let dealerIdx = st.players.findIndex((p) => p.id === st.dealerId);
  dealerIdx = dealerIdx < 0 ? 0 : (dealerIdx + 1) % n;
  st.dealerId = st.players[dealerIdx].id;

  const deck = icDeck(rng);
  for (const p of st.players) {
    p.card = deck.pop();
    p.bet = 0;
    p.totalBet = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.badge = '';
    p.badgeType = '';
    p.diePenalty = 0;
    p.leaveAfterHand = false;
  }
  st.pot = 0;
  st.currentBet = 0;
  st.minRaise = ante;
  st.winners = [];
  st.lastDiePenalty = null;
  for (const p of st.players) {
    const pay = Math.min(p.chips, ante);
    p.chips -= pay;
    p.bet = 0; // 앤티는 스트리트 베팅과 별도로 기록(pot/totalBet에만 반영)
    p.totalBet += pay;
    st.pot += pay;
    if (p.chips === 0) p.allIn = true;
    p.badge = `앤티 ${pay}`;
    p.badgeType = 'blind';
  }
  st.street = 'betting';
  let firstIdx = -1;
  for (let k = 1; k <= n; k++) {
    const q = st.players[(dealerIdx + k) % n];
    if (!q.allIn) { firstIdx = (dealerIdx + k) % n; break; }
  }
  if (firstIdx < 0) { icShowdown(st); return true; }
  const first = st.players[firstIdx];
  st.currentTurn = first.id;
  st.banner = `${first.name} 님 차례 — 체크 / 베팅 / 다이`;
  return true;
}

export function icShowdown(st) {
  st.street = 'showdown';
  st.currentTurn = null;
  const contenders = st.players.filter((p) => !p.folded);
  let winners = [];
  if (contenders.length === 1) winners = [contenders[0]];
  else if (contenders.length > 1) {
    const maxR = Math.max(...contenders.map((p) => (p.card ? p.card.r : 0)));
    winners = contenders.filter((p) => (p.card ? p.card.r : 0) === maxR);
  }
  st.winners = winners.map((w) => w.id);
  if (winners.length) {
    const share = Math.floor(st.pot / winners.length);
    let rem = st.pot - share * winners.length;
    for (const w of winners) {
      w.chips += share + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
    }
    const topR = winners[0].card ? winners[0].card.r : 0;
    if (winners.length === 1) st.banner = `🏆 ${winners[0].name} 승리! (${topR}${topR === 10 ? ' 👑' : ''})`;
    else st.banner = `🤝 무승부! ${winners.map((w) => w.name).join(', ')} 팟 분배 (${topR})`;
  } else {
    st.banner = '쇼다운 종료';
  }
  st.players = st.players.filter((p) => !p.leaveAfterHand);
}

function icAdvance(st) {
  const alive = st.players.filter((p) => !p.folded);
  if (alive.length <= 1) { icShowdown(st); return; }
  const canAct = alive.filter((p) => !p.allIn);
  if (canAct.length === 0) { icShowdown(st); return; }
  if (canAct.every((p) => p.acted && p.bet === st.currentBet)) { icShowdown(st); return; }
  const n = st.players.length;
  const cur = st.players.findIndex((p) => p.id === st.currentTurn);
  let next = -1;
  for (let k = 1; k <= n; k++) {
    const q = st.players[(cur + k) % n];
    if (!q.folded && !q.allIn) { next = (cur + k) % n; break; }
  }
  if (next < 0) { icShowdown(st); return; }
  st.currentTurn = st.players[next].id;
  const np = st.players[next];
  const toCall = Math.max(0, st.currentBet - np.bet);
  st.banner = toCall > 0 ? `${np.name} 님 차례 — 콜 ${toCall}` : `${np.name} 님 차례 — 체크 또는 베팅`;
}

export function icAction(st, playerId, type, amount) {
  if (st.street !== 'betting') return { error: 'NOT_IN_HAND', message: '진행 중인 판이 없습니다' };
  if (st.currentTurn !== playerId) return { error: 'NOT_YOUR_TURN', message: '내 차례가 아닙니다' };
  const p = st.players.find((x) => x.id === playerId);
  if (!p || p.folded || p.allIn) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };

  if (type === 'fold') {
    p.folded = true;
    p.acted = true;
    p.badge = '다이';
    p.badgeType = 'fold';
    if (p.card && p.card.r === 10) {
      const penalty = Math.min(p.chips, IC_DIE_PENALTY);
      p.chips -= penalty;
      st.pot += penalty;
      p.diePenalty = penalty;
      p.badge = `다이 · 10! -${penalty}`;
      st.lastDiePenalty = { playerId: p.id, name: p.name, penalty };
    }
  } else if (type === 'check') {
    if (p.bet < st.currentBet) return { error: 'CANNOT_CHECK', message: '체크할 수 없습니다' };
    p.acted = true;
    p.badge = '체크';
    p.badgeType = 'check';
  } else if (type === 'call') {
    const need = Math.min(p.chips, Math.max(0, st.currentBet - p.bet));
    if (need === 0) {
      p.acted = true;
      p.badge = '체크';
      p.badgeType = 'check';
    } else {
      p.chips -= need;
      p.bet += need;
      p.totalBet += need;
      st.pot += need;
      p.acted = true;
      if (p.chips === 0) { p.allIn = true; p.badge = `올인 ${p.bet}`; p.badgeType = 'allin'; }
      else { p.badge = `콜 ${need}`; p.badgeType = 'call'; }
    }
  } else if (type === 'raise') {
    const target = Math.floor(Number(amount));
    if (!Number.isFinite(target) || target <= p.bet) return { error: 'BAD_AMOUNT', message: '올바른 금액이 아닙니다' };
    const add = Math.min(p.chips, target - p.bet);
    if (add <= 0) return { error: 'BAD_AMOUNT', message: '올바른 금액이 아닙니다' };
    const newBet = p.bet + add;
    if (newBet <= st.currentBet) return { error: 'RAISE_TOO_SMALL', message: '현재 베팅보다 커야 합니다' };
    const wasBet = st.currentBet === 0;
    p.chips -= add;
    p.bet = newBet;
    p.totalBet += add;
    st.pot += add;
    p.acted = true;
    const diff = newBet - st.currentBet;
    if (diff >= st.minRaise) st.minRaise = diff;
    st.currentBet = newBet;
    for (const o of st.players) {
      if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false;
    }
    if (p.chips === 0) { p.allIn = true; p.badge = `올인 ${p.bet}`; p.badgeType = 'allin'; }
    else { p.badge = `${wasBet ? '베팅' : '레이즈'} ${p.bet}`; p.badgeType = 'raise'; }
  } else {
    return { error: 'BAD_ACTION', message: '알 수 없는 행동입니다' };
  }
  icAdvance(st);
  return { ok: true };
}

export function icRemovePlayer(st, playerId) {
  const idx = st.players.findIndex((p) => p.id === playerId);
  if (idx < 0) return 'ok';
  const p = st.players[idx];
  if (st.street === 'betting') {
    const wasTurn = st.currentTurn === p.id;
    const n = st.players.length;
    let nextId = null;
    for (let k = 1; k <= n; k++) {
      const q = st.players[(idx + k) % n];
      if (q.id !== p.id && !q.folded && !q.allIn) { nextId = q.id; break; }
    }
    st.players.splice(idx, 1);
    if (st.dealerId === p.id) st.dealerId = null;
    if (st.players.length < 2) {
      st.street = 'lobby';
      st.currentTurn = null;
      st.pot = 0;
      st.currentBet = 0;
      st.winners = [];
      for (const q of st.players) {
        q.card = null; q.badge = ''; q.badgeType = ''; q.bet = 0; q.folded = false; q.allIn = false; q.acted = false;
      }
      st.banner = st.players.length === 1 ? '친구가 나갔어요. 다시 모이면 시작!' : '빈 테이블';
      return 'ok';
    }
    const alive = st.players.filter((q) => !q.folded);
    if (alive.length <= 1) { icShowdown(st); return 'ok'; }
    const canAct = alive.filter((q) => !q.allIn);
    if (canAct.length === 0 || canAct.every((q) => q.acted && q.bet === st.currentBet)) { icShowdown(st); return 'ok'; }
    if (wasTurn) {
      if (!(nextId && st.players.some((q) => q.id === nextId && !q.folded && !q.allIn))) {
        const q = st.players.find((x) => !x.folded && !x.allIn) || st.players.find((x) => !x.folded);
        nextId = q ? q.id : null;
      }
      st.currentTurn = nextId;
      const np = st.players.find((q) => q.id === st.currentTurn);
      if (np) {
        const toCall = Math.max(0, st.currentBet - np.bet);
        st.banner = toCall > 0 ? `${np.name} 님 차례 — 콜 ${toCall}` : `${np.name} 님 차례 — 체크 또는 베팅`;
      }
    }
    return 'ok';
  }
  st.players.splice(idx, 1);
  if (st.dealerId === p.id) st.dealerId = null;
  if (st.players.length < 2) {
    st.street = 'lobby';
    st.currentTurn = null;
    st.pot = 0;
    st.currentBet = 0;
    st.winners = [];
    for (const q of st.players) { q.card = null; q.badge = ''; q.badgeType = ''; q.bet = 0; q.folded = false; q.allIn = false; q.acted = false; }
    st.banner = st.players.length === 1 ? '친구가 나갔어요. 다시 모이면 시작!' : '빈 테이블';
  }
  return 'ok';
}

// AI for Indian Poker: the AI cannot see its own card either (fair).
// It estimates its win chance from the visible cards of everyone else.
export function icAiChoose(st, playerId, rng = Math.random) {
  const p = st.players.find((x) => x.id === playerId);
  if (!p) return { type: 'fold' };
  const toCall = Math.max(0, st.currentBet - p.bet);
  const liveOpp = st.players.filter((x) => x.id !== playerId && !x.folded);
  const maxOpp = liveOpp.reduce((m, x) => Math.max(m, x.card ? x.card.r : 0), 0);
  const seen = {};
  let seenCount = 0;
  for (const x of st.players) {
    if (x.id === playerId || !x.card) continue;
    seen[x.card.r] = (seen[x.card.r] || 0) + 1;
    seenCount++;
  }
  const unseen = Math.max(1, 20 - seenCount);
  let higher = 0;
  for (let r = 1; r <= 10; r++) {
    const rem = Math.max(0, 2 - (seen[r] || 0));
    if (r > maxOpp) higher += rem;
    else if (r === maxOpp) higher += rem * 0.08; // approximate tie value
  }
  const winChance = higher / unseen;
  const pTen = Math.max(0, 2 - (seen[10] || 0)) / unseen;
  const foldRisk = pTen * IC_DIE_PENALTY;
  const canRaise = p.chips > toCall && p.bet + p.chips > st.currentBet;
  const maxTo = p.bet + p.chips;
  const raiseTo = (mult) => {
    const want = st.currentBet + Math.max(st.minRaise, Math.round((st.pot * mult) / 10) * 10);
    return Math.min(maxTo, want);
  };
  const rnd = rng();
  if (toCall === 0) {
    if (winChance > 0.6 && canRaise && rnd < 0.55) {
      const t = raiseTo(0.5);
      if (t > st.currentBet) return { type: 'raise', amount: t };
    }
    if (winChance < 0.22 && canRaise && p.chips > st.minRaise && rnd < 0.12) {
      const t = raiseTo(0);
      if (t > st.currentBet) return { type: 'raise', amount: t };
    }
    return { type: 'check' };
  }
  const potOdds = toCall / Math.max(1, st.pot + toCall);
  const eff = winChance - (foldRisk / Math.max(1, st.pot + toCall)) * 0.12;
  if (winChance > 0.66 && canRaise && rnd < 0.3) {
    const t = raiseTo(0.5);
    if (t > st.currentBet) return { type: 'raise', amount: t };
  }
  if (toCall <= p.chips && (eff > potOdds || (toCall <= st.ante && winChance > 0.18))) return { type: 'call' };
  return { type: 'fold' };
}
