/**
 * The engine wrapper must never wait forever.
 *
 * A crashed Stockfish used to leave `search()` awaiting a `bestmove` that could
 * not arrive: its pool slot was never released, later requests queued behind it,
 * and the whole app wedged with every process idle at 0% CPU.
 */
import { Engine, EnginePool } from '../server/engine.js'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'

console.log('A DYING ENGINE FAILS ITS SEARCH')
{
  const e = new Engine()
  await e.start()
  const search = e.search({ fen: START, depth: 40 }) // long enough to still be running
  await new Promise((r) => setTimeout(r, 150))
  e.proc.kill('SIGKILL')

  let err = null
  const t = Date.now()
  try { await search } catch (x) { err = x }
  ok(Boolean(err), `the in-flight search rejects instead of hanging (${err?.message})`)
  ok(Date.now() - t < 5000, 'and does so immediately, not on a timeout')
  ok(e.dead === true, 'the engine is marked dead')
}

console.log('\nTHE POOL REPLACES A DEAD ENGINE')
{
  const pool = new EnginePool({ size: 2, threads: 1, hashMb: 16 })
  await pool.start()
  ok(pool.replacements === 0, 'starts with no replacements')

  // Kill one mid-search, then keep using the pool.
  const doomed = pool.engines[0]
  const search = pool.run((e) => (e === doomed ? e.search({ fen: START, depth: 40 }) : e.search({ fen: START, depth: 6 })))
  await new Promise((r) => setTimeout(r, 150))
  doomed.proc?.kill('SIGKILL')
  try { await search } catch { /* expected when we drew the doomed engine */ }

  // Concurrent work, so BOTH slots are exercised -- the pool hands out the most
  // recently released engine first, so sequential calls would never draw the
  // dead one and the recovery path would go untested.
  const results = await Promise.all(
    Array.from({ length: 6 }, () => pool.evaluate({ fen: START, depth: 6, perspective: 'w' })),
  )
  ok(results.every((r) => typeof r.cp === 'number'), 'the pool still answers after a death')
  ok(!pool.engines.some((e) => e.dead), 'no dead engine remains in the rotation')
  await pool.quit()
}

console.log('\nA SILENT ENGINE TIMES OUT')
{
  // `true` never speaks UCI, so this stands in for a wedged binary.
  const e = new Engine({ bin: '/usr/bin/true', searchTimeoutMs: 1500 })
  let err = null
  const t = Date.now()
  try {
    await e.start()
    await e.search({ fen: START, depth: 6 })
  } catch (x) { err = x }
  const elapsed = Date.now() - t
  ok(Boolean(err), `a non-responsive binary fails rather than hangs (${err?.message?.slice(0, 60)})`)
  ok(elapsed < 8000, `bounded (${elapsed}ms)`)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
