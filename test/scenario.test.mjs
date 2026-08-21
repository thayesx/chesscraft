/**
 * End-to-end rule interactions that need the engine in the loop.
 * These are the cases where the spell layer changes what chess itself allows.
 */
import { Chess } from 'chess.js'
import { EnginePool } from '../server/engine.js'
import { chooseTurn, AI_CONFIG } from '../server/ai.js'
import { createInitialState, legalMoves, inCheck, teleportOptions, freezeTargets, kingDistance } from '../shared/spells.js'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }
const load = (f) => { const c = new Chess(); c.load(f, { skipValidation: true }); return c }

const pool = new EnginePool({ size: 3 })
await pool.start()

console.log('BUYING OUT OF CHECKMATE — Freeze is the cheap escape')
{
  // Kh8 with the white queen on g7 guarded by Kg6: mate by ordinary chess rules.
  const FEN = '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'
  const chess = load(FEN)
  const state = createInitialState(1)
  state.gems.b = 10

  ok(legalMoves(chess, state, 10).length === 0, 'black has no legal chess move')
  ok(inCheck(chess, state, 10, 'b'), 'and is in check -- ordinary checkmate')
  ok(freezeTargets(chess, state, 10, 'b').includes('g7'), 'Freeze can silence the mating queen')
  // The two-step range matters here: the queen and king blanket the whole 5x5 box.
  ok(teleportOptions(chess, state, 10, 'b').squares.length === 0,
     'Teleport cannot help -- every square within two steps is covered')

  const d = await chooseTurn({ pool, fen: FEN, state, ply: 10, color: 'b', cfg: AI_CONFIG })
  ok(d.spell?.type === 'FREEZE', `the engine buys its way out with Freeze (${d.spell?.type})`)
  ok(d.telemetry.chosen?.forced === true, 'and knows it was forced -- no legal move existed')
}

console.log('\nBUYING OUT OF DOUBLE CHECK — only Teleport works')
{
  // Ra8 along the back rank AND Bd5 down the diagonal: double check, so no single
  // piece can be silenced to answer it. Moving the king is the only escape.
  const FEN = 'R5k1/6pp/8/3B4/8/8/8/6K1 b - - 0 1'
  const chess = load(FEN)
  const state = createInitialState(1)
  state.gems.b = 10

  ok(legalMoves(chess, state, 10).length === 0, 'black has no legal chess move')
  ok(inCheck(chess, state, 10, 'b'), 'and is in double check')
  ok(freezeTargets(chess, state, 10, 'b').length === 0,
     'Freeze offers nothing -- silencing one checker leaves the other')
  const tp = teleportOptions(chess, state, 10, 'b')
  ok(tp.squares.length > 0, `Teleport has ${tp.squares.length} escape squares within two steps`)

  const d = await chooseTurn({ pool, fen: FEN, state, ply: 10, color: 'b', cfg: AI_CONFIG })
  ok(d.spell?.type === 'TELEPORT', `the engine teleports out (${d.spell?.type})`)
  ok(tp.squares.includes(d.spell.to), `to a square it verified as safe (${d.spell?.to})`)
}

console.log('\nTELEPORT IS KING-ONLY')
{
  const chess = load('r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1')
  const state = createInitialState(1)
  state.gems.w = 20
  const t = teleportOptions(chess, state, 0, 'w')
  ok(t.from === 'e1', 'the source is always the king, never another piece')
  ok(t.squares.every((sq) => !chess.get(sq)), 'every offered square is empty')
  ok(t.squares.every((sq) => kingDistance('e1', sq) <= 2), 'and within two king-steps')
  ok(t.squares.length > 0, `${t.squares.length} destinations on a crowded board`)
}

await pool.quit()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
