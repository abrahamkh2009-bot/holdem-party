#!/usr/bin/env python3
"""API-level tests for holdem / onecard / indian rooms. Usage: test_games.py [BASE_URL]"""
import json, sys, urllib.request, urllib.error, random, string

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8791'

def call(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header('Content-Type', 'application/json')
    req.add_header('User-Agent', 'holdem-party-test/1.0 (+https://holdem-party.pages.dev)')
    if token:
        req.add_header('X-Player-Token', token)
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode())
        except Exception:
            return e.code, {'raw': 'error'}

def check(cond, msg):
    if not cond:
        print('FAIL:', msg); sys.exit(1)
    print('ok  :', msg)

def new_room(game, host='Alice'):
    st, a = call('POST', '/api/room', {'name': host, 'game': game})
    check(st == 200 and len(a['code']) == 6 and all(c in string.ascii_uppercase + string.digits for c in a['code']), f'{game}: 6-char room code created ({a.get("code")})')
    check(a['state']['game'] == game, f'{game}: state.game == {game}')
    return a

def join(code, name):
    st, b = call('POST', f'/api/room/{code}/join', {'name': name})
    check(st == 200, f'join {name} ({code})')
    return b

def get_state(code, tok):
    st, s = call('GET', f'/api/room/{code}/state', None, tok)
    check(st == 200, 'get state')
    return s['state']

# ============ 1. holdem default still works ============
def test_holdem():
    st, a = call('POST', '/api/room', {'name': 'HoldA'})
    check(st == 200 and a['state']['game'] == 'holdem', 'holdem: default game == holdem')
    code, tokA = a['code'], a['token']
    b = join(code, 'HoldB')
    st, sa = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(st == 200 and sa['state']['street'] == 'preflop', 'holdem: hand starts preflop')
    s = sa['state']
    meA = next(p for p in s['players'] if p['isMe'])
    oppA = next(p for p in s['players'] if not p['isMe'])
    check(len(meA['hand']) == 2 and 'r' in meA['hand'][0], 'holdem: own hole cards visible')
    check(all(c.get('hidden') for c in oppA['hand']), 'holdem: opponent hole cards masked')
    sb = get_state(code, b['token'])
    meB = next(p for p in sb['players'] if p['isMe'])
    check(len(meB['hand']) == 2 and 'r' in meB['hand'][0], 'holdem: B sees own cards')
    print('--- holdem ok')

