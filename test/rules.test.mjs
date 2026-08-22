import { Chess } from 'chess.js'
import {
  createInitialState, boardMap, isAttacked, attackedSquares, teleportOptions, kingDistance,
  REVIVE_COSTS, PIECE_VALUE, configureCosts, SPELL_ORDER, shopOptions, sidestepOptions, pokeOptions,
  inCheck, legalMoves, freezeTargets, reviveOptions, swapOptions, nudgeOptions,
  applySpell, award, recordCapture, costOf, checkDisagreement, makeMove,
} from '../shared/spells.js'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }
const load = (fen) => { const c = new Chess(); c.load(fen, { skipValidation: true }); return c }
const frozenAt = (sq, color, until = 99) => ({ square: sq, color, untilPly: until })

console.log('ATTACK DETECTION')
{
  const c = load('8/8/8/3q4/8/8/8/K7 w - - 0 1')
  const b = boardMap(c)
  ok(attackedSquares(b, 'd5').includes('a5'), 'queen slides along the rank')
  ok(attackedSquares(b, 'd5').includes('a2'), 'queen slides along the diagonal')
  ok(isAttacked(b, 'a2', 'b'), 'a2 is attacked by black')

  // Pawns attack diagonally, never straight ahead.
  const p = boardMap(load('8/8/8/8/8/4P3/8/8 w - - 0 1'))
  ok(attackedSquares(p, 'e3').includes('d4') && attackedSquares(p, 'e3').includes('f4'), 'pawn attacks both diagonals')
  ok(!attackedSquares(p, 'e3').includes('e4'), 'pawn does NOT attack the square it pushes to')
}

console.log('\nFROZEN PIECES DO NOT ATTACK')
{
  // White rook e1 gives check to black king e8.
  const c = load('4k3/8/8/8/8/8/8/4R2K b - - 0 1')
  const st = createInitialState(1)
  ok(inCheck(c, st, 0, 'b'), 'unfrozen rook gives check')

  st.frozen = [frozenAt('e1', 'w')]
  ok(!inCheck(c, st, 0, 'b'), 'FROZEN rook does NOT give check')
  ok(checkDisagreement(c, st, 0), 'chess.js and our rules disagree here, as expected')
}

console.log('\nFROZEN PIECES STILL BLOCK (battery)')
{
  // Two white rooks stacked on the e-file; the FRONT one is frozen.
  // The front rook cannot check, and it still blocks the rear one.
  const c = load('4k3/8/8/8/8/8/4R3/4R2K b - - 0 1')
  const st = createInitialState(1)
  st.frozen = [frozenAt('e2', 'w')]
  const b = boardMap(c)
  ok(!isAttacked(b, 'e8', 'w', new Set(['e2'])), 'rear rook is still blocked by the frozen front rook')
  ok(!inCheck(c, st, 0, 'b'), 'no check: front rook frozen, rear rook blocked')

  // Sanity: freeze the REAR one instead and the front still checks.
  const st2 = createInitialState(1)
  st2.frozen = [frozenAt('e1', 'w')]
  ok(inCheck(c, st2, 0, 'b'), 'freezing the rear rook does not stop the front one checking')
}

console.log('\nFREEZE AS A CHECK ESCAPE')
{
  // Black to move, in check from the white rook on e1.
  const c = load('4k3/8/8/8/8/8/8/4R2K b - - 0 1')
  const st = createInitialState(1)
  st.gems.b = 10
  const targets = freezeTargets(c, st, 0, 'b')
  ok(targets.includes('e1'), 'freezing the checking rook is offered')
  ok(!targets.includes('h1'), 'freezing an irrelevant piece is NOT offered while in check')

  // Kings are never freezable -- a frozen king would be a near-unanswerable mate threat.
  const kingOnly = load('4k3/8/8/8/8/8/8/4K2R w - - 0 1')
  const st2 = createInitialState(1)
  st2.gems.w = 20
  ok(freezeTargets(kingOnly, st2, 0, 'w').length === 0, 'the enemy king cannot be frozen')

  const withPiece = load('4k2r/8/8/8/8/8/8/4K3 w - - 0 1')
  const t3 = freezeTargets(withPiece, st2, 0, 'w')
  ok(t3.includes('h8') && !t3.includes('e8'), 'other enemy pieces stay freezable, the king does not')

  const r = applySpell(c, st, 'b', { type: 'FREEZE', square: 'e1' }, 0)
  ok(r.ok, 'freeze applied')
  ok(st.gems.b === 6, 'charged 4 gems (10 -> 6)')
  ok(!inCheck(c, st, 0, 'b'), 'check is resolved by the freeze')
}

