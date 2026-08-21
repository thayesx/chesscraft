/**
 * Share links must replay to exactly the position they came from.
 *
 * Replay runs the same turn mechanics as live play (shared/game.js), so gems,
 * graveyard, freeze timers and affordability are re-derived rather than trusted.
 */
import { replayGame } from '../shared/game.js'
import { decodeGame, spellToken, parseSpellToken, isSpellToken } from '../shared/notation.js'

const B = 'http://localhost:3000'
const CLIENT = 'replay-test'
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }
const call = async (p, b) => {
  const r = await fetch(B + p, { method: b ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT },
    body: b ? JSON.stringify(b) : undefined })
  const d = await r.json(); if (!r.ok) throw new Error(`${p}: ${d.error}`); return d
}

console.log('TOKEN ROUND-TRIP')
{
  const cases = [
    { type: 'NUDGE', from: 'b2', to: 'c1' },
    { type: 'FREEZE', square: 'c1' },
    { type: 'SWAP', from: 'f1', to: 'g1' },
    { type: 'TELEPORT', to: 'e2' },
    { type: 'REVIVE', piece: 'q', square: 'd8' },
  ]
  for (const c of cases) {
    const t = spellToken(c)
    const back = parseSpellToken(t)
    ok(JSON.stringify(back) === JSON.stringify(c), `${c.type} -> ${t} -> back intact`)
  }
  // The reason Revive is Rv and not Re.
  ok(!isSpellToken('Re1') && !isSpellToken('Rexd4'), 'rook moves to the e-file are not read as spells')
  ok(isSpellToken('RvQd8'), 'but Rv is')
}

console.log('\nA PLAYED GAME REPLAYS EXACTLY')
{
  // Play a real game, casting spells whenever affordable.
  let s = await call('/api/new', { seed: 11, difficulty: 'casual' })
  let casts = 0
  for (let i = 0; i < 70 && !s.status.over; i++) {
    if (s.turn === 'w') {
      const usable = Object.entries(s.shop).find(([, e]) => e.usable)
      if (usable && casts < 4) {
        const [type, e] = usable
        let act
        if (type === 'FREEZE') act = { type, square: e.targets[0] }
        else if (type === 'REVIVE') { const pc = e.pieces.find((x) => x.cost <= s.gems.w); act = { type, piece: pc.piece, square: pc.squares[0] } }
        else if (type === 'SWAP') { const a = e.squares[0]; act = { type, from: a, to: e.partners[a][0] } }
        else if (type === 'NUDGE') { const f = e.sources[0]; act = { type, from: f, to: e.targetsBySource[f][0] } }
        else act = { type, to: e.squares[0] }
        s = await call('/api/move', { spell: act })
        casts++
        continue
      }
      if (!s.moves.length) break
      const caps = s.moves.filter((m) => m.san && m.san.includes('x'))
      const m = caps[0] || s.moves[0]
      s = await call('/api/move', { from: m.from, to: m.to, promotion: 'q' })
    } else s = await call('/api/ai', {})
  }

  ok(casts > 0, `the game contains ${casts} spell cast(s)`)
  ok(s.notation.length === s.history.length, 'notation and display history are the same length')

  const link = s.notation.join(',')
  console.log(`     ${link.slice(0, 96)}${link.length > 96 ? '…' : ''}`)

  const { frames, errors } = replayGame(decodeGame(link))
  ok(errors.length === 0, `replays with no errors${errors.length ? ': ' + JSON.stringify(errors[0]) : ''}`)
  ok(frames.length === s.notation.length + 1, `one frame per turn plus the start (${frames.length})`)

  const last = frames[frames.length - 1]
  ok(last.fen === s.fen, 'final position matches the live game exactly')
  ok(last.gems.w === s.gems.w && last.gems.b === s.gems.b,
     `gems re-derived correctly (w${last.gems.w}/${s.gems.w} b${last.gems.b}/${s.gems.b})`)
  ok(JSON.stringify(last.captured) === JSON.stringify(s.captured), 'graveyard re-derived correctly')
  ok(JSON.stringify(last.history) === JSON.stringify(s.history), 'display notation reproduced')
  ok(last.status.text === s.status.text, `status matches ("${last.status.text}")`)
}

console.log('\nEVERY FRAME IS A REAL POSITION')
{
  const { frames } = replayGame(decodeGame('e4,e5,Nf3,Nc6,Bc4,Nf6'))
  ok(frames.length === 7, 'start plus six turns')
  ok(frames[0].history.length === 0, 'frame 0 is the initial position')
  ok(frames[3].history.join(' ') === 'e4 e5 Nf3', 'frame 3 has exactly three turns played')
  ok(frames.every((f, i) => f.ply === i), 'ply advances one per frame')
  ok(frames.every((f) => typeof f.fen === 'string' && f.fen.split(' ').length >= 4), 'every frame carries a valid FEN')
}

console.log('\nBAD LINKS FAIL CLEANLY')
{
  const bad = replayGame(decodeGame('e4,e5,Qxf7'))
  ok(bad.errors.length === 1, 'an impossible move is rejected')
  ok(/Unreadable|Illegal/.test(bad.errors[0].error), `with a clear reason ("${bad.errors[0].error}")`)
  ok(bad.frames.length === 3, 'and the frames up to that point are still usable')

  const broke = replayGame(decodeGame('e4,Frzz'))
  ok(broke.errors.length === 1, 'a malformed spell token is rejected')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
