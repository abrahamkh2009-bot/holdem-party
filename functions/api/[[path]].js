// Holdem Party — Cloudflare Pages Functions API (D1-backed rooms)
// Server-side deck/hand management. Each player only receives their own hole cards
// (and showdown reveals) via their personal random playerToken.
// Games: holdem (Texas Hold'em) | onecard (원카드) | indian (인디안 포커)

import * as EG from '../_lib/engine.js';

const GAME_TYPES = ['holdem', 'onecard', 'indian'];
const GAME_TITLES = { holdem: '텍사스 홀덤', onecard: '원카드', indian: '인디안 포커' };

function gameOf(st) {
  return st && GAME_TYPES.includes(st.game) ? st.game : 'holdem';
}

function rngFloat() {
  return randomInt(0x100000000) / 0x100000000;
}

const SUITS = ['s', 'h', 'd', 'c'];
const HAND_NAMES = ['하이카드', '원페어', '투페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시', '로열 스트레이트 플러시'];
const RANK_SYM = { 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

const MAX_PLAYERS = 6;
const START_CHIPS = 1000;
const SB = 10;
const BB = 20;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000; // rooms unused for 12h get pruned on create

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function fail(code, message, status = 400) {
  return jsonResp({ error: code, message }, status);
}

function randomHex(bytes) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const arr = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(arr);
    if (arr[0] < limit) return arr[0] % n;
  }
}

function cleanName(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 10);
  return s || '플레이어';
}

function validCode(code) {
  return typeof code === 'string' && /^[A-Z0-9]{4,6}$/.test(code.toUpperCase());
}

function genRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += chars[randomInt(chars.length)];
  return out;
}

// ---------- Card engine (mirrors the client-side evaluator) ----------

function makeDeck() {
  const deck = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push({ r, s });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function evaluate5(cards) {
  const ranks = cards.map((c) => c.r).sort((a, b) => b - a);
  const suits = cards.map((c) => c.s);
  const isFlush = suits.every((s) => s === suits[0]);
  let isStraight = false;
  let straightHigh = 0;
  const unique = [...new Set(ranks)];
  if (unique.length === 5) {
    if (unique[0] - unique[4] === 4) {
      isStraight = true;
      straightHigh = unique[0];
    } else if (unique[0] === 14 && unique[1] === 5 && unique[4] === 2) {
      isStraight = true;
      straightHigh = 5;
    }
  }
  const counts = new Map();
  for (const r of ranks) counts.set(r, (counts.get(r) || 0) + 1);
  const groups = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  if (isFlush && isStraight) return straightHigh === 14 ? [9, 14] : [8, straightHigh];
  if (groups[0][1] === 4) return [7, groups[0][0], groups[1][0]];
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, groups[0][0], groups[1][0]];
  if (isFlush) return [5, ...ranks];
  if (isStraight) return [4, straightHigh];
  if (groups[0][1] === 3) return [3, groups[0][0], groups[1][0], groups[2][0]];
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, groups[0][0], groups[1][0], groups[2][0]];
  if (groups[0][1] === 2) return [1, groups[0][0], groups[1][0], groups[2][0], groups[3][0]];
  return [0, ...ranks];
}

