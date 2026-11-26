/**
 * Judge the AI against the reference suite.
 *
 *   node tools/reference/judge.mjs                    # every entry
 *   node tools/reference/judge.mjs --kind mate1-spell # one kind
 *   node tools/reference/judge.mjs --limit-ms 5000    # a decision slower than this fails
 *   node tools/reference/judge.mjs --verbose          # list every failure
 *
 * An entry passes when the turn chooseTurn returns is one the reference search
 * accepts, and it arrives inside the time limit. A decision that never arrives
 * is cut off at the limit and counted as a failure; the engines are replaced so
 * the next entry starts clean. Exit status is 0 only if every entry passes.
 */
import '../harness.mjs'
import { EnginePool } from '../../server/engine.js'
import { chooseTurn, AI_CONFIG } from '../../server/ai.js'
import { readSuite, SUITE_FILE } from './suite.mjs'
import { decisionKey, fromRecord } from './search.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const i = args.indexOf(name)
  return i === -1 ? fallback : args[i + 1]
}
const kindFilter = option('--kind', null)
const limitMs = Number(option('--limit-ms', 20000))
const verbose = args.includes('--verbose')
const entries = readSuite(option('--suite', SUITE_FILE)).filter((e) => !kindFilter || e.kind === kindFilter)

// A cut-off search leaves its engine mid-thought; ignore whatever it says on the way out.
process.on('uncaughtException', (err) => console.error(`   [judge] ignored: ${err.message}`))

let pool = new EnginePool({ size: 3 })
await pool.start()

const tally = new Map()
const failures = []
let slowest = 0

for (const entry of entries) {
  const p = fromRecord(entry)
  const started = Date.now()
  let timer
  const cutoff = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), limitMs)
  })
  const decision = await Promise.race([
    chooseTurn({ pool, fen: entry.fen, state: p.state, ply: entry.ply, color: p.chess.turn(), cfg: AI_CONFIG }).catch(() => null),
    cutoff,
  ])
  clearTimeout(timer)
  const ms = Date.now() - started

  let outcome = 'pass'
  let chosen = null
  if (!decision || ms > limitMs) {
    outcome = 'timeout'
    await pool.quit().catch(() => {})
    pool = new EnginePool({ size: 3 })
    await pool.start()
  } else {
    slowest = Math.max(slowest, ms)
    chosen = decisionKey(decision)
    if (!entry.accept.includes(chosen)) outcome = 'wrong'
  }

  const t = tally.get(entry.kind) || { pass: 0, wrong: 0, timeout: 0 }
  t[outcome]++
  tally.set(entry.kind, t)
  if (outcome !== 'pass') failures.push({ kind: entry.kind, profile: entry.profile, seed: entry.seed, outcome, chosen })
}

await pool.quit().catch(() => {})

let failed = 0
for (const [kind, t] of [...tally].sort()) {
  const total = t.pass + t.wrong + t.timeout
  failed += t.wrong + t.timeout
  console.log(`${kind.padEnd(13)} ${String(t.pass).padStart(4)} of ${String(total).padEnd(4)} pass   (${t.wrong} wrong turn, ${t.timeout} over ${limitMs}ms)`)
}
console.log(`slowest answered decision: ${slowest}ms`)
if (verbose) for (const f of failures) console.log(`  ${f.kind} ${f.profile} seed ${f.seed}: ${f.outcome}${f.chosen ? ` (${f.chosen})` : ''}`)
console.log(failed ? `FAIL: ${failed} of ${entries.length} entries` : `PASS: all ${entries.length} entries`)
process.exit(failed ? 1 : 0)