console.log('\nLEGAL MOVES EXPAND WHEN THE CHECKER IS FROZEN')
{
  // Black king e8, black rook a1; white rook e2 "checks" but is frozen.
  const c = load('4k3/8/8/8/8/8/4R3/r6K b - - 0 1')
  const st = createInitialState(1)
  const normal = c.moves({ verbose: true }).length

  st.frozen = [frozenAt('e2', 'w')]
  const ours = legalMoves(c, st, 0)
  ok(ours.length > normal, `more moves available than chess.js allows (${ours.length} vs ${normal})`)
  ok(ours.some((m) => m.from === 'a1' && m.to === 'a8'), 'the rook is free to move elsewhere, not forced to address check')
  ok(ours.some((m) => m.from === 'e8' && m.to === 'e7'), 'king may step along the frozen rook\'s file')
}

console.log('\nA FROZEN PIECE CAN STILL BE CAPTURED')
{
  // Black rook e5 can take the frozen white rook on e2.
  const c = load('4k3/8/8/4r3/8/8/4R3/7K b - - 0 1')
  const st = createInitialState(1)
  st.frozen = [frozenAt('e2', 'w')]
  const moves = legalMoves(c, st, 0)
  ok(moves.some((m) => m.from === 'e5' && m.to === 'e2' && m.captured === 'r'), 'capture onto the frozen square survives')
}