function compareScore(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

function bestHand(cards) {
  if (cards.length < 5) return { score: [0], label: '대기', bestCards: [] };
  let bestScore = null;
  let bestCombo = null;
  const n = cards.length;
  for (let i = 0; i < n - 4; i++)
    for (let j = i + 1; j < n - 3; j++)
      for (let k = j + 1; k < n - 2; k++)
        for (let l = k + 1; l < n - 1; l++)
          for (let m = l + 1; m < n; m++) {
            const combo = [cards[i], cards[j], cards[k], cards[l], cards[m]];
            const sc = evaluate5(combo);
            if (!bestScore || compareScore(sc, bestScore) > 0) {
              bestScore = sc;
              bestCombo = combo;
            }
          }
  const cat = bestScore[0];
  let detail = HAND_NAMES[cat];
  if (cat === 1) detail += ` (${RANK_SYM[bestScore[1]]})`;
  else if (cat === 2) detail += ` (${RANK_SYM[bestScore[1]]}·${RANK_SYM[bestScore[2]]})`;
  else if (cat === 3 || cat === 7) detail += ` (${RANK_SYM[bestScore[1]]})`;
  else if (cat === 4 || cat === 8) detail += ` (${RANK_SYM[bestScore[1]]} 하이)`;
  else if (cat === 6) detail += ` (${RANK_SYM[bestScore[1]]} 풀)`;
  return { score: bestScore, label: detail, bestCards: bestCombo };
}

// ---------- Game state ----------

function newPlayer(name, isHost) {
  return {
    id: randomHex(4),
    token: randomHex(16),
    name,
    chips: START_CHIPS,
    hand: [],
    bet: 0,
    totalBet: 0,
    folded: false,
    allIn: false,
    acted: false,
    badge: '',
    badgeType: '',
    isHost: !!isHost,
    joinedAt: Date.now(),
    // onecard
    out: false,
    declared: false,
    // indian
    card: null,
    diePenalty: 0,
  };
}

function newRoomState(code, host, game = 'holdem') {
  const base = {
    code,
    game,
    players: [host],
    dealerId: null,
    currentTurn: null,
    street: 'lobby',
    winners: [],
    locked: false,
    banner: `방 코드를 친구에게 알려주세요. 2명 이상 모이면 시작! (${GAME_TITLES[game]})`,
    roundCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  if (game === 'onecard') {
    return {
      ...base,
      deck: [],
      discard: [],
      direction: 1,
      chosenSuit: null,
      pendingAttack: 0,
      attackLevel: 0,
      oneCardPending: null,
      oneCardAt: 0,
    };
  }
  if (game === 'indian') {
    return {
      ...base,
      pot: 0,
      currentBet: 0,
      minRaise: EG.IC_ANTE,
      ante: EG.IC_ANTE,
      lastDiePenalty: null,
    };
  }
  return {
    ...base,
    deck: [],
    board: [],
    pot: 0,
    currentBet: 0,
    minRaise: BB,
    sb: SB,
    bb: BB,
    winCardKeys: [],
    handCount: 0,
  };
}

function findPlayer(st, token) {
  if (!token) return null;
  return st.players.find((p) => p.token === token) || null;
}

function postBlind(st, idx, amt, lbl) {
  const p = st.players[idx];
  const actual = Math.min(p.chips, amt);
  p.chips -= actual;
  p.bet += actual;
  p.totalBet += actual;
  st.pot += actual;
  if (p.chips === 0) p.allIn = true;
  p.badge = `${lbl} ${actual}`;
  p.badgeType = 'blind';
}

function startNewHand(st) {
  // drop seats that left mid-hand now that the hand is over
  st.players = st.players.filter((p) => !p.leaveAfterHand);
  if (st.dealerId && !st.players.some((p) => p.id === st.dealerId)) st.dealerId = null;
  const players = st.players;
  if (players.length < 2) {
    st.street = 'lobby';
    st.banner = '2명 이상 모이면 시작할 수 있어요!';
    return;
  }
  for (const p of players) {
    if (p.chips < st.bb) p.chips = START_CHIPS; // auto re-buy for busted/short stacks
  }
  st.handCount += 1;
  const n = players.length;
  let dealerIdx = players.findIndex((p) => p.id === st.dealerId);
  dealerIdx = dealerIdx < 0 ? 0 : (dealerIdx + 1) % n;
  st.dealerId = players[dealerIdx].id;

  const deck = makeDeck();
  st.deck = deck;
  st.board = [];
  st.pot = 0;
  st.currentBet = st.bb;
  st.minRaise = st.bb;
  st.street = 'preflop';
  st.winners = [];
  st.winCardKeys = [];

  for (const p of players) {
    p.hand = [deck.pop(), deck.pop()];
    p.bet = 0;
    p.totalBet = 0;
    p.folded = false;
    p.allIn = false;
    p.acted = false;
    p.badge = '';
    p.badgeType = '';
  }

  const sbIdx = n === 2 ? dealerIdx : (dealerIdx + 1) % n;
  const bbIdx = (sbIdx + 1) % n;
  postBlind(st, sbIdx, st.sb, 'SB');
  postBlind(st, bbIdx, st.bb, 'BB');

  const firstIdx = (bbIdx + 1) % n;
  st.currentTurn = players[firstIdx].id;
  st.banner = `${players[firstIdx].name} 님 차례입니다`;
}

function nextActiveId(players, fromId) {
  const n = players.length;
  if (!n) return null;
  let start = players.findIndex((p) => p.id === fromId);
  if (start < 0) start = n - 1;
  for (let off = 1; off <= n; off++) {
    const p = players[(start + off) % n];
    if (!p.folded && !p.allIn) return p.id;
  }
  return null;
}

function doShowdown(st) {
  st.street = 'showdown';
  st.currentTurn = null;
  const players = st.players;
  const contenders = players.filter((p) => !p.folded);
  const evals = new Map(contenders.map((p) => [p.id, bestHand([...p.hand, ...st.board])]));
  const levels = [...new Set(players.filter((p) => p.totalBet > 0).map((p) => p.totalBet))].sort((a, b) => a - b);
  let prev = 0;
  const winSet = new Set();
  const msgs = [];

  for (const lvl of levels) {
    const slc = lvl - prev;
    if (slc <= 0) continue;
    let subPot = 0;
    for (const p of players) {
      if (p.totalBet >= lvl) subPot += slc;
      else if (p.totalBet > prev) subPot += p.totalBet - prev;
    }
    const eligible = contenders.filter((p) => p.totalBet >= lvl);
    if (eligible.length) {
      let bestSc = null;
      let lvlWins = [];
      for (const p of eligible) {
        const sc = evals.get(p.id).score;
        const cmp = bestSc === null ? 1 : compareScore(sc, bestSc);
        if (cmp > 0) {
          bestSc = sc;
          lvlWins = [p];
        } else if (cmp === 0) lvlWins.push(p);
      }
      const share = Math.floor(subPot / lvlWins.length);
      let rem = subPot - share * lvlWins.length;
      for (const w of lvlWins) {
        const gain = share + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
        w.chips += gain;
        winSet.add(w.id);
      }
      const names = lvlWins.map((w) => w.name).join(', ');
      msgs.push(`🏆 ${names} 승리! (${evals.get(lvlWins[0].id).label})`);
    }
    prev = lvl;
  }

  st.winners = [...winSet];
  const keys = new Set();
  for (const p of contenders) {
    if (winSet.has(p.id)) {
      for (const c of evals.get(p.id).bestCards) keys.add(`${c.r}${c.s}`);
    }
  }
  st.winCardKeys = [...keys];
  st.banner = msgs.length ? msgs[msgs.length - 1] : '쇼다운 종료';
}

function advanceGame(st) {
  const players = st.players;
  const alive = players.filter((p) => !p.folded);
  if (alive.length === 1) {
    const w = alive[0];
    w.chips += st.pot;
    st.winners = [w.id];
    st.winCardKeys = [];
    st.street = 'showdown';
    st.currentTurn = null;
    st.banner = `🏆 ${w.name} 단독 승리! (+${st.pot})`;
    return;
  }

  const canAct = alive.filter((p) => !p.allIn);
  const roundDone = canAct.length === 0 || canAct.every((p) => p.acted && p.bet === st.currentBet);

  if (roundDone) {
    for (const p of players) {
      p.bet = 0;
      p.acted = false;
      if (!p.folded && !p.allIn) {
        p.badge = '';
        p.badgeType = '';
      }
    }
    st.currentBet = 0;
    st.minRaise = st.bb;

    while (true) {
      if (st.street === 'preflop') {
        st.street = 'flop';
        st.board.push(st.deck.pop(), st.deck.pop(), st.deck.pop());
      } else if (st.street === 'flop') {
        st.street = 'turn';
        st.board.push(st.deck.pop());
      } else if (st.street === 'turn') {
        st.street = 'river';
        st.board.push(st.deck.pop());
      } else {
        doShowdown(st);
        return;
      }
      const bettors = players.filter((p) => !p.folded && !p.allIn);
      if (bettors.length > 1) break;
    }

    const nxt = nextActiveId(players, st.dealerId);
    st.currentTurn = nxt;
    const np = players.find((p) => p.id === nxt);
    st.banner = `${st.street.toUpperCase()} — ${np ? np.name : ''} 님 차례`;
    return;
  }

  const nxt = nextActiveId(players, st.currentTurn);
  st.currentTurn = nxt;
  const np = players.find((p) => p.id === nxt);
  st.banner = np ? `${np.name} 님 차례입니다` : '';
}

function applyAction(st, p, type, amount) {
  if (!['preflop', 'flop', 'turn', 'river'].includes(st.street)) {
    return { error: 'NOT_IN_HAND', message: '진행 중인 판이 없습니다' };
  }
  if (st.currentTurn !== p.id) return { error: 'NOT_YOUR_TURN', message: '내 차례가 아닙니다' };
  if (p.folded || p.allIn) return { error: 'CANNOT_ACT', message: '행동할 수 없습니다' };

  if (type === 'fold') {
    p.folded = true;
    p.acted = true;
    p.badge = '다이';
    p.badgeType = 'fold';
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
      if (p.chips === 0) {
        p.allIn = true;
        p.badge = `올인 ${p.bet}`;
        p.badgeType = 'allin';
      } else {
        p.badge = `콜 ${need}`;
        p.badgeType = 'call';
      }
    }
  } else if (type === 'raise') {
    let target = Math.floor(Number(amount));
    if (!Number.isFinite(target) || target <= p.bet) return { error: 'BAD_AMOUNT', message: '올바른 금액이 아닙니다' };
    const add = Math.min(p.chips, target - p.bet);
    if (add <= 0) return { error: 'BAD_AMOUNT', message: '올바른 금액이 아닙니다' };
    const newBet = p.bet + add;
    if (newBet <= st.currentBet) return { error: 'RAISE_TOO_SMALL', message: '현재 베팅보다 커야 합니다' };
    const diff = newBet - st.currentBet;
    if (diff >= st.minRaise) st.minRaise = diff;
    st.currentBet = newBet;
    for (const o of st.players) {
      if (o.id !== p.id && !o.folded && !o.allIn) o.acted = false;
    }
    p.chips -= add;
    p.bet = newBet;
    p.totalBet += add;
    st.pot += add;
    p.acted = true;
    if (p.chips === 0) {
      p.allIn = true;
      p.badge = `올인 ${p.bet}`;
      p.badgeType = 'allin';
    } else {
      p.badge = `레이즈 ${p.bet}`;
      p.badgeType = 'raise';
    }
  } else {
    return { error: 'BAD_ACTION', message: '알 수 없는 행동입니다' };
  }

  advanceGame(st);
  return { ok: true };
}

function sanitize(st, me) {
  const game = gameOf(st);
  if (game === 'onecard') return sanitizeOneCard(st, me);
  if (game === 'indian') return sanitizeIndian(st, me);
  return sanitizeHoldem(st, me);
}

function sanitizeOneCard(st, me) {
  // 라운드 종료 시에만 점수·순위를 내려준다(진행 중에는 남은 패 정보 노출 방지)
  const showResult = st.street === 'roundover';
  const rankings = showResult && Array.isArray(st.rankings) ? st.rankings : [];
  const rkById = new Map(rankings.map((r) => [r.id, r]));
  const players = st.players.map((p) => {
    const isMe = !!me && p.id === me.id;
    const hand = p.hand || [];
    const rk = rkById.get(p.id) || null;
    return {
      id: p.id,
      name: p.name,
      isMe,
      isHost: !!p.isHost,
      handCount: hand.length,
      // 내 손패만 실제 카드, 다른 플레이어는 장수만(hidden 마스킹)
      hand: isMe ? hand : hand.map(() => ({ hidden: true })),
      out: !!p.out,
      declared: !!p.declared,
      badge: p.badge || '',
      badgeType: p.badgeType || '',
      rank: rk ? rk.rank : null,
      score: rk ? rk.score : null,
    };
  });
  const top = st.discard && st.discard.length ? st.discard[st.discard.length - 1] : null;
  return {
    code: st.code,
    game: 'onecard',
    players,
    myIdx: me ? st.players.findIndex((p) => p.id === me.id) : -1,
    topCard: top,
    deckCount: (st.deck || []).length,
    discardCount: (st.discard || []).length,
    chosenSuit: st.chosenSuit || null,
    direction: st.direction || 1,
    pendingAttack: st.pendingAttack || 0,
    attackLevel: st.attackLevel || 0,
    oneCardPending: st.oneCardPending || null,
    oneCardAt: st.oneCardAt || 0,
    currentTurnId: st.currentTurn,
    street: st.street,
    roundCount: st.roundCount || 0,
    winners: st.winners || [],
    rankings,
    locked: !!st.locked,
    banner: st.banner || '',
  };
}

function sanitizeIndian(st, me) {
  const revealed = st.street === 'showdown';
  const players = st.players.map((p) => {
    const isMe = !!me && p.id === me.id;
    // 핵심 보안: 내 이마의 카드는 쇼다운 전까지 나에게 절대 내려주지 않는다.
    const hideMine = isMe && !revealed;
    return {
      id: p.id,
      name: p.name,
      isMe,
      isHost: !!p.isHost,
      chips: p.chips,
      bet: p.bet || 0,
      folded: !!p.folded,
      allIn: !!p.allIn,
      acted: !!p.acted,
      badge: p.badge || '',
      badgeType: p.badgeType || '',
      hasCard: !!p.card,
      card: p.card && !hideMine ? { r: p.card.r } : null,
      diePenalty: p.diePenalty || 0,
    };
  });
  return {
    code: st.code,
    game: 'indian',
    players,
    myIdx: me ? st.players.findIndex((p) => p.id === me.id) : -1,
    pot: st.pot || 0,
    currentBet: st.currentBet || 0,
    minRaise: st.minRaise || EG.IC_ANTE,
    ante: st.ante || EG.IC_ANTE,
    sb: st.ante || EG.IC_ANTE,
    bb: st.ante || EG.IC_ANTE,
    dealerId: st.dealerId,
    currentTurnId: st.currentTurn,
    street: st.street,
    roundCount: st.roundCount || 0,
    winners: st.winners || [],
    lastDiePenalty: st.lastDiePenalty || null,
    locked: !!st.locked,
    banner: st.banner || '',
  };
}

function sanitizeHoldem(st, me) {
  const isShowdown = st.street === 'showdown';
  const players = st.players.map((p) => {
    const isMe = !!me && p.id === me.id;
    const reveal = isMe || (isShowdown && !p.folded);
    return {
      id: p.id,
      name: p.name,
      isMe,
      chips: p.chips,
      bet: p.bet,
      folded: p.folded,
      allIn: p.allIn,
      badge: p.badge,
      badgeType: p.badgeType,
      isHost: !!p.isHost,
      hand: (p.hand || []).length ? (reveal ? p.hand : p.hand.map(() => ({ hidden: true }))) : [],
    };
  });
  return {
    code: st.code,
    game: 'holdem',
    players,
    myIdx: me ? st.players.findIndex((p) => p.id === me.id) : -1,
    board: st.board,
    dealerId: st.dealerId,
    currentTurnId: st.currentTurn,
    street: st.street,
    pot: st.pot,
    currentBet: st.currentBet,
    minRaise: st.minRaise,
    sb: st.sb,
    bb: st.bb,
    winners: st.winners, // player ids
    winCardKeys: st.winCardKeys,
    locked: !!st.locked,
    banner: st.banner,
    handCount: st.handCount,
  };
}

// ---------- D1 helpers ----------

async function loadRoom(env, code) {
  const row = await env.DB.prepare('SELECT state, version FROM rooms WHERE code = ?').bind(code).first();
  if (!row) return null;
  return { state: JSON.parse(row.state), version: row.version };
}

async function mutateRoom(env, code, fn) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const cur = await loadRoom(env, code);
    if (!cur) return { status: 404, body: { error: 'ROOM_NOT_FOUND', message: '방을 찾을 수 없습니다' } };
    const st = cur.state;
    const out = fn(st);
    if (out && out.error) {
      return { status: out.status || 400, body: { error: out.error, message: out.message || '' } };
    }
    st.updatedAt = Date.now();
    const res = await env.DB.prepare('UPDATE rooms SET state = ?, version = version + 1, updated_at = ? WHERE code = ? AND version = ?')
      .bind(JSON.stringify(st), st.updatedAt, code, cur.version)
      .run();
    const changes = res && res.meta ? res.meta.changes : 0;
    if (changes > 0) return { status: 200, body: out && out.body ? out.body(st) : { ok: true } };
    await new Promise((r) => setTimeout(r, 25 + randomInt(50)));
  }
  return { status: 503, body: { error: 'BUSY', message: '요청이 많아요. 잠시 후 다시 시도해 주세요' } };
}

