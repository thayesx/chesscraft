/**
 * Phase 1b: stratified spell preference.
 *
 * Which spell measures best, with gems no object, broken down by game phase and
 * by who is winning. The aggregate number hides the answer: a spell at 3%
 * overall that owns "losing, endgame" is well-designed; a spell that is first
 * everywhere is overpowered; a spell that is first nowhere is dead.
 *
 *   node tools/preference.mjs [positions] [depth]
 */
import './harness.mjs'
import os from 'node:os'
import { Chess } from 'chess.js'
import { EnginePool } from '../server/engine.js'
import { createGame, playMove, statusOf } from '../shared/game.js'
import { legalMoves, SPELL_ORDER, SPELL_TYPES, boardMap } from '../shared/spells.js'
import { rankSpells, measureProfile } from './measure.mjs'
import { rng } from './selfplay.mjs'

const N = Number(process.argv[2] || 120)
const DEPTH = Number(process.argv[3] || 6)
const pool = new EnginePool({ size: Math.max(2, Math.min(8, os.cpus().length - 1)), threads: 1, hashMb: 32 })
await pool.start()

/** Random-ish self-play snapshots, capture-biased so graveyards and gems exist. */
function samplePositions(count) {
  const out = []
  let seed = 11
  while (out.length < count) {
    const g = createGame({ seed: seed++ })
    const rand = rng(seed * 7919 + 3)
    for (let i = 0; i < 72 && out.length < count; i++) {
      if (statusOf(g).over) break
      const moves = legalMoves(g.chess, g.state, g.ply)
      if (!moves.length) break
      const caps = moves.filter((m) => m.captured)
      const from = caps.length && rand() < 0.55 ? caps : moves
      const m = from[Math.floor(rand() * from.length)]
      if (!playMove(g, { from: m.from, to: m.to, promotion: m.promotion }).ok) break
      if (i >= 10 && i % 4 === 0) out.push({ fen: g.chess.fen(), state: structuredClone(g.state), ply: g.ply })
    }
  }
  return out
}

const phaseOf = (fen, ply) => {
  const pieces = Object.keys(boardMap(loadFen(fen))).length
  if (ply < 18) return 'opening'
  return pieces > 12 ? 'middle' : 'end'
}
const loadFen = (fen) => {
  const c = new Chess()
  c.load(fen, { skipValidation: true })
  return c
}

const positions = samplePositions(N)
const buckets = {} // `${phase}|${standing}` -> { n, first: {type: count} }
const overall = {}

let failed = 0
for (const [i, pos] of positions.entries()) {
  process.stdout.write(`   measuring ${i + 1}/${positions.length}\r`)
  try {
  // Standing from the mover's perspective, judged by the engine.
  const evalRes = await pool.evaluate({ fen: pos.fen, depth: 8, strength: measureProfile(8) })
  const standing = evalRes.cp > 150 ? 'winning' : evalRes.cp < -150 ? 'losing' : 'equal'
  const phase = phaseOf(pos.fen, pos.ply)

  const state = structuredClone(pos.state)
  state.gems = { w: 99, b: 99 } // preference, not affordability
  const { best } = await rankSpells(pool, pos.fen, state, pos.ply, { depth: DEPTH })
  const ranked = Object.entries(best).sort((a, b) => b[1].gain - a[1].gain)
  if (!ranked.length) continue
  const top = ranked[0][0]

  const key = `${phase}|${standing}`
  buckets[key] ??= { n: 0, first: {} }
  buckets[key].n += 1
  buckets[key].first[top] = (buckets[key].first[top] || 0) + 1
  overall[top] = (overall[top] || 0) + 1
  } catch {
    failed += 1 // engine hiccup: skip the position, keep the run
  }
}
if (failed) console.log(`\n   (${failed} positions skipped on engine errors)`)

const PHASES = ['opening', 'middle', 'end']
const STANDINGS = ['winning', 'equal', 'losing']
const total = Object.values(overall).reduce((a, b) => a + b, 0) || 1

console.log(`\n\nTOP-CHOICE SHARE BY SITUATION (${positions.length} positions, depth ${DEPTH}, gems no object)`)
console.log('healthy = every spell owns somewhere; overpowered = one spell owns everywhere\n')
const cols = []
for (const ph of PHASES) for (const st of STANDINGS) cols.push(`${ph}|${st}`)
console.log('   spell        all  ' + cols.map((c) => c.replace('|', '/').slice(0, 11).padStart(12)).join(''))
for (const s of SPELL_ORDER) {
  const cells = cols.map((c) => {
    const b = buckets[c]
    if (!b || !b.n) return '—'.padStart(12)
    const pct = ((b.first[s] || 0) / b.n) * 100
    return `${pct.toFixed(0)}%${b.n < 8 ? '·' : ' '}`.padStart(12) // · marks a thin bucket
  })
  const allPct = ((overall[s] || 0) / total) * 100
  console.log(`   ${SPELL_TYPES[s].icon} ${s.padEnd(9)} ${String(allPct.toFixed(0) + '%').padStart(4)} ${cells.join('')}`)
}
console.log('\n   bucket sizes: ' + cols.map((c) => `${c.split('|').map((x) => x[0]).join('')}=${buckets[c]?.n || 0}`).join(' '))
console.log('   (· = fewer than 8 positions; read as anecdote, not signal)\n')
await pool.quit()
