#!/usr/bin/env python3
import json, sys, urllib.request, urllib.error, time

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8788'

def call(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header('Content-Type', 'application/json')
    if token:
        req.add_header('X-Player-Token', token)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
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

# 1) create room
st, a = call('POST', '/api/room', {'name': 'Alice'})
check(st == 200 and len(a['code']) == 4 and a['code'].isdigit(), f"create room code={a.get('code')}")
code, tokA, idA = a['code'], a['token'], a['playerId']
check(len(tokA) == 32, 'player token is 32 hex chars')
check(a['state']['players'][0]['isMe'] is True, 'host isMe')

# 2) join Bob
st, b = call('POST', f'/api/room/{code}/join', {'name': 'Bob'})
check(st == 200 and b['token'] != tokA, 'join room bob')
tokB, idB = b['token'], b['playerId']

# 3) join with same token resumes
st, b2 = call('POST', f'/api/room/{code}/join', {'name': 'Bob'}, tokB)
check(st == 200 and b2['token'] == tokB and len(b2['state']['players']) == 2, 'rejoin with token resumes same seat')

# 4) start hand
st, sa = call('POST', f'/api/room/{code}/start', {}, tokA)
check(st == 200 and sa['state']['street'] == 'preflop', 'hand started (preflop)')
s = sa['state']
check(s['handCount'] == 1, 'handCount 1')
meA = next(p for p in s['players'] if p['isMe'])
oppA = next(p for p in s['players'] if not p['isMe'])
check(len(meA['hand']) == 2 and 'r' in meA['hand'][0] and 's' in meA['hand'][0], 'Alice sees own hole cards')
check(all(c.get('hidden') for c in oppA['hand']), 'Bob hole cards masked for Alice')
check('deck' not in s and 'token' not in json.dumps([{k: v for k, v in p.items() if k != 'name'} for p in s['players']]), 'deck and tokens not leaked in state')

st, sb = call('GET', f'/api/room/{code}/state', None, tokB)
sB = sb['state']
meB = next(p for p in sB['players'] if p['isMe'])
oppB = next(p for p in sB['players'] if not p['isMe'])
check(len(meB['hand']) == 2 and 'r' in meB['hand'][0], 'Bob sees own hole cards')
check(all(c.get('hidden') for c in oppB['hand']), 'Alice hole cards masked for Bob')

# wrong token rejected
st, err = call('GET', f'/api/room/{code}/state', None, 'deadbeef' * 4)
check(st == 403, 'invalid token rejected (403)')

# 5) blinds posted: 2-player => dealer=Alice SB10, Bob BB20; Alice to act
check(s['pot'] == 30, f'pot after blinds = 30 (got {s["pot"]})')
check(s['currentTurnId'] == idA, 'heads-up preflop: dealer/SB acts first')
check(not s['players'][0].get('chips') is None, 'chips present')

# Bob tries to act out of turn
st, err = call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokB)
check(st == 400 and err.get('error') == 'NOT_YOUR_TURN', 'out-of-turn action rejected')

# Alice raises to 60
st, r = call('POST', f'/api/room/{code}/action', {'type': 'raise', 'amount': 60}, tokA)
s = r['state']
check(st == 200 and s['currentBet'] == 60 and s['pot'] == 80, f'raise to 60 -> pot {s["pot"]}')
check(s['currentTurnId'] == idB, 'turn passes to Bob')

# Bob calls
st, r = call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokB)
s = r['state']
check(s['street'] == 'flop' and len(s['board']) == 3 and s['pot'] == 120, f'flop dealt, pot {s["pot"]}')
check(s['currentTurnId'] == idB, 'heads-up postflop: BB (Bob) acts first')
# board cards visible to both
check(len(s['board']) == 3, 'board has 3 cards')

# check-check on flop
call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokB)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokA)
s = r['state']
check(s['street'] == 'turn' and len(s['board']) == 4, 'turn dealt')
call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokB)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokA)
s = r['state']
check(s['street'] == 'river' and len(s['board']) == 5, 'river dealt')
call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokB)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'check'}, tokA)
s = r['state']
check(s['street'] == 'showdown', 'showdown reached')
total = sum(p['chips'] for p in s['players'])
check(total == 2000, f'chips conserved at showdown ({total})')
check(any(p['isMe'] and 'r' in p['hand'][0] for p in s['players']), 'own cards at showdown')
opp = next(p for p in s['players'] if not p['isMe'])
check(not opp['folded'] and 'r' in opp['hand'][0], 'opponent hand revealed at showdown')
check(len(s['winners']) >= 1, f'winners recorded: {s["winners"]}')