function tokenFromRequest(request) {
  return request.headers.get('X-Player-Token') || '';
}

async function readBody(request) {
  try {
    return await request.json();
  } catch (_) {
    return {};
  }
}

// ---------- Route handlers ----------

async function createRoom(env, request) {
  const body = await readBody(request);
  const name = cleanName(body.name);
  const game = GAME_TYPES.includes(body.game) ? body.game : 'holdem';
  // prune stale rooms
  await env.DB.prepare('DELETE FROM rooms WHERE updated_at < ?').bind(Date.now() - ROOM_TTL_MS).run().catch(() => {});

  for (let i = 0; i < 12; i++) {
    const code = genRoomCode();
    const exists = await env.DB.prepare('SELECT 1 AS x FROM rooms WHERE code = ?').bind(code).first();
    if (exists) continue;
    const host = newPlayer(name, true);
    const st = newRoomState(code, host, game);
    try {
      await env.DB.prepare('INSERT INTO rooms (code, state, version, created_at, updated_at) VALUES (?, ?, 1, ?, ?)')
        .bind(code, JSON.stringify(st), Date.now(), Date.now())
        .run();
    } catch (_) {
      continue;
    }
    return jsonResp({ code, token: host.token, playerId: host.id, state: sanitize(st, host) });
  }
  return fail('NO_CODE', '방 코드를 만들지 못했어요. 다시 시도해 주세요', 503);
}