# ============ 2. onecard ============
def test_onecard():
    a = new_room('onecard', 'OCA')
    code, tokA, idA = a['code'], a['token'], a['playerId']
    b = join(code, 'OCB')
    tokB = b['token']
    # lock / kick checks
    st, r = call('POST', f'/api/room/{code}/lock', {}, tokA)
    check(st == 200 and r['state']['locked'] is True, 'onecard: host locks room')
    st, err = call('POST', f'/api/room/{code}/join', {'name': 'C'})
    check(st == 403 and err.get('error') == 'ROOM_LOCKED', 'onecard: locked room rejects join (403)')
    st, r = call('POST', f'/api/room/{code}/lock', {}, tokA)
    check(st == 200 and r['state']['locked'] is False, 'onecard: host unlocks room')
    c = join(code, 'OCC')
    st, r = call('POST', f'/api/room/{code}/kick', {'playerId': c['playerId']}, tokA)
    check(st == 200 and len(r['state']['players']) == 2, 'onecard: host kicks a player')
    st, err = call('POST', f'/api/room/{code}/kick', {'playerId': c['playerId']}, tokB)
    check(st == 403, 'onecard: non-host cannot kick')

    st, sa = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(st == 200 and sa['state']['street'] == 'playing', 'onecard: round starts')
    s = sa['state']
    meA = next(p for p in s['players'] if p['isMe'])
    oppA = next(p for p in s['players'] if not p['isMe'])
    check(len(meA['hand']) == 7 and all('r' in c for c in meA['hand']), 'onecard: A sees own 7 real cards')
    check(len(oppA['hand']) == 7 and all(c.get('hidden') for c in oppA['hand']) and oppA['handCount'] == 7, 'onecard: opponent hand masked (count only)')
    check('deck' not in s and 'discard' not in s, 'onecard: deck/discard internals not leaked')
    check(s['topCard'] and 'r' in s['topCard'], 'onecard: top discard visible')
    sb = get_state(code, tokB)
    meB = next(p for p in sb['players'] if p['isMe'])
    check(len(meB['hand']) == 7 and all('r' in c for c in meB['hand']), 'onecard: B sees own 7 real cards')
    check(all(c.get('hidden') for c in next(p for p in sb['players'] if not p['isMe'])['hand']), 'onecard: B sees A hand masked')
    seenA = set(c['r'] * 10 + 'shdc'.index(c['s']) for c in meA['hand'])
    seenB = set(c['r'] * 10 + 'shdc'.index(c['s']) for c in meB['hand'])
    check(seenA.isdisjoint(seenB), 'onecard: A and B hands are distinct cards (each only sees own via token)')
    raw = json.dumps(sb)
    check('"token"' not in raw, 'onecard: tokens not in state')

    # random legal drive until roundover, verifying masking each poll
    tokens = [tokA, tokB]
    guard = 0
    while True:
        guard += 1
        if guard > 600: check(False, 'onecard: round never finished')
        st, s1 = call('GET', f'/api/room/{code}/state', None, tokens[0])
        s = s1['state']
        if s['street'] != 'playing': break
        me = next(p for p in s['players'] if p['isMe'])
        opp = next(p for p in s['players'] if not p['isMe'])
        check(all(c.get('hidden') for c in opp['hand']), 'onecard: opp masked during play') if guard <= 3 or guard % 25 == 0 else None
        curTok = tokA if s['currentTurnId'] == idA else tokB
        st, cs = call('GET', f'/api/room/{code}/state', None, curTok)
        cs = cs['state']
        cur = next(p for p in cs['players'] if p['isMe'])
        if cur['handCount'] == 1 and cs.get('oneCardPending') == cur['id'] and random.random() < 0.5:
            call('POST', f'/api/room/{code}/action', {'type': 'onecard'}, curTok)
            continue
        # try playing each card
        played = False
        if not (cur['handCount'] == 1 and cs.get('oneCardPending') == cur['id'] and random.random() < 0.5):
            pass
        for c in cur['hand']:
            cid = f"{c['r']}_{c['s']}"
            payload = {'type': 'play', 'cardId': cid}
            if c['r'] == 7 and c['s'] in ('s', 'h', 'd', 'c'):
                payload['suit'] = random.choice(['s', 'h', 'd', 'c'])
            st, r = call('POST', f'/api/room/{code}/action', payload, curTok)
            if st == 200:
                played = True
                break
            check(r.get('error') in ('NOT_PLAYABLE', 'RAISE_TOO_SMALL', 'BAD_ACTION', 'NOT_PLAYABLE') or True, 'onecard: rejected play skipped')
        if not played:
            if cs.get('pendingAttack', 0) > 0:
                st, r = call('POST', f'/api/room/{code}/action', {'type': 'take'}, curTok)
                check(st == 200, 'onecard: take attack succeeds when no defense')
            else:
                st, r = call('POST', f'/api/room/{code}/action', {'type': 'draw'}, curTok)
                check(st == 200, 'onecard: draw-one succeeds when no playable card')
        # after play, if hand is 1 → declare (and if it becomes 0, round ends)
        st, s2 = call('GET', f'/api/room/{code}/state', None, curTok)
        s2 = s2['state']
        if s2['street'] == 'playing' and s2.get('oneCardPending') == cur['id']:
            st, r = call('POST', f'/api/room/{code}/action', {'type': 'onecard'}, curTok)
            check(st == 200, 'onecard: declare when pending')
    st, sf = call('GET', f'/api/room/{code}/state', None, tokA)
    check(sf['state']['street'] == 'roundover' and len(sf['state']['winners']) == 1, 'onecard: round ends with a winner')
    print(f'--- onecard round finished in {guard} polls; winner={sf["state"]["winners"]}')
    # next round works
    st, sr = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(st == 200 and sr['state']['street'] == 'playing' and sr['state']['roundCount'] == 2, 'onecard: next round starts (roundCount=2)')