# 6) next hand: dealer rotates to Bob
st, r = call('POST', f'/api/room/{code}/start', {}, tokB)
s = r['state']
check(s['street'] == 'preflop' and s['handCount'] == 2, 'hand 2 started')
check(s['dealerId'] == idB, 'dealer rotates to Bob')
# Bob SB (dealer), Alice BB → Bob acts first preflop
check(s['currentTurnId'] == idB, 'hand2 heads-up: SB (Bob) first')
# Bob folds
st, r = call('POST', f'/api/room/{code}/action', {'type': 'fold'}, tokB)
s = r['state']
check(s['street'] == 'showdown' and s['winners'] == [idA], 'fold ends hand; Alice wins')
total = sum(p['chips'] for p in s['players'])
check(total == 2000, f'chips conserved after fold ({total})')

# 7) 3rd player joins + 3-player hand
st, c = call('POST', f'/api/room/{code}/join', {'name': 'Carol'})
check(st == 200 and len(c['state']['players']) == 3, 'Carol joins (3 players)')
tokC, idC = c['token'], c['playerId']
st, r = call('POST', f'/api/room/{code}/start', {}, tokA)
s = r['state']
check(s['handCount'] == 3 and s['street'] == 'preflop', '3-player hand started')
# dealer should be Carol (next after Bob)
check(s['dealerId'] == idC, 'dealer rotates to Carol')
# 3 players: SB = next(dealer) = Alice, BB = next = Bob, first = Carol
check(s['currentTurnId'] == idC, '3-player preflop: player after BB (Carol) acts first')
# Carol calls 20, Alice calls 10 (SB has 10 in, need 10), Bob checks (BB 20)
call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokC)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokA)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokB)
s = r['state']
check(s['street'] == 'flop' and s['pot'] == 60, f'3-player flop, pot {s["pot"]} (got {s["pot"]})')
check(s['currentTurnId'] == idA, 'postflop first to act is next after dealer (Alice)')
# active player check/folllow: Alice bets 100, Bob folds, Carol calls
call('POST', f'/api/room/{code}/action', {'type': 'raise', 'amount': 100}, tokA)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'fold'}, tokB)
st, r = call('POST', f'/api/room/{code}/action', {'type': 'call'}, tokC)
s = r['state']
check(s['street'] == 'turn' and s['pot'] == 260 and s['currentBet'] == 0, f'turn dealt, pot {s["pot"]}')
check(s['currentTurnId'] == idA, 'turn first to act after dealer (Carol) -> Alice')
# Carol leaves mid-hand: should be folded, then Alice is only one left -> Alice wins
st, r = call('POST', f'/api/room/{code}/leave', {}, tokC)
check(st == 200, 'leave during hand ok')
# fetch state from Alice's token
st, r = call('GET', f'/api/room/{code}/state', None, tokA)
s = r['state']
check(s['street'] == 'showdown' and s['winners'] == [idA], f'leaver folds; Alice wins pot (street={s["street"]}, winners={s["winners"]})')
total = sum(p['chips'] for p in s['players'])
check(total == 2120 and len(s['players']) == 2, f'leaver removed, chips conserved among remaining ({total}, {len(s["players"])} players)')

# next hand prunes leaver
st, r = call('POST', f'/api/room/{code}/start', {}, tokA)
s = r['state']
check(len(s['players']) == 2 and all(p['name'] != 'Carol' for p in s['players']), 'leaver pruned at next hand')

# 8) room not found
st, err = call('GET', '/api/room/0000/state', None, tokA)
check(st == 404, 'unknown room 404')

# 9) name sanitized/escaped length
st, d = call('POST', '/api/room', {'name': '<script>alert(1)</script>verylongname'})
nm = d['state']['players'][0]['name']
check(st == 200 and '<' not in nm and '>' not in nm and len(nm) <= 10, f'name sanitized: {nm!r}')

print('\nALL API TESTS PASSED')