async function joinRoom(env, request, code) {
  const body = await readBody(request);
  const token = tokenFromRequest(request);
  const result = await mutateRoom(env, code, (st) => {
    // resume with existing token
    const existing = findPlayer(st, token);
    if (existing) {
      return { body: () => ({ code, token: existing.token, playerId: existing.id, state: sanitize(st, existing) }) };
    }
    if (st.locked) {
      return { error: 'ROOM_LOCKED', message: '방장이 입장을 잠갔습니다', status: 403 };
    }
    if (st.players.length >= MAX_PLAYERS) {
      return { error: 'ROOM_FULL', message: `테이블이 꽉 찼습니다 (최대 ${MAX_PLAYERS}명)`, status: 409 };
    }
    const name = cleanName(body.name);
    const p = newPlayer(name, false);
    const inGame = !['lobby', 'showdown', 'roundover'].includes(st.street);
    if (inGame) {
      if (gameOf(st) === 'onecard') p.out = true;
      else p.folded = true;
      p.badge = '대기';
      p.badgeType = 'check';
    }
    if (st.deck === undefined) st.deck = [];
    st.players.push(p);
    if (st.street === 'lobby') {
      st.banner = `${st.players.length}명 모였어요. 2명 이상이면 시작할 수 있어요!`;
    }
    return { body: () => ({ code, token: p.token, playerId: p.id, state: sanitize(st, p) }) };
  });
  return jsonResp(result.body, result.status);
}

