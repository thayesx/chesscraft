/**
 * Rough strength check.
 *
 * Plays our handicapped opponent against Stockfish pinned at its own 1320 floor.
 * This does not yield a precise rating -- that needs hundreds of games -- but it
 * does tell us which side of the reference we are on, which is what matters when
 * the target (1000) sits below anything Stockfish will report natively.
 *
 *   node test/calibrate.test.mjs <preset> <games>
 */
import { Chess } from 'chess.js'
import { Engine } from '../server/engine.js'
import { profileFor, presetById, sampleLine } from '../shared/difficulty.js'

const presetId = process.argv[2] || 'casual'
const games = Number(process.argv[3] || 10)
const preset = presetById(presetId)
const profile = profileFor(preset.elo)

const REF_ELO = 1320 // Stockfish's minimum -- our reference opponent

const us = new Engine({ threads: 1, hashMb: 32 })
const ref = new Engine({ threads: 1, hashMb: 32 })
await Promise.all([us.start(), ref.start()])
await us.setStrength(profile)
await ref.setStrength({ limitStrength: true, uciElo: REF_ELO, skillLevel: 20 })

let wins = 0, losses = 0, draws = 0

for (let g = 0; g < games; g++) {
  const chess = new Chess()
  const weWhite = g % 2 === 0
  let plies = 0

  while (!chess.isGameOver() && plies < 200) {
    const ourTurn = (chess.turn() === 'w') === weWhite
    let move
    if (ourTurn) {
      const legal = chess.moves({ verbose: true })
      const r = await us.search({
        fen: chess.fen(),
        depth: profile.depth,
        multiPv: Math.min(profile.multiPv, legal.length),
      })
      const lines = r.lines.map((l) => ({ ...l, move: l.pv[0] }))
      const picked = sampleLine(lines, profile.temperature)
      move = picked ? picked.move : r.bestmove
    } else {
      const r = await ref.search({ fen: chess.fen(), depth: 10, multiPv: 1 })
      move = r.bestmove
    }
    if (!move) break
    try {
      chess.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] || 'q' })
    } catch { break }
    plies++
  }

  let result = 'draw'
  if (chess.isCheckmate()) {
    const loserIsWhite = chess.turn() === 'w'
    result = loserIsWhite === weWhite ? 'loss' : 'win'
  }
  if (result === 'win') wins++
  else if (result === 'loss') losses++
  else draws++
  process.stdout.write(result === 'win' ? 'W' : result === 'loss' ? 'L' : 'D')
}

const score = (wins + draws / 2) / games
// Standard Elo expectation inverted: how far from the reference does this score sit?
const delta = score === 0 ? -800 : score === 1 ? 800 : Math.round(-400 * Math.log10(1 / score - 1))
console.log(`\n\n  preset:     ${preset.label} (target ${preset.elo ?? 'max'})`)
console.log(`  profile:    skill=${profile.skillLevel} depth=${profile.depth} multiPv=${profile.multiPv} temp=${profile.temperature}`)
console.log(`  vs Stockfish @${REF_ELO}: +${wins} =${draws} -${losses}  (score ${(score * 100).toFixed(0)}%)`)
console.log(`  implied rating: ~${REF_ELO + delta}`)

await Promise.all([us.quit(), ref.quit()])