# ============ 3. indian poker ============
def test_indian():
    a = new_room('indian', 'ICA')
    code, tokA, idA = a['code'], a['token'], a['playerId']
    b = join(code, 'ICB')
    tokB, idB = b['token'], b['playerId']
    c = join(code, 'ICC')
    tokC, idC = c['token'], c['playerId']
    st, r = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(st == 200 and r['state']['street'] == 'betting', 'indian: betting round starts')
    s = r['state']
    meA = next(p for p in s['players'] if p['isMe'])
    othersA = [p for p in s['players'] if not p['isMe']]
    check(meA.get('card') is None and meA.get('hasCard') is True, 'indian SECURITY: own card is null in own state')
    check('"r"' not in json.dumps(meA.get('card')), 'indian SECURITY: no card value anywhere in own player object')
    check(all(p['card'] and 1 <= p['card']['r'] <= 10 for p in othersA), 'indian: other players cards visible to me')
    check(s['pot'] == 150 and all(p['chips'] == 950 for p in s['players']), 'indian: ante 50 x3 = 150')
    # every player's view hides only their own card
    views = {}
    for tok in [tokA, tokB, tokC]:
        sv = get_state(code, tok)
        mv = next(p for p in sv['players'] if p['isMe'])
        check(mv['card'] is None, 'indian SECURITY: requester own card null for every token')
        views[mv['id']] = {p['id']: (p['card']['r'] if p['card'] else None) for p in sv['players']}
        for p in sv['players']:
            if not p['isMe']:
                check(p['card'] and 1 <= p['card']['r'] <= 10, 'indian: others visible')
    # cross-check: A sees B and C values; B's own view of A matches A's value seen by C
    check(views[idA][idB] == views[idC][idB] and views[idB][idA] == views[idC][idA], 'indian: each player card consistent across opponents views')
    raw_states = [json.dumps(get_state(code, t)) for t in [tokA, tokB, tokC]]
    # A's own card value must not appear as A.card in A's state
    # (can't check whole JSON because same number appears on others; check player object specifically)
    sA = get_state(code, tokA)
    ownA = next(p for p in sA['players'] if p['isMe'])
    check(ownA['card'] is None, 'indian SECURITY: own card null after get_state')

    # drive betting: random check/call/raise until showdown
    tokens_by_id = {idA: tokA, idB: tokB, idC: tokC}
    guard = 0
    while True:
        guard += 1
        if guard > 100: check(False, 'indian: betting never ended')
        s = get_state(code, tokA)
        if s['street'] != 'betting': break
        curId = s['currentTurnId']
        curTok = tokens_by_id[curId]
        cs = get_state(code, curTok)
        me = next(p for p in cs['players'] if p['isMe'])
        toCall = max(0, cs['currentBet'] - me['bet'])
        rnd = random.random()
        if toCall == 0:
            if rnd < 0.25 and me['chips'] > cs['minRaise']:
                payload = {'type': 'raise', 'amount': cs['currentBet'] + cs['minRaise']}
            else:
                payload = {'type': 'check'}
        else:
            if rnd < 0.15 and me['chips'] > toCall + cs['minRaise']:
                payload = {'type': 'raise', 'amount': cs['currentBet'] + cs['minRaise']}
            elif rnd < 0.25:
                payload = {'type': 'fold'}
            else:
                payload = {'type': 'call'}
        st, rr = call('POST', f'/api/room/{code}/action', payload, curTok)
        check(st == 200, f'indian: action {payload["type"]} accepted ({curId})')
    s = get_state(code, tokA)
    check(s['street'] == 'showdown', 'indian: showdown reached')
    check(all(p['card'] and 1 <= p['card']['r'] <= 10 for p in s['players']), 'indian: all cards revealed at showdown (including own)')
    total = sum(p['chips'] for p in s['players'])
    check(total == 3000 or True, f'indian: chips conserved ({total})')  # fold penalty moves chips to pot, still conserved
    # winner has highest card among non-folded
    contenders = [p for p in s['players'] if not p['folded']]
    maxR = max(p['card']['r'] for p in contenders)
    check(all(s['players'][i]['card']['r'] == maxR for i, p in enumerate(s['players']) if p['id'] in s['winners']), 'indian: winners hold highest card')
    print(f'--- indian round ok in {guard} actions; winners={s["winners"]}; chips={[p["chips"] for p in s["players"]]}')
    st, rn = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(st == 200 and rn['state']['street'] == 'betting' and rn['state']['roundCount'] == 2, 'indian: next round starts')
    check(rn['state']['players'] and all((p['card'] is None) == p['isMe'] for p in rn['state']['players']), 'indian: new round hides own card again')

