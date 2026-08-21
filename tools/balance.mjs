/**
 * Spell balance harness.
 *
 * Answers two questions the designer actually has:
 *
 *   1. Is there a dominant PATH TO VICTORY? -- pit single-spell policies against
 *      a pure-chess baseline. If one wins by a wide margin, that spell is a
 *      strategy everyone will converge on.
 *
 *   2. Is there a dominant DEFAULT SPELL? -- let a free-choice policy play itself
 *      and count what it actually buys. A healthy shop is used broadly; an
 *      unhealthy one collapses onto one option.
 *
 * Both sides always run the same engine at the same strength, so chess skill
 * cancels and any gap is attributable to the spells.
 *
 *   node tools/balance.mjs [gamesPerPairing] [depth]
 */
import './harness.mjs'
import os from 'node:os'
import { EnginePool } from '../server/engine.js'
import { playGame, policies, makeOpenings } from './selfplay.mjs'
import { SPELL_ORDER, SPELL_TYPES } from '../shared/spells.js'
import { AI_CONFIG } from '../server/ai.js'

// Candidate caps dominate runtime -- each candidate is one engine search. Trimmed
// here so a run finishes in minutes; the ranking between spells is what matters,
// not squeezing the last centipawn out of each evaluation.
Object.assign(AI_CONFIG, { maxFreeze: 3, maxRevive: 3, maxSwap: 3, maxNudge: 3, maxTeleport: 3, multiPv: 3 })

const GAMES = Number(process.argv[2] || 8)
const DEPTH = Number(process.argv[3] || 5)
const CONCURRENCY = Math.max(2, Math.min(8, os.cpus().length - 1))

// One shared opening set, so every strategy faces exactly the same positions.
const OPENINGS = makeOpenings(Math.max(1, Math.ceil(Number(process.argv[2] || 8) / 2)), 8)

const pool = new EnginePool({ size: CONCURRENCY, threads: 1, hashMb: 32 })
await pool.start()
const P = policies()

/** Run tasks with a fixed number in flight. */
async function pooled(tasks, limit) {
  const results = []
  let next = 0
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < tasks.length) {
        const i = next++
        results[i] = await tasks[i]()
      }
    }),
  )
  return results
}

const bar = (pct, width = 22) => {
  const n = Math.round((pct / 100) * width)
  return '█'.repeat(n) + '·'.repeat(width - n)
}

/**
 * Play every opening TWICE, colours reversed.
 *
 * This is where the variance comes from -- the engines are deterministic, so
 * without distinct openings each pairing would replay the same two games. Playing
 * each opening from both sides also cancels any advantage baked into it.
 */
function pairing(aKey, bKey, games) {
  const tasks = []
  for (let i = 0; i < games; i++) {
    const aIsWhite = i % 2 === 0
    const opening = OPENINGS[Math.floor(i / 2) % OPENINGS.length]
    tasks.push(async () => {
      const r = await playGame(pool, aIsWhite ? P[aKey] : P[bKey], aIsWhite ? P[bKey] : P[aKey], { depth: DEPTH, opening })
      const aWon = r.winner && (aIsWhite ? r.winner === 'w' : r.winner === 'b')
      const bWon = r.winner && !aWon
      return { ...r, aScore: aWon ? 1 : bWon ? 0 : 0.5, aColor: aIsWhite ? 'w' : 'b' }
    })
  }
  return tasks
}

console.log(`\nChesscraft balance run — ${GAMES} games per pairing (${OPENINGS.length} openings x2 colours), depth ${DEPTH}, ${CONCURRENCY} engines\n`)
const t0 = Date.now()
const allGains = []
const purchaseCounts = {}

/* ---- 1. Every strategy against pure chess ---- */
console.log('1. EACH STRATEGY vs PURE CHESS (no spells)')
console.log('   A strategy far above 50% has found a path the shop should not offer.\n')

