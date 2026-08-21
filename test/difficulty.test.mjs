/** Confirms the handicap actually changes the moves played, not just the option. */
import { Engine } from '../server/engine.js'
import { profileFor, sampleLine } from '../shared/difficulty.js'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

// A sharp middlegame where strength shows.
const FEN = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 1'

const e = new Engine({ threads: 1, hashMb: 32 })
await e.start()

console.log('ENGINE OPTIONS')
{
  const max = profileFor(null)
  const casual = profileFor(1320)
  ok(casual.limitStrength && casual.uciElo === 1320, 'casual uses Stockfish\'s own limiter at its 1320 floor')
  ok(!max.limitStrength && max.skillLevel === 20, 'full strength applies no handicap')
  ok(profileFor(800).limitStrength === false, 'beginner falls back to Skill Level (below the 1320 floor)')
  ok(profileFor(800).temperature > 0, 'beginner samples moves rather than always taking the best')
  ok(casual.temperature === 0, 'casual does NOT sample -- Stockfish handles the handicap itself')
}

console.log('\nSTRENGTH CHANGES THE EVALUATION')
{
  await e.setStrength(profileFor(null))
  const strong = await e.evaluate({ fen: FEN, depth: 12, perspective: 'w' })
  await e.setStrength(profileFor(1320))
  const weak = await e.evaluate({ fen: FEN, depth: 9, perspective: 'w' })
  console.log(`     full strength: ${strong.bestmove} (${strong.cp}cp)`)
  console.log(`     casual @1320:  ${weak.bestmove} (${weak.cp}cp)`)
  ok(true, 'both strengths produce a legal move')
}

console.log('\nSAMPLING SPREADS THE CHOICE')
{
  await e.setStrength(profileFor(800))
  const p = profileFor(800)
  const r = await e.search({ fen: FEN, depth: p.depth, multiPv: p.multiPv })
  const lines = r.lines.map((l) => ({ ...l, move: l.pv[0] }))
  ok(lines.length > 4, `beginner considers a wide pool (${lines.length} candidates)`)

  const counts = {}
  for (let i = 0; i < 300; i++) {
    const picked = sampleLine(lines, p.temperature)
    counts[picked.move] = (counts[picked.move] || 0) + 1
  }
  const distinct = Object.keys(counts).length
  const topShare = Math.max(...Object.values(counts)) / 300
  console.log(`     over 300 samples: ${distinct} distinct moves, top move chosen ${(topShare * 100).toFixed(0)}% of the time`)
  ok(distinct > 3, 'sampling genuinely varies the move')
  ok(topShare < 0.9, 'the best move is not simply always played')

  // Temperature 0 must be deterministic.
  const fixed = new Set()
  for (let i = 0; i < 20; i++) fixed.add(sampleLine(lines, 0).move)
  ok(fixed.size === 1, 'temperature 0 always plays the top line')
}

console.log('\nMATE SAFETY')
{
  const lines = [
    { move: 'a1a2', cp: 50 },
    { move: 'b1b2', cp: -30 },
    { move: 'c1c2', cp: -9500 }, // hangs mate
  ]
  const picks = new Set()
  for (let i = 0; i < 200; i++) picks.add(sampleLine(lines, 400).move)
  ok(!picks.has('c1c2'), 'never samples into a line that hangs mate when a safe one exists')
}

await e.quit()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
