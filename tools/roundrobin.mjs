/**
 * Phase 1a: round-robin tournament, kits included.
 *
 * Mono-policies vs a baseline can only catch single-spell dominance; a dominant
 * STRATEGY usually emerges from a synergy, so every policy plays every other.
 * Per-pairing counts stay indicative (±14pp at cap 36); the load-bearing number
 * is each policy's AGGREGATE score across all opponents, whose interval tightens
 * with 9x the games.
 *
 *   node tools/roundrobin.mjs [cap] [depth] [policyCsv]
 */
import './harness.mjs'
import os from 'node:os'
import { EnginePool } from '../server/engine.js'
import { playGame, policies, makeOpenings } from './selfplay.mjs'
import { AI_CONFIG } from '../server/ai.js'
import { wilson, fmtPct } from './stats.mjs'

const CAP = Number(process.argv[2] || 36)
const DEPTH = Number(process.argv[3] || 4)
const CONCURRENCY = Math.max(2, Math.min(8, os.cpus().length - 1))

Object.assign(AI_CONFIG, { maxFreeze: 3, maxRevive: 3, maxSwap: 3, maxNudge: 3, maxTeleport: 3, multiPv: 3 })

const P = policies()
const NAMES = process.argv[4] ? process.argv[4].split(',') : Object.keys(P)
for (const n of NAMES) if (!P[n]) throw new Error(`unknown policy ${n}`)

const OPENINGS = makeOpenings(Math.ceil(CAP / 2), 8)
const pool = new EnginePool({ size: CONCURRENCY, threads: 1, hashMb: 32 })
await pool.start()

console.log(`\nPhase 1a round-robin — ${NAMES.length} policies, ${CAP} games/pairing, depth ${DEPTH}\n`)
const t0 = Date.now()

const totals = Object.fromEntries(NAMES.map((n) => [n, { score: 0, n: 0 }]))
const cell = {}

/** All games of one pairing, openings mirrored across colours. */
async function pairing(a, b) {
  const plies = { total: 0, n: 0 }
  const tasks = Array.from({ length: CAP }, (_, i) => async () => {
    const aWhite = i % 2 === 0
    const opening = OPENINGS[(i >> 1) % OPENINGS.length]
    const r = await playGame(pool, aWhite ? P[a] : P[b], aWhite ? P[b] : P[a], { depth: DEPTH, opening, label: `${a} vs ${b} #${i}` })
    const aColor = aWhite ? 'w' : 'b'
    plies.total += r.plies
    plies.n += 1
    return r.winner === aColor ? 1 : r.winner ? 0 : 0.5
  })
  const results = []
  let next = 0
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < tasks.length) {
        const i = next++
        results[i] = await tasks[i]()
      }
    }),
  )
  pairingPlies[`${a}|${b}`] = plies.total / plies.n
  return results.reduce((s, x) => s + x, 0)
}
const pairingPlies = {}

for (let i = 0; i < NAMES.length; i++) {
  for (let j = i + 1; j < NAMES.length; j++) {
    const a = NAMES[i]
    const b = NAMES[j]
    process.stdout.write(`   ${a} vs ${b}...`.padEnd(46) + '\r')
    const aScore = await pairing(a, b)
    cell[`${a}|${b}`] = aScore / CAP
    totals[a].score += aScore
    totals[a].n += CAP
    totals[b].score += CAP - aScore
    totals[b].n += CAP
  }
}

// Sanity policies (greedy) get clubbed by everyone; including those games
// inflates every aggregate by the same ~4pp and once produced a spurious
// DOMINANT flag. Aggregates are therefore computed without them.
const SANITY = NAMES.filter((n) => n === 'greedy')
const agg = (n) => {
  let score = totals[n].score
  let games = totals[n].n
  for (const s of SANITY) {
    if (s === n) continue
    const v = cell[`${n}|${s}`] ?? (cell[`${s}|${n}`] !== undefined ? 1 - cell[`${s}|${n}`] : null)
    if (v !== null) {
      score -= v * CAP
      games -= CAP
    }
  }
  return wilson(score, games)
}

console.log('AGGREGATE excluding sanity policies (the number that carries weight)\n')
const ranked = NAMES.filter((n) => !SANITY.includes(n))
  .map((n) => ({ n, w: agg(n) }))
  .sort((x, y) => y.w.p - x.w.p)
for (const { n, w } of ranked) {
  const flag = w.lo > 0.55 ? '  << DOMINANT' : w.hi < 0.45 ? '  << WEAK' : ''
  console.log(`   ${n.padEnd(15)} ${fmtPct(w).padStart(9)}  (${Math.round(w.p * 0 + (totals[n].n - SANITY.filter((s) => s !== n).length * CAP))} games)${flag}`)
}
for (const s of SANITY) console.log(`   ${s.padEnd(15)} ${fmtPct(wilson(totals[s].score, totals[s].n)).padStart(9)}  (sanity check, all games)`)

console.log('\nPAIRWISE MATRIX (row score vs column; ±14pp each — indicative only)\n')
const short = (n) => n.replace('only-', '').replace('kit-', 'k:').slice(0, 7)
console.log('           ' + NAMES.map((n) => short(n).padStart(8)).join(''))
for (const a of NAMES) {
  const row = NAMES.map((b) => {
    if (a === b) return '      --'
    const v = cell[`${a}|${b}`] ?? (cell[`${b}|${a}`] !== undefined ? 1 - cell[`${b}|${a}`] : null)
    return v === null ? '       ?' : `${(v * 100).toFixed(0)}%`.padStart(8)
  }).join('')
  console.log(`   ${short(a).padEnd(8)}${row}`)
}

// Worst pairwise result per policy: a dominant strategy has no bad matchup.
console.log('\nAVERAGE GAME LENGTH (plies; a dragging strategy shows up here)\n')
{
  const all = Object.values(pairingPlies)
  const overall = all.reduce((x, y) => x + y, 0) / all.length
  console.log(`   all pairings: ${overall.toFixed(0)}`)
  for (const n of NAMES) {
    const mine = Object.entries(pairingPlies).filter(([k]) => k.split('|').includes(n)).map(([, v]) => v)
    const avg = mine.reduce((x, y) => x + y, 0) / mine.length
    console.log(`   ${n.padEnd(15)} ${avg.toFixed(0)}`)
  }
}

console.log('\nWORST MATCHUP (dominance means even the worst is above 50%)\n')
for (const { n } of ranked) {
  let worst = null
  for (const b of NAMES) {
    if (b === n) continue
    const v = cell[`${n}|${b}`] ?? 1 - cell[`${b}|${n}`]
    if (worst === null || v < worst.v) worst = { b, v }
  }
  if (worst) console.log(`   ${n.padEnd(15)} ${(worst.v * 100).toFixed(0)}% vs ${worst.b}`)
}

console.log(`\nfinished in ${((Date.now() - t0) / 1000).toFixed(0)}s\n`)
await pool.quit()