const contenders = ['measured', 'greedy', ...SPELL_ORDER.map((s) => `only-${s}`)]
const rows = []
for (const key of contenders) {
  process.stdout.write(`   ...${key}\r`)
  const results = await pooled(pairing(key, 'never', GAMES), CONCURRENCY)
  const score = results.reduce((s, r) => s + r.aScore, 0) / results.length
  const wins = results.filter((r) => r.aScore === 1).length
  const draws = results.filter((r) => r.aScore === 0.5).length
  const adj = results.filter((r) => r.adjudicated).length
  const spellsBought = results.reduce((n, r) => n + r.spent[r.aColor].length, 0)
  const gemsSpent = results.reduce((n, r) => n + r.spent[r.aColor].reduce((a, s) => a + s.cost, 0), 0)
  for (const r of results) {
    allGains.push(...r.gains)
    for (const s of r.spent[r.aColor]) purchaseCounts[s.type] = (purchaseCounts[s.type] || 0) + 1
  }
  rows.push({ key, score, wins, draws, adj, losses: results.length - wins - draws, spellsBought, gemsSpent })
}

rows.sort((a, b) => b.score - a.score)
console.log('   strategy          score   W/D/L   adj    bar                      spells  gems')
for (const r of rows) {
  const pct = r.score * 100
  console.log(
    `   ${r.key.padEnd(16)} ${pct.toFixed(0).padStart(4)}%  ${String(r.wins).padStart(2)}/${String(r.draws).padStart(2)}/${String(r.losses).padStart(2)}  ${String(r.adj).padStart(3)}  ${bar(pct)}  ${String(r.spellsBought).padStart(6)}  ${String(r.gemsSpent).padStart(4)}`,
  )
}

/* ---- 2. What a free hand actually reaches for ---- */
console.log('\n2. WHAT FREE CHOICE ACTUALLY BUYS (measured vs measured)')
console.log('   A healthy shop gets used broadly; a broken one collapses onto one spell.\n')

process.stdout.write('   ...mirror\r')
const mirror = await pooled(pairing('measured', 'measured', GAMES), CONCURRENCY)
const freeCounts = {}
for (const r of mirror) {
  allGains.push(...r.gains)
  for (const c of ['w', 'b']) for (const s of r.spent[c]) freeCounts[s.type] = (freeCounts[s.type] || 0) + 1
}
const freeTotal = Object.values(freeCounts).reduce((a, b) => a + b, 0) || 1
for (const s of SPELL_ORDER) {
  const n = freeCounts[s] || 0
  const pct = (n / freeTotal) * 100
  console.log(`   ${SPELL_TYPES[s].icon} ${s.padEnd(10)} ${String(n).padStart(3)}  ${pct.toFixed(0).padStart(3)}%  ${bar(pct)}`)
}

/* ---- 3. Value per gem ---- */
console.log('\n3. VALUE PER GEM (measured centipawns the engine gained, / gems paid)')
console.log('   Spells far apart here are mispriced relative to each other.\n')

const byType = {}
for (const g of allGains) {
  ;(byType[g.type] ||= []).push(g)
}
// Mate-valued measurements are ~100000cp and would swamp any average, so they
// are excluded and the MEDIAN is reported -- a few decisive casts should not
// define a spell's everyday worth.
const MATE_ISH = 3000
const median = (xs) => {
  if (!xs.length) return 0
  const a = [...xs].sort((x, y) => x - y)
  const m = a.length >> 1
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2
}

const eff = SPELL_ORDER.map((s) => {
  const list = byType[s] || []
  const ordinary = list.filter((g) => Math.abs(g.gain) < MATE_ISH)
  const decisive = list.length - ordinary.length
  const medGain = median(ordinary.map((g) => g.gain))
  const avgCost = list.length ? list.reduce((a, b) => a + b.cost, 0) / list.length : SPELL_TYPES[s].cost || 0
  return { s, n: list.length, decisive, medGain, avgCost, perGem: avgCost ? medGain / avgCost : 0 }
}).sort((a, b) => b.perGem - a.perGem)

console.log('   spell        casts  game-deciding   median gain   avg cost   cp / gem')
for (const e of eff) {
  console.log(
    `   ${SPELL_TYPES[e.s].icon} ${e.s.padEnd(10)} ${String(e.n).padStart(4)}  ${String(e.decisive).padStart(9)}     ${e.medGain.toFixed(0).padStart(9)}cp   ${e.avgCost.toFixed(1).padStart(7)}    ${e.perGem.toFixed(0).padStart(6)}`,
  )
}

console.log(`\nfinished in ${((Date.now() - t0) / 1000).toFixed(0)}s\n`)
await pool.quit()
