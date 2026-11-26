/** The reference search and the seeded positions the AI is judged against. */
import { createInitialState } from '../shared/spells.js'
import { buildPosition } from '../tools/reference/positions.mjs'
import { classify, readSuite } from '../tools/reference/suite.mjs'
import {
  actions,
  actionKey,
  apply,
  countSequences,
  isMated,
  loadFen,
  matesInOne,
  matesInTwo,
  toRecord,
} from '../tools/reference/search.mjs'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }
const at = (fen, gems = {}, ply = 10) => {
  const state = createInitialState(1)
  Object.assign(state.gems, gems)
  return { chess: loadFen(fen), state, ply }
}
const keys = (list) => list.map(actionKey).sort().join(' ')

console.log('MATE IS DECIDED BY THE GAME\'S RULES, NOT PLAIN CHESS')
{
  const FEN = '7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'
  ok(isMated(at(FEN)), 'a broke king in a chess mate has lost')
  const rich = at(FEN, { b: 10 })
  ok(!isMated(rich), 'the same king with gems has not: it can still buy')
  ok(keys(actions(rich)) === 'FREEZE:g7 POKE:g7f7', `its whole turn list is two casts (${keys(actions(rich))})`)
}

console.log('\nFORCED MATES')
{
  const p = at('7k/8/5QK1/8/8/8/8/8 w - - 0 1')
  ok(keys(matesInOne(p)) === 'f6d8 f6f8 f6g7', `every mate in one is listed (${keys(matesInOne(p))})`)
  ok(matesInOne(p, { first: true }).length === 1, 'and the search can stop at the first')

  // Either king step boxes the king in: 1.Kb6 Kb8 2.Rd8#, or 1.Kc7 Ka7 2.Ra1#.
  const two = at('k7/8/2K5/8/8/8/8/3R4 w - - 0 1')
  ok(matesInOne(two).length === 0, 'rook ending: nothing mates at once')
  ok(keys(matesInTwo(two)) === 'c6b6 c6c7', `exactly two moves force mate next turn (${keys(matesInTwo(two))})`)
}

console.log('\nA TURN CHANGES THE WHOLE POSITION')
{
  const p = at('4k3/8/8/8/8/8/4q3/4K2R w - - 0 1', { w: 4, b: 0 })
  const taken = apply(p, { kind: 'move', from: 'e1', to: 'e2' })
  ok(taken.state.gems.w === 13 && taken.state.graveyard.b.join() === 'q', 'a capture pays gems and fills the graveyard')
  ok(taken.ply === p.ply + 1 && taken.chess.turn() === 'b', 'and hands the move over')
  ok(p.state.gems.w === 4 && p.chess.get('e2').type === 'q', 'without touching the position it came from')

  const cast = apply(at('4k3/8/8/8/8/8/4q3/4K2R w - - 0 1', { w: 4 }), { kind: 'spell', spell: { type: 'FREEZE', square: 'e2' } })
  ok(cast.state.gems.w === 0 && cast.chess.turn() === 'b', 'a cast costs its price and also ends the turn')
  ok(cast.state.frozen.length === 1, 'and leaves its freeze behind')
}

console.log('\nCOUNTING TURN SEQUENCES')
{
  const start = at('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', {}, 0)
  ok(countSequences(start, 1) === 20 && countSequences(start, 2) === 400, 'with no gems it is ordinary chess: 20, then 400')
  const p = at('7k/8/5QK1/8/8/8/8/8 w - - 0 1', { w: 3 })
  const one = countSequences(p, 1)
  ok(one === actions(p).length && one > 23, `gems add casts to the count (${one} turns)`)
  ok(countSequences(p, 2) === actions(p).reduce((n, a) => n + actions(apply(p, a)).length, 0), 'and depth two is the sum over them')
}

console.log('\nSEEDED POSITIONS')
{
  const a = buildPosition(64, 'attack')
  const b = buildPosition(64, 'attack')
  ok(JSON.stringify(toRecord(a)) === JSON.stringify(toRecord(b)), 'a seed always builds the same position')
  ok(JSON.stringify(toRecord(a)) !== JSON.stringify(toRecord(buildPosition(64, 'defend'))), 'the two profiles differ')

  const suite = readSuite()
  const kinds = new Set(suite.map((e) => e.kind))
  ok(['mate1-move', 'mate1-spell', 'mate1-frozen', 'mate2', 'defend'].every((k) => kinds.has(k)), `the suite covers every kind (${suite.length} entries)`)
  ok(suite.every((e) => e.accept.length > 0), 'and every entry has at least one accepted turn')
  for (const kind of ['mate1-spell', 'mate1-frozen', 'defend']) {
    const e = suite.find((x) => x.kind === kind)
    ok(JSON.stringify(classify(e.seed, e.profile)) === JSON.stringify(e), `a ${kind} entry re-derives from its seed alone`)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