async function getState(env, request, code) {
  const cur = await loadRoom(env, code);
  if (!cur) return fail('ROOM_NOT_FOUND', '방을 찾을 수 없습니다', 404);
  const me = findPlayer(cur.state, tokenFromRequest(request));
  if (tokenFromRequest(request) && !me) return fail('INVALID_TOKEN', '이 방의 플레이어가 아닙니다', 403);
  return jsonResp({ code, state: sanitize(cur.state, me) });
}

async function startGame(env, request, code) {
  const token = tokenFromRequest(request);
  const result = await mutateRoom(env, code, (st) => {
    const me = findPlayer(st, token);
    if (!me) return { error: 'INVALID_TOKEN', message: '이 방의 플레이어가 아닙니다', status: 403 };
    const game = gameOf(st);
    if (game === 'onecard') {
      if (!['lobby', 'roundover'].includes(st.street)) {
        return { body: () => ({ code, state: sanitize(st, me) }) };
      }
      if (st.players.length < 2) return { error: 'NEED_PLAYERS', message: '2명 이상 모이면 시작할 수 있어요' };
      EG.ocStartRound(st, rngFloat);
      return { body: () => ({ code, state: sanitize(st, me) }) };
    }
    if (game === 'indian') {
      if (!['lobby', 'showdown'].includes(st.street)) {
        return { body: () => ({ code, state: sanitize(st, me) }) };
      }
      if (st.players.length < 2) return { error: 'NEED_PLAYERS', message: '2명 이상 모이면 시작할 수 있어요' };
      EG.icStartRound(st, rngFloat);
      return { body: () => ({ code, state: sanitize(st, me) }) };
    }
    if (!['lobby', 'showdown'].includes(st.street)) {
      return { body: () => ({ code, state: sanitize(st, me) }) };
    }
    if (st.players.length < 2) return { error: 'NEED_PLAYERS', message: '2명 이상 모이면 시작할 수 있어요' };
    startNewHand(st);
    return { body: () => ({ code, state: sanitize(st, me) }) };
  });
  return jsonResp(result.body, result.status);
}