console.log('\nREVIVE — starting squares only')
{
  const c = load('rnbqkb1r/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
  const st = createInitialState(1)
  st.gems.b = 20
  recordCapture(st, 'b', 'n')
  const opts = reviveOptions(c, st, 0, 'b')
  const knight = opts.find((o) => o.piece === 'n')
  ok(Boolean(knight), 'captured knight is revivable')
  ok(knight.cost === 5, 'reviving a knight costs its value plus 2 (5 gems)')
  ok(knight.squares.includes('g8') && !knight.squares.includes('b8'), 'only the EMPTY starting square g8 is offered (b8 occupied)')
  ok(!knight.squares.includes('e5'), 'a non-starting square is not offered')
}

console.log('\nSWAP — own pieces only')
{
  // King on g1, off the d5-h1 diagonal -- on h1 white would already be in check
  // and every swap would be (correctly) refused for failing to answer it.
  const c = load('4k3/8/8/3q4/8/8/R3N3/6K1 w - - 0 1')
  const st = createInitialState(1)
  const o = swapOptions(c, st, 0, 'w')
  ok(!o.squares.includes('g1') && !o.squares.includes('e8'), 'kings are excluded')
  ok(o.partners['a2'] && o.partners['a2'].includes('e2'), 'two of your own pieces may swap (rook <-> knight)')
  ok(!(o.partners['a2'] || []).includes('d5'), 'an ENEMY piece is not a valid swap partner')
  ok(!o.squares.includes('d5'), 'enemy pieces are not offered as swap sources')

  // A swap that exposes our own king is still rejected.
  const c2 = load('4k3/8/8/8/8/8/4R3/4K2r w - - 0 1')
  const o2 = swapOptions(c2, createInitialState(1), 0, 'w')
  ok(!(o2.partners['e2'] || []).length, 'a swap that would expose our own king is rejected')
}

console.log('\nNUDGE — own pieces only')
{
  const c = load('4k3/8/8/8/3P4/8/8/4K3 w - - 0 1')
  const st = createInitialState(1)
  const n = nudgeOptions(c, st, 0, 'w')
  ok(n.targetsBySource['d4'].includes('c3'), 'a pawn may be nudged diagonally backwards')
  ok(n.targetsBySource['d4'].length === 8, 'all 8 directions available on an empty board')
  // A king-nudge is always a strictly worse king move (same empty-destination
  // and safety rules, plus a fee), so the king is not a nudge source at all.
  ok(!n.sources.includes('e1'), 'your own king cannot be nudged')
  ok(!n.sources.includes('e8'), 'enemy pieces cannot be nudged at all')

  const c2 = load('4k3/8/8/8/3P4/3N4/8/4K3 w - - 0 1')
  const n2 = nudgeOptions(c2, createInitialState(1), 0, 'w')
  ok(!n2.targetsBySource['d4'].includes('d3'), 'cannot nudge onto an occupied square')

  const c3 = load('4k3/8/8/8/8/8/8/P3K3 w - - 0 1')
  const n3 = nudgeOptions(c3, createInitialState(1), 0, 'w')
  ok(!(n3.targetsBySource['a2'] || []).includes('a1'), 'pawn cannot be nudged onto rank 1')
}

console.log('\nTELEPORT — king only, two steps, no path needed')
{
  const c = load('4k3/8/8/8/8/8/4R3/4K3 w - - 0 1')
  const st = createInitialState(1)
  const t = teleportOptions(c, st, 0, 'w')
  ok(t.from === 'e1', 'source is always your own king')
  ok(!t.squares.includes('e2'), 'occupied squares are excluded')

  // Range is king-distance, so the 5x5 box around the king and nothing beyond.
  ok(t.squares.every((sq) => kingDistance('e1', sq) <= 2), 'every destination is within two king-steps')
  ok(t.squares.includes('c3'), 'a two-step square is offered')
  ok(!t.squares.includes('b4'), 'three steps away is refused')
  ok(!t.squares.includes('h8'), 'the far side of the board is refused')

  // Teleporting is not walking: blockers do not matter, only the destination.
  const walled = load('7k/8/8/3PPP2/3PKP2/3PPP2/8/8 w - - 0 1')
  const stw = createInitialState(1)
  ok(legalMoves(walled, stw, 0).filter((m) => m.piece === 'k').length === 0, 'a walled-in king has no legal moves')
  const tw = teleportOptions(walled, stw, 0, 'w')
  ok(tw.squares.includes('c2'), 'yet it can teleport through a fully blocked path')
  ok(tw.squares.includes('e6'), 'and hop directly over its own pawn')

  // Landing beside the enemy king is illegal -- adjacent kings attack each other.
  const c2 = load('8/8/8/3k4/8/3K4/8/8 w - - 0 1')
  const t2 = teleportOptions(c2, createInitialState(1), 0, 'w')
  ok(!t2.squares.includes('d4') && !t2.squares.includes('c4'), 'cannot land adjacent to the enemy king')

  // A square under attack is refused.
  const c3 = load('4k3/8/8/8/8/8/r7/4K3 w - - 0 1')
  const t3 = teleportOptions(c3, createInitialState(1), 0, 'w')
  ok(!t3.squares.some((sq) => sq[1] === '2'), "squares on the enemy rook's rank are refused")

  // A frozen king cannot teleport.
  const st4 = createInitialState(1)
  st4.frozen = [frozenAt('e1', 'w')]
  ok(teleportOptions(c, st4, 0, 'w').squares.length === 0, 'a frozen king cannot teleport')
}

console.log('\nSIDESTEP — adjacent own-piece swap')
{
  // NOTE the pawn-strand rule shapes this spell: a back-rank piece can never
  // sidestep with a rank-2 pawn (the pawn would land on rank 1), so the early
  // game is back-rank reorganisation and pawn tricks arrive in the middlegame.
  const c = load('4k3/8/8/8/8/8/5PPP/4NBK1 w - - 0 1')
  const st = createInitialState(1)
  const o = sidestepOptions(c, st, 0, 'w')
  ok((o.partners['e1'] || []).includes('f1'), 'two adjacent back-rank pieces may sidestep (Ne1<->Bf1)')
  ok(!(o.partners['f1'] || []).includes('g2'), 'a back-rank piece cannot sidestep with a rank-2 pawn (pawn would strand)')
  ok(!(o.partners['e1'] || []).includes('g1'), 'the king cannot sidestep')

  // Midgame pawn sidesteps are legal when the pawn stays off the back ranks.
  const mid = load('4k3/8/8/8/8/5N2/6P1/6K1 w - - 0 1')
  const om = sidestepOptions(mid, createInitialState(1), 0, 'w')
  ok((om.partners['f3'] || []).includes('g2'), 'knight<->pawn sidestep works once the pawn lands mid-board')

  // Every sidestep pair must also be a legal full-swap pair (it is a subset).
  const full = swapOptions(c, st, 0, 'w')
  ok(o.squares.every((a) => (o.partners[a] || []).every((b) => (full.partners[a] || []).includes(b))),
     'sidestep is a strict subset of swap')
}

console.log('\nPOKE — push an enemy piece')
{
  const c = load('4k3/8/8/3n4/8/8/8/4K3 w - - 0 1')
  const st = createInitialState(1)
  const o = pokeOptions(c, st, 0, 'w')
  ok(o.sources.includes('d5'), 'an enemy knight can be poked')
  ok(!o.sources.includes('e8'), 'the enemy king cannot be poked')
  ok((o.targetsBySource['d5'] || []).includes('c5'), 'onto an adjacent empty square')

  // Poking a piece may not expose the caster's own king.
  const st2 = createInitialState(1)
  st2.frozen = [{ square: 'd5', color: 'b', untilPly: 99 }]
  ok(!pokeOptions(c, st2, 0, 'w').sources.includes('d5'), 'a frozen piece cannot be poked')

  // A poked pawn may not land on a back rank.
  const c3 = load('4k3/8/8/8/8/8/2p5/4K3 w - - 0 1')
  const o3 = pokeOptions(c3, createInitialState(1), 0, 'w')
  ok(!(o3.targetsBySource['c2'] || []).some((sq) => sq[1] === '1'), 'a poked pawn cannot be stranded on rank 1')
}

console.log('\nGEMS')
{
  const st = createInitialState(1)
  award(st, 'w', 'q')
  award(st, 'w', 'p')
  ok(st.gems.w === 10, 'queen + pawn = 10 gems')
  ok(costOf('FREEZE') === 4 && costOf('SWAP') === 6 && costOf('TELEPORT') === 7, 'fixed costs')
  ok(costOf('REVIVE', { piece: 'r' }) === 7, 'revive priced at the piece value plus 2')
  ok(costOf('REVIVE', { piece: 'p' }) === 3, 'a pawn costs 3, not 1')
  ok(costOf('REVIVE', { piece: 'q' }) === 11, 'a queen costs 11, not 9')
  ok(
    ['p', 'n', 'b', 'r', 'q'].every((t) => REVIVE_COSTS[t] === PIECE_VALUE[t] + 2),
    'the served price table matches value + 2 for every piece',
  )

  const c = load('4k3/8/8/8/8/8/8/4K3 w - - 0 1')
  const poor = createInitialState(1)
  const r = applySpell(c, poor, 'w', { type: 'FREEZE', square: 'e8' }, 0)
  ok(!r.ok && /Not enough gems/.test(r.error), 'cannot buy without gems')
}


console.log('\nMAKING MOVES CHESS.JS WOULD REFUSE')
{
  // Black king e8, black rook a1. White rook e2 "checks" but is frozen, so
  // black is free to ignore it -- chess.js would only allow evasions.
  const c = load('4k3/8/8/8/8/8/4R3/r6K b - - 0 1')
  const st = createInitialState(1)
  st.frozen = [frozenAt('e2', 'w')]

  let threw = false
  try { load('4k3/8/8/8/8/8/4R3/r6K b - - 0 1').move({ from: 'a1', to: 'a8' }) } catch { threw = true }
  ok(threw, 'chess.js refuses Ra8 outright (it thinks black is in check)')

  const r = makeMove(c, st, 0, { from: 'a1', to: 'a8' })
  ok(r.ok && r.manual, 'our makeMove plays it via the manual path')
  ok(r.chess.get('a8') && r.chess.get('a8').type === 'r', 'rook actually landed on a8')
  ok(!r.chess.get('a1'), 'and left a1')
  ok(r.chess.turn() === 'w', 'side to move flipped to white')
  ok(r.move.san === 'Ra8', `notation produced (${r.move.san})`)

  // Capturing the frozen rook still works and goes through chess.js normally.
  const c2 = load('4k3/8/8/4r3/8/8/4R3/7K b - - 0 1')
  const st2 = createInitialState(1)
  st2.frozen = [frozenAt('e2', 'w')]
  const r2 = makeMove(c2, st2, 0, { from: 'e5', to: 'e2' })
  ok(r2.ok && r2.chess.get('e2').color === 'b', 'capturing the frozen rook works')

  // Castling rights survive the manual path correctly.
  const c3 = load('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1')
  const st3 = createInitialState(1)
  st3.frozen = [frozenAt('a8', 'b')]
  const r3 = makeMove(c3, st3, 0, { from: 'e1', to: 'e2' })
  const rights = r3.chess.fen().split(' ')[2]
  ok(!rights.includes('K') && !rights.includes('Q'), `white loses castling after the king moves (${rights})`)
  ok(rights.includes('k') && rights.includes('q'), 'black keeps its rights')
}

console.log('\nRUNTIME COST OVERRIDES (balance harness)')
{
  configureCosts({ costs: { TELEPORT: 3, FREEZE: 6 }, reviveSurcharge: 4 })
  ok(costOf('TELEPORT') === 3 && costOf('FREEZE') === 6, 'fixed costs re-price')
  ok(costOf('REVIVE', { piece: 'p' }) === 5, 'revive surcharge re-prices (pawn 1+4)')
  ok(REVIVE_COSTS.q === 13, 'the served price table follows')
  ok(SPELL_ORDER.indexOf('TELEPORT') < SPELL_ORDER.indexOf('FREEZE'), 'display order re-sorts by the new prices')

  // Affordability must follow the override, not the default.
  const c = load('4k3/8/8/8/8/8/8/4K2R w - - 0 1')
  const st = createInitialState(1)
  st.gems.w = 3
  ok(shopOptions(c, st, 0, 'w').TELEPORT.affordable, 'a re-priced spell becomes affordable at its new cost')

  configureCosts()
  ok(costOf('TELEPORT') === 7 && costOf('FREEZE') === 4 && REVIVE_COSTS.p === 3, 'no-arg call restores every default')
  ok(SPELL_ORDER[SPELL_ORDER.length - 1] === 'REVIVE', 'and the default order')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
