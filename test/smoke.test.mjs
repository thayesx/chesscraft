/** Plays full games to shake out crashes, rule violations and slow paths. */
const B = 'http://localhost:3000'
// Each suite plays in its own game; without an id the server would hand out a
// fresh board on every single request.
const CLIENT = 'smoke-test'
const post = async (p, b = {}) => {
  const t0 = Date.now()
  const r = await fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT }, body: JSON.stringify(b) })
  const d = await r.json(); if (!r.ok) throw new Error(`${p}: ${d.error}`)
  d._ms = Date.now() - t0
  return d
}

const seed = Number(process.argv[2] || 7)
let s = await post('/api/new', { seed, humanColor: 'w' })
let humanBuys = 0, aiBuys = 0, slowest = 0, slowestWhat = ''
const bought = {}

for (let turn = 0; turn < 70 && !s.status.over; turn++) {
  if (s.turn === 'w') {
    // Spend when we can, otherwise capture, otherwise anything.
    const affordable = Object.entries(s.shop).filter(([, e]) => e.usable)
    // With no legal moves but gems in hand, buying is the ONLY legal turn.
    if (affordable.length && (turn % 3 === 0 || !s.moves.length)) {
      const [type, entry] = affordable[Math.floor(Math.random() * affordable.length)]
      let act
      if (type === 'FREEZE') act = { type, square: entry.targets[0] }
      else if (type === 'REVIVE') { const p = entry.pieces.find((x) => x.cost <= s.gems.w); act = { type, piece: p.piece, square: p.squares[0] } }
      else if (type === 'SWAP') { const a = entry.squares[0]; act = { type, from: a, to: entry.partners[a][0] } }
      else if (type === 'NUDGE') { const f = entry.sources[0]; act = { type, from: f, to: entry.targetsBySource[f][0] } }
    else act = { type, to: entry.squares[0] } // TELEPORT
      s = await post('/api/move', { spell: act })
      humanBuys++; bought[type] = (bought[type] || 0) + 1
      if (s._ms > slowest) { slowest = s._ms; slowestWhat = `human ${type}` }
      continue
    }
    if (!s.moves.length) { s = await post('/api/pass', {}); continue }
    const cap = s.moves.find((m) => m.san && m.san.includes('x'))
    const m = cap || s.moves[Math.floor(Math.random() * s.moves.length)]
    s = await post('/api/move', { from: m.from, to: m.to, promotion: 'q' })
  } else {
    const before = s.gems.b
    s = await post('/api/ai', {})
    if (s.gems.b < before) { aiBuys++; const c = s.lastAi?.chosen?.type; if (c) bought[c] = (bought[c] || 0) + 1 }
  }
  if (s._ms > slowest) { slowest = s._ms; slowestWhat = s.turn === 'w' ? 'ai turn' : 'human move' }
}

console.log(`  seed ${seed}`)
console.log(`  status:        ${s.status.text || 'in progress'}`)
console.log(`  plies:         ${s.ply}   move list: ${s.history.length}`)
console.log(`  gems:        w=${s.gems.w} b=${s.gems.b}`)
console.log(`  purchases:     human ${humanBuys}, engine ${aiBuys}  ${JSON.stringify(bought)}`)
console.log(`  slowest req:   ${slowest}ms (${slowestWhat})`)
console.log(`  tail:          ${s.history.slice(-8).join('  ')}`)
const sync = s.history.length === s.ply
console.log(`  ${sync ? '✓' : '✗'} move list in sync with ply count`)
process.exit(sync ? 0 : 1)
