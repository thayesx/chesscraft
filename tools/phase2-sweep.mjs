/**
 * Phase 2: price elasticity.
 *
 * Re-price one spell at a time (configureCosts) and measure two responses:
 *
 *   1. only-<spell> vs never  -- does the policy's strength move?
 *   2. measured mirror games  -- where does free-choice demand go?
 *
 * Healthy pricing responds smoothly: usage falls as cost rises, win rate stays
 * near 50%, and displaced demand migrates to substitutes rather than vanishing.
 *
 * The variants are not speculative -- each answers a Phase 1 finding:
 *   revive+2 / revive+3  preference 71% + purchases 78%: the universal default
 *   freeze-3             tournament bottom (47%) despite owning its niches
 *   nudge-3              tournament top that never loses a matchup, at the
 *                        cheapest price in the shop
 *   teleport-6           worst cp/gem, and NUDGE undercuts it whenever one
 *                        king-step suffices
 *
 *   node tools/phase2-sweep.mjs [cap] [depth]
 */
import './harness.mjs'
import os from 'node:os'
import { EnginePool } from '../server/engine.js'
import { playGame, policies, makeOpenings } from './selfplay.mjs'
import { AI_CONFIG } from '../server/ai.js'
import { configureCosts, SPELL_ORDER, SPELL_TYPES } from '../shared/spells.js'
import { runPairing, fmtPct } from './stats.mjs'

const CAP = Number(process.argv[2] || 100)
const DEPTH = Number(process.argv[3] || 4)
const MIRROR = Math.max(8, Math.round(CAP / 5))
const CONCURRENCY = Math.max(2, Math.min(8, os.cpus().length - 1))

Object.assign(AI_CONFIG, { maxFreeze: 3, maxRevive: 3, maxSwap: 3, maxNudge: 3, maxTeleport: 3, multiPv: 3 })

const VARIANTS = [
  { name: 'baseline', cfg: {}, spells: SPELL_ORDER },
  { name: 'revive+2', cfg: { reviveSurcharge: 2 }, spells: ['REVIVE'] },
  { name: 'revive+3', cfg: { reviveSurcharge: 3 }, spells: ['REVIVE'] },
  { name: 'freeze-3', cfg: { costs: { FREEZE: 3 } }, spells: ['FREEZE'] },
  { name: 'nudge-3', cfg: { costs: { NUDGE: 3 } }, spells: ['NUDGE'] },
  { name: 'teleport-6', cfg: { costs: { TELEPORT: 6 } }, spells: ['TELEPORT'] },
]

const OPENINGS = makeOpenings(Math.ceil(CAP / 2), 8)
const pool = new EnginePool({ size: CONCURRENCY, threads: 1, hashMb: 32 })
await pool.start()
const P = policies()

console.log(`\nPhase 2 elasticity sweep — cap ${CAP}/pairing, ${MIRROR} mirror games, depth ${DEPTH}\n`)
const t0 = Date.now()

/** only-<spell> vs never under whatever prices are currently configured. */
async function monoVsNever(spell) {
  const key = `only-${spell}`
  const playOne = async (i) => {
    const aWhite = i % 2 === 0
    const opening = OPENINGS[(i >> 1) % OPENINGS.length]
    const r = await playGame(pool, aWhite ? P[key] : P.never, aWhite ? P.never : P[key], { depth: DEPTH, opening })
    const aColor = aWhite ? 'w' : 'b'
    return r.winner === aColor ? 1 : r.winner ? 0 : 0.5
  }
  return runPairing(playOne, { cap: CAP, batch: 2 * CONCURRENCY, concurrency: CONCURRENCY })
}

/** Free-choice mirror: what does measured actually buy at these prices? */
async function mirrorShare() {
  const counts = {}
  let games = 0
  let buys = 0
  const tasks = Array.from({ length: MIRROR }, (_, i) => async () => {
    const opening = OPENINGS[i % OPENINGS.length]
    const r = await playGame(pool, P.measured, P.measured, { depth: DEPTH, opening })
    for (const c of ['w', 'b']) for (const s of r.spent[c]) {
      counts[s.type] = (counts[s.type] || 0) + 1
      buys += 1
    }
    games += 2 // two measured sides per game
  })
  let next = 0
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < tasks.length) await tasks[next++]()
    }),
  )
  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1
  return { share: Object.fromEntries(SPELL_ORDER.map((s) => [s, (counts[s] || 0) / total])), buysPerSide: buys / games }
}

const results = []
for (const variant of VARIANTS) {
  configureCosts(variant.cfg)
  process.stdout.write(`   ${variant.name}...`.padEnd(24) + '\r')
  const vs = {}
  for (const spell of variant.spells) vs[spell] = await monoVsNever(spell)
  const mirror = await mirrorShare()
  results.push({ variant, vs, mirror })

  const vsTxt = Object.entries(vs)
    .map(([s, r]) => `${s.slice(0, 3)} vs never ${fmtPct(r)} (n=${r.n}${r.early ? ' early' : ''})`)
    .join('  ')
  console.log(`   ${variant.name.padEnd(12)} ${vsTxt}`)
  console.log(
    `   ${''.padEnd(12)} shares: ${SPELL_ORDER.map((s) => `${s.slice(0, 3)} ${(mirror.share[s] * 100).toFixed(0)}%`).join('  ')}  | buys/side ${mirror.buysPerSide.toFixed(1)}`,
  )
}
configureCosts() // restore defaults

console.log('\nELASTICITY (change vs baseline)\n')
const base = results[0]
for (const r of results.slice(1)) {
  const spell = r.variant.spells[0]
  const dWin = (r.vs[spell].p - base.vs[spell].p) * 100
  const dShare = (r.mirror.share[spell] - base.mirror.share[spell]) * 100
  console.log(
    `   ${r.variant.name.padEnd(12)} ${SPELL_TYPES[spell].icon} ${spell.padEnd(9)} win ${dWin > 0 ? '+' : ''}${dWin.toFixed(0)}pp   usage ${dShare > 0 ? '+' : ''}${dShare.toFixed(0)}pp`,
  )
}
console.log(`\nfinished in ${((Date.now() - t0) / 1000).toFixed(0)}s\n`)
await pool.quit()
