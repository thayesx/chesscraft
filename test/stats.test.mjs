/** The interval math the balance harness leans on. */
import { wilson, verdict, runPairing } from '../tools/stats.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

console.log('WILSON INTERVALS')
{
  const w = wilson(12, 24)
  ok(Math.abs(w.p - 0.5) < 1e-9, '12/24 is 50%')
  ok(w.half > 0.17 && w.half < 0.22, `24 games is roughly ±20pp, not ±10 (${(w.half * 100).toFixed(1)})`)
  const w150 = wilson(75, 150)
  ok(w150.half > 0.06 && w150.half < 0.09, `150 games is roughly ±8pp (${(w150.half * 100).toFixed(1)})`)
  ok(wilson(0, 0).half === 0.5, 'zero games returns maximal uncertainty')
  const skew = wilson(2, 24)
  ok(skew.lo > 0, 'interval stays inside [0,1] near the edge')
}

console.log('\nVERDICTS')
{
  ok(verdict(12, 24).call === 'unclear', '50% over 24 games proves nothing')
  ok(verdict(6, 24).call === 'below', '25% over 24 games is decisively below -- the measured-policy bug was real')
  // Instructive: 58% over 150 games is STILL unclear -- its interval bottoms
  // out just under 50%. 150 games resolves ~59%+ edges, nothing finer.
  ok(verdict(87, 150).call === 'unclear', '58% over 150 games is still not decisive')
  ok(verdict(90, 150).call === 'above', '60% over 150 games is')
  ok(verdict(870, 1500).call === 'above', 'and more data sharpens a real signal')
  ok(verdict(14, 24).call === 'unclear', '58% over 24 games is NOT yet a finding')
}

console.log('\nSEQUENTIAL RUNNER')
{
  // A decisive pairing should stop early; a knife-edge one should run to cap.
  const lopsided = await runPairing(async () => 1, { cap: 150, batch: 10, concurrency: 4 })
  ok(lopsided.early && lopsided.n <= 20, `a 100% pairing stops after one or two batches (${lopsided.n} games)`)
  let flip = 0
  const even = await runPairing(async () => (flip++ % 2 ? 1 : 0), { cap: 60, batch: 10, concurrency: 4 })
  ok(!even.early && even.n === 60, `a 50% pairing runs to the cap (${even.n})`)
  ok(even.call === 'unclear', 'and reports unclear, not a fake winner')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
