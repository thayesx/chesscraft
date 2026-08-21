/**
 * Phase 0 gate: is the measurement instrument sane?
 *
 * The invariant: free choice generalises every restriction of itself, so
 * `measured` must not be decisively WORSE than `never` or any mono-spell policy.
 * Before buy verification it scored 25% -- every number downstream of a policy
 * that broken is a measurement of the probe, not the game. Nothing from Phase 1+
 * should be believed until this prints PASS.
 *
 * Pairings run sequentially (tools/stats.mjs): decisive results stop early,
 * knife-edge ones run to the cap.
 *
 *   node tools/phase0-gate.mjs [cap] [depth]
 */
import './harness.mjs'
import os from 'node:os'
import { EnginePool } from '../server/engine.js'
import { playGame, policies, makeOpenings } from './selfplay.mjs'
import { AI_CONFIG } from '../server/ai.js'
import { runPairing, fmtPct } from './stats.mjs'
import { SPELL_ORDER } from '../shared/spells.js'

const CAP = Number(process.argv[2] || 150)
const DEPTH = Number(process.argv[3] || 4)
const CONCURRENCY = Math.max(2, Math.min(8, os.cpus().length - 1))

Object.assign(AI_CONFIG, { maxFreeze: 3, maxRevive: 3, maxSwap: 3, maxNudge: 3, maxTeleport: 3, multiPv: 3 })

const OPENINGS = makeOpenings(Math.ceil(CAP / 2), 8)
const pool = new EnginePool({ size: CONCURRENCY, threads: 1, hashMb: 32 })
await pool.start()
const P = policies()

console.log(`\nPhase 0 gate — cap ${CAP} games/pairing (sequential), depth ${DEPTH}, ${CONCURRENCY} engines`)
console.log(`buy verification: ${AI_CONFIG.verifyBuys !== false ? 'ON' : 'OFF'}\n`)

const t0 = Date.now()
const opponents = ['never', ...SPELL_ORDER.map((s) => `only-${s}`)]
const rows = []
let anyFail = false

for (const opp of opponents) {
  const buys = { count: 0, games: 0 }
  const playOne = async (i) => {
    const mWhite = i % 2 === 0
    const opening = OPENINGS[(i >> 1) % OPENINGS.length]
    const r = await playGame(pool, mWhite ? P.measured : P[opp], mWhite ? P[opp] : P.measured, {
      depth: DEPTH,
      opening,
    })
    const mColor = mWhite ? 'w' : 'b'
    buys.count += r.spent[mColor].length
    buys.games += 1
    return r.winner === mColor ? 1 : r.winner ? 0 : 0.5
  }

  process.stdout.write(`   measured vs ${opp}...\r`)
  const res = await runPairing(playOne, { cap: CAP, batch: 2 * CONCURRENCY, concurrency: CONCURRENCY })
  const fail = res.call === 'below'
  anyFail ||= fail
  rows.push({ opp, res, buysPerGame: buys.count / buys.games, fail })
  console.log(
    `   measured vs ${opp.padEnd(14)} ${fmtPct(res).padStart(9)}  n=${String(res.n).padStart(3)}${res.early ? ' (early)' : '        '}  buys/game ${(buys.count / buys.games).toFixed(1)}  ${fail ? 'FAIL' : 'ok'}`,
  )
}

console.log(`\n   ${anyFail ? 'GATE: FAIL — the instrument is still miscalibrated; do not trust downstream numbers.' : 'GATE: PASS — measured is not decisively worse than any restriction of itself.'}`)
console.log(`   finished in ${((Date.now() - t0) / 1000).toFixed(0)}s\n`)
await pool.quit()
process.exit(anyFail ? 1 : 0)
