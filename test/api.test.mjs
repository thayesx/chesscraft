const B = 'http://localhost:3000'
// Each suite plays in its own game; without an id the server would hand out a
// fresh board on every single request.
const CLIENT = 'api-test'
const post = async (p, b = {}) => {
  const r = await fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT }, body: JSON.stringify(b) })
  const d = await r.json(); if (!r.ok) throw new Error(d.error); return d
}
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

/**
 * Play one turn for whichever side is to move, preferring captures so gems
 * accumulate. Returns null once the game ends -- random play can reach mate
 * mid-loop, and reading s.moves[0] on a finished game is how this test used to
 * fail intermittently.
 */
async function step(st) {
  if (st.status.over) return null
  if (st.turn !== 'w') return post('/api/ai', {})
  if (!st.moves.length) {
    try { return await post('/api/pass', {}) } catch { return null }
  }
  // Deterministic: prefer the most valuable capture, else the first legal move.
  // Random play made this test skip its own assertions on some runs.
  const caps = st.moves.filter((m) => m.san && m.san.includes('x'))
  const m = caps[0] || st.moves[0]
  return post('/api/move', { from: m.from, to: m.to, promotion: 'q' })
}

console.log('GEMS ECONOMY')
let s = await post('/api/new', { seed: 11, humanColor: 'w' })
ok(s.gems.w === 0 && s.gems.b === 0, 'both sides start on 0 gems')
ok(Object.keys(s.shop).length === 5, 'shop lists 5 spells')
ok(!Object.values(s.shop).some((e) => e.usable), 'nothing is usable at 0 gems')

// Play into a capture: 1.e4 d5 2.exd5 -- white takes a pawn.
for (const [from, to] of [['e2', 'e4']]) s = await post('/api/move', { from, to })
s = await post('/api/ai', {})
let guard = 0
while (!s.gems.w && guard++ < 30) {
  const next = await step(s)
  if (!next) break
  s = next
}
ok(s.gems.w > 0, `white earned gems from a capture (${s.gems.w}pt)`)
const capEvent = s.events.find((e) => e.kind === 'capture')
ok(Boolean(capEvent), `capture logged with its payout (+${capEvent?.gems}pt)`)

console.log('\nBUYING')
// Hand white enough gems by playing on until something is affordable.
guard = 0
// The cheapest spell is 3 gems since the Phase 2 re-pricing, so the fixture
// needs a longer runway to afford anything.
// Usability must hold ON white's turn: the shop can read usable during the
// engine's turn and then be revoked by its reply (a check narrows every spell's
// legal targets) -- which made this fixture flaky once the re-pricing stretched
// the game past that window.
while (guard++ < 120 && !(s.turn === 'w' && Object.values(s.shop).some((e) => e.usable))) {
  const next = await step(s)
  if (!next) break
  s = next
}

// `usable`, not `affordable`: having the gems does not mean a legal target exists.
const affordable = Object.entries(s.shop).filter(([, e]) => e.usable)
ok(affordable.length > 0, 'reached a usable spell (this section must not be skipped)')
{
  const [type, entry] = affordable[0]
  const before = { pts: s.gems.w, turn: s.turn, ply: s.ply, hist: s.history.length }
  let act
  if (type === 'FREEZE') act = { type, square: entry.targets[0] }
  // `usable` means SOME piece is affordable -- not necessarily the first one.
  else if (type === 'REVIVE') { const p = entry.pieces.find((x) => x.cost <= s.gems.w); act = { type, piece: p.piece, square: p.squares[0] } }
  else if (type === 'SWAP') { const a = entry.squares[0]; act = { type, from: a, to: entry.partners[a][0] } }
  else if (type === 'NUDGE') { const f = entry.sources[0]; act = { type, from: f, to: entry.targetsBySource[f][0] } }
    else act = { type, to: entry.squares[0] } // TELEPORT

  let rejected = false
  try { await post('/api/move', { spell: act, from: 'a2', to: 'a3' }) } catch { rejected = true }
  ok(rejected, 'spell combined with a move is rejected')

  const after = await post('/api/move', { spell: act })
  const cost = before.pts - after.gems.w
  ok(cost > 0, `${type} charged ${cost}pt (${before.pts} -> ${after.gems.w})`)
  ok(after.turn !== before.turn, 'turn passed to the opponent')
  ok(after.ply === before.ply + 1, 'ply advanced by exactly one')
  ok(after.history.length === before.hist + 1, 'purchase occupies one move-list slot')
  console.log(`  move list tail: ${after.history.slice(-3).join('  ')}`)

  // Overspending is refused.
  let broke = false
  try { await post('/api/move', { spell: { type: 'SWAP', from: 'a1', to: 'h1' } }) } catch (e) { broke = /gems|swap|turn/i.test(e.message) }
  ok(broke, 'an unaffordable or illegal purchase is refused')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