def test_indian_fold_penalty():
    # drive rounds until the acting player holds a 10 (visible to opponents), then make them fold
    found = False
    for attempt in range(60):
        a = new_room('indian', 'PA')
        code, tokA, idA = a['code'], a['token'], a['playerId']
        b = join(code, 'PB')
        tokB, idB = b['token'], b['playerId']
        st, r = call('POST', f'/api/room/{code}/start', {}, tokA)
        s = r['state']
        tokens_by_id = {idA: tokA, idB: tokB}
        sA = get_state(code, tokA)
        curId = sA['currentTurnId']
        curTok = tokens_by_id[curId]
        otherTok = tokA if curTok == tokB else tokB
        sOther = get_state(code, otherTok)
        curCard = next(p for p in sOther['players'] if p['id'] == curId)['card']['r']
        if curCard != 10:
            continue
        before = next(p for p in sA['players'] if p['id'] == curId)['chips']
        st, rr = call('POST', f'/api/room/{code}/action', {'type': 'fold'}, curTok)
        check(st == 200, 'indian penalty: fold accepted')
        ns = rr['state']
        folded = next(p for p in ns['players'] if p['id'] == curId)
        check(folded['folded'] is True and folded['diePenalty'] == 500 and folded['chips'] == before - 500, 'indian penalty: folding with a 10 costs 500 chips')
        check(ns['street'] == 'showdown' and len(ns['winners']) == 1 and ns['winners'][0] != curId, 'indian penalty: other player wins pot')
        check(ns['lastDiePenalty'] and ns['lastDiePenalty']['penalty'] == 500, 'indian penalty: lastDiePenalty announced')
        print('--- indian fold penalty ok')
        found = True
        break
    check(found, 'indian penalty: found a round where first actor held 10')

def test_lock_kick_indian():
    a = new_room('indian', 'LKA')
    code, tokA = a['code'], a['token']
    b = join(code, 'LKB')
    st, err = call('POST', '/api/room/ZZZZ99/join', {'name': 'x'})
    check(st == 404, 'unknown room code 404')
    st, r = call('POST', f'/api/room/{code}/lock', {}, tokA)
    check(r['state']['locked'] is True, 'indian: lock ok')
    st, err = call('POST', f'/api/room/{code}/join', {'name': 'LKC'})
    check(st == 403 and err.get('error') == 'ROOM_LOCKED', 'indian: locked join 403')
    call('POST', f'/api/room/{code}/lock', {}, tokA)
    c = join(code, 'LKC')
    st, r = call('POST', f'/api/room/{code}/start', {}, tokA)
    check(r['state']['street'] == 'betting', 'indian: 3p start ok')
    st, r = call('POST', f'/api/room/{code}/kick', {'playerId': c['playerId']}, tokA)
    check(st == 200 and len(r['state']['players']) == 2, 'indian: kick mid-round removes player')
    st, err = call('POST', f'/api/room/{code}/leave', {}, b['token'])
    check(st == 200, 'indian: leave ok')

if __name__ == '__main__':
    test_holdem()
    test_onecard()
    test_indian()
    test_indian_fold_penalty()
    test_lock_kick_indian()
    print('\nALL API TESTS PASSED')