async function takeAction(env, request, code) {
  const token = tokenFromRequest(request);
  const body = await readBody(request);
  const result = await mutateRoom(env, code, (st) => {
    const me = findPlayer(st, token);
    if (!me) return { error: 'INVALID_TOKEN', message: '이 방의 플레이어가 아닙니다', status: 403 };
    const game = gameOf(st);
    let out;
    if (game === 'onecard') {
      const t = body.type;
      if (t === 'play') out = EG.ocPlay(st, me.id, body.cardId, body.suit, rngFloat);
      else if (t === 'take') out = EG.ocTake(st, me.id, rngFloat);
      else if (t === 'draw') out = EG.ocDrawOne(st, me.id, rngFloat);
      else if (t === 'onecard' || t === 'declare') out = EG.ocDeclare(st, me.id);
      else if (t === 'catch') out = EG.ocCatch(st, me.id, rngFloat);
      else out = { error: 'BAD_ACTION', message: '알 수 없는 행동입니다' };
    } else if (game === 'indian') {
      out = EG.icAction(st, me.id, body.type, body.amount);
    } else {
      out = applyAction(st, me, body.type, body.amount);
    }
    if (out.error) return out;
    return { body: () => ({ code, state: sanitize(st, me) }) };
  });
  return jsonResp(result.body, result.status);
}

