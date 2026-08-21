/**
 * Which spell does the engine reach for when it can afford anything?
 *
 * Win rates answer "is there a dominant path"; this answers "is there an obvious
 * default". It samples real positions and asks the spell layer to rank every
 * option with gems no object, so cost never suppresses a candidate.
 *
 *   node tools/preference.mjs [positions] [depth]
 */
import os from 'node:os'
import { Chess } from 'chess.js'
import { EnginePool } from '../server/engine.js'
import { chooseTurn, AI_CONFIG } from '../server/ai.js'
import { createGame, playMove, statusOf } from '../shared/game.js'
import { legalMoves, SPELL_ORDER, SPELL_TYPES, costOf } from '../shared/spells.js'
import { profileFor } from '../shared/difficulty.js'

const N = Number(process.argv[2] || 40)
const DEPTH = Number(process.argv[3] || 6)
const pool = new EnginePool({ size: Math.max(2, os.cpus().length - 1), threads: 1, hashMb: 32 })
await pool.start()
const profile = profileFor(1320)
profile.depth = DEPTH
profile.screenDepth = Math.max(2, DEPTH - 2)

/** Walk a self-played game and snapshot mid-game positions with a full graveyard. */
async function samplePositions(count) {
  const out = []
  while (out.length < count) {
    const g = createGame({ seed: Math.floor(Math.random() * 1e9) })
    for (let i = 0; i < 60 && out.length < count; i++) {
      if (statusOf(g).over) break
      const moves = legalMoves(g.chess, g.state, g.ply)
      if (!moves.length) break
      // Random-ish play, biased to captures so a graveyard and gems accumulate.
      const caps = moves.filter((m) => m.captured)
      const m = (caps.length && Math.random() < 0.6 ? caps : moves)[Math.floor(Math.random() * (caps.length && Math.random() < 0.6 ? caps.length : moves.length))]
      if (!m) break
      if (!playMove(g, { from: m.from, to: m.to, promotion: m.promotion }).promotion && false) break
      if (i > 12 && i % 3 === 0) {
        out.push({ fen: g.chess.fen(), state: JSON.parse(JSON.stringify(g.state)), ply: g.ply })
      }
    }
  }
  return out.slice(0, count)
}

const positions = await samplePositions(N)
const firstChoice = {}
const rankSum = {}
const seen = {}

for (const [i, pos] of positions.entries()) {
  process.stdout.write(`   sampling ${i + 1}/${positions.length}\r`)
  const chess = new Chess()
  chess.load(pos.fen, { skipValidation: true })
  const color = chess.turn()
  // Gems no object: we want preference, not affordability.
  const state = { ...pos.state, gems: { w: 99, b: 99 } }
  const cfg = { ...AI_CONFIG, profile, useThreshold: -100000 }
  const d = await chooseTurn({ pool, fen: pos.fen, state, ply: pos.ply, color, cfg })

  const considered = d.telemetry.considered || []
  if (!considered.length) continue
  // `considered` is already sorted best-gain first.
  const ranked = []
  for (const c of considered) if (!ranked.includes(c.type)) ranked.push(c.type)
  if (ranked.length) firstChoice[ranked[0]] = (firstChoice[ranked[0]] || 0) + 1
  ranked.forEach((t, idx) => {
    rankSum[t] = (rankSum[t] || 0) + idx + 1
    seen[t] = (seen[t] || 0) + 1
  })
}

const total = Object.values(firstChoice).reduce((a, b) => a + b, 0) || 1
const bar = (pct, w = 24) => '█'.repeat(Math.round((pct / 100) * w)) + '·'.repeat(w - Math.round((pct / 100) * w))

console.log(`\n\nTOP CHOICE WHEN GEMS ARE NO OBJECT (${positions.length} mid-game positions, depth ${DEPTH})`)
console.log('An even spread means every spell has situations it owns.\n')
for (const s of SPELL_ORDER) {
  const n = firstChoice[s] || 0
  const pct = (n / total) * 100
  const avgRank = seen[s] ? (rankSum[s] / seen[s]).toFixed(1) : '—'
  console.log(
    `  ${SPELL_TYPES[s].icon} ${s.padEnd(10)} 💎${String(SPELL_TYPES[s].cost ?? 'var').padEnd(4)} first ${String(n).padStart(3)} ${pct.toFixed(0).padStart(3)}%  ${bar(pct)}  avg rank ${avgRank}`,
  )
}
await pool.quit()