async function leaveRoom(env, request, code) {
  const token = tokenFromRequest(request);
  const result = await mutateRoom(env, code, (st) => {
    const idx = st.players.findIndex((p) => p.token === token);
    if (idx < 0) return { body: () => ({ code, ok: true, left: true }) };
    const game = gameOf(st);
    if (game === 'onecard' || game === 'indian') {
      const leaving = st.players[idx];
      if (game === 'onecard') EG.ocRemovePlayer(st, leaving.id);
      else EG.icRemovePlayer(st, leaving.id);
      return { body: () => ({ code, ok: true, left: true }) };
    }
    const wasTurn = st.currentTurn === st.players[idx].id;
    const inHand = ['preflop', 'flop', 'turn', 'river'].includes(st.street);
    const leaving = st.players[idx];

    if (inHand && !leaving.folded) {
      // keep the seat this hand as a folded dead-money player; remove them next hand
      leaving.folded = true;
      leaving.acted = true;
      leaving.badge = '나감';
      leaving.badgeType = 'fold';
      leaving.leaveAfterHand = true;
      if (wasTurn || st.players.filter((p) => !p.folded).length === 1) advanceGame(st);
    } else {
      st.players.splice(idx, 1);
      if (st.dealerId === leaving.id) st.dealerId = null;
      if (st.players.length < 2) {
        st.street = 'lobby';
        st.board = [];
        st.pot = 0;
        st.currentBet = 0;
        st.currentTurn = null;
        st.winners = [];
        st.winCardKeys = [];
        st.banner = st.players.length === 1 ? '친구가 나갔어요. 다시 모이면 시작!' : '빈 테이블';
      } else if (!['lobby', 'showdown'].includes(st.street)) {
        if (wasTurn) advanceGame(st);
      }
    }
    // prune seats flagged to leave after the hand ended
    if (['lobby', 'showdown'].includes(st.street)) {
      st.players = st.players.filter((p) => !p.leaveAfterHand);
      if (st.dealerId && !st.players.some((p) => p.id === st.dealerId)) st.dealerId = null;
      if (st.players.length < 2 && st.street === 'showdown') {
        st.banner = st.banner || '다음 판을 기다리는 중';
      }
    }
    if (!st.players.length) {
      st.street = 'lobby';
      st.banner = '아무도 없어요';
    }
    return { body: () => ({ code, ok: true, left: true }) };
  });
  return jsonResp(result.body, result.status);
}

async function toggleLock(env, request, code) {
  const token = tokenFromRequest(request);
  const result = await mutateRoom(env, code, (st) => {
    const me = findPlayer(st, token);
    if (!me) return { error: 'INVALID_TOKEN', message: '이 방의 플레이어가 아닙니다', status: 403 };
    if (!me.isHost) return { error: 'FORBIDDEN', message: '방장만 잠글 수 있어요', status: 403 };
    st.locked = !st.locked;
    return { body: () => ({ code, state: sanitize(st, me) }) };
  });
  return jsonResp(result.body, result.status);
}

async function kickPlayer(env, request, code) {
  const token = tokenFromRequest(request);
  const body = await readBody(request);
  const targetId = body.playerId;
  const result = await mutateRoom(env, code, (st) => {
    const me = findPlayer(st, token);
    if (!me) return { error: 'INVALID_TOKEN', message: '이 방의 플레이어가 아닙니다', status: 403 };
    if (!me.isHost) return { error: 'FORBIDDEN', message: '방장만 내보낼 수 있어요', status: 403 };
    const idx = st.players.findIndex((p) => p.id === targetId && !p.isHost);
    if (idx < 0) return { error: 'NOT_FOUND', message: '해당 플레이어를 찾을 수 없어요', status: 404 };
    const target0 = st.players[idx];
    const game = gameOf(st);
    if (game === 'onecard' || game === 'indian') {
      if (game === 'onecard') EG.ocRemovePlayer(st, target0.id);
      else EG.icRemovePlayer(st, target0.id);
      return { body: () => ({ code, state: sanitize(st, me) }) };
    }
    const wasTurn = st.currentTurn === st.players[idx].id;
    const target = st.players[idx];
    st.players.splice(idx, 1);
    if (st.dealerId === target.id) st.dealerId = null;
    if (st.players.length < 2) {
      st.street = 'lobby';
      st.board = [];
      st.pot = 0;
      st.currentBet = 0;
      st.currentTurn = null;
      st.winners = [];
      st.winCardKeys = [];
      st.banner = `${target.name} 님을 내보냈어요. 2명 이상 모이면 시작!`;
    } else if (!['lobby', 'showdown'].includes(st.street)) {
      if (wasTurn || st.players.filter((p) => !p.folded).length === 1) advanceGame(st);
    }
    return { body: () => ({ code, state: sanitize(st, me) }) };
  });
  return jsonResp(result.body, result.status);
}

export async function onRequest(context) {
  const { request, env, params } = context;
  if (!env.DB) return fail('NO_DB', '서버 설정이 아직 완료되지 않았습니다', 500);

  const segs = Array.isArray(params.path) ? params.path : String(params.path || '').split('/').filter(Boolean);
  const method = request.method.toUpperCase();
  const path = segs.join('/');

  try {
    if (path === 'room' && method === 'POST') return await createRoom(env, request);
    if (segs[0] === 'room' && validCode(segs[1])) {
      const code = segs[1].toUpperCase();
      const action = segs[2];
      if (!action && method === 'POST') return await joinRoom(env, request, code);
      if (action === 'join' && method === 'POST') return await joinRoom(env, request, code);
      if (action === 'state' && method === 'GET') return await getState(env, request, code);
      if (action === 'start' && method === 'POST') return await startGame(env, request, code);
      if (action === 'action' && method === 'POST') return await takeAction(env, request, code);
      if (action === 'leave' && method === 'POST') return await leaveRoom(env, request, code);
      if (action === 'lock' && method === 'POST') return await toggleLock(env, request, code);
      if (action === 'kick' && method === 'POST') return await kickPlayer(env, request, code);
    }
    if (path === 'load' && method === 'GET') return jsonResp({ ok: true, version: 1 });
    return fail('NOT_FOUND', '없는 API입니다', 404);
  } catch (e) {
    return jsonResp({ error: 'SERVER_ERROR', message: String(e && e.message ? e.message : e) }, 500);
  }
}
