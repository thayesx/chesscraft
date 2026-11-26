/**
 * Reference search: exhaustive, slow, and built only from the rules in
 * shared/spells.js.
 *
 * This is the yardstick the AI is judged against, so it deliberately contains
 * no chess knowledge of its own -- no move ordering, no pruning beyond stopping
 * at the first refutation, no evaluation. A turn is "winning" here only when
 * the search has tried every reply and found mate behind each of them.
 *
 * A position is { chess, state, ply }, the same triple the rules take.
 */
import { Chess } from 'chess.js'
import {
  legalMoves,
  shopOptions,
  inCheck,
  makeMove,
  applySpell,
  flipSideToMove,
  recordCapture,
  award,
  opposite,
} from '../../shared/spells.js'

export function loadFen(fen) {
  const c = new Chess()
  c.load(fen, { skipValidation: true })
  return c
}

export const clonePosition = (p) => ({
  chess: loadFen(p.chess.fen()),
  state: JSON.parse(JSON.stringify(p.state)),
  ply: p.ply,
})

/** Plain-data form of a position, and back. */
export const toRecord = (p) => ({ fen: p.chess.fen(), state: JSON.parse(JSON.stringify(p.state)), ply: p.ply })
export const fromRecord = (r) => ({ chess: loadFen(r.fen), state: JSON.parse(JSON.stringify(r.state)), ply: r.ply })

/** Every spell the side to move could cast, one entry per distinct target. */
export function spellActions(p) {
  const color = p.chess.turn()
  const shop = shopOptions(p.chess, p.state, p.ply, color)
  const gems = p.state.gems[color]
  const out = []

  if (shop.FREEZE.usable) for (const square of shop.FREEZE.targets) out.push({ type: 'FREEZE', square })

  for (const opt of shop.REVIVE.pieces) {
    if (gems < opt.cost) continue
    for (const square of opt.squares) out.push({ type: 'REVIVE', piece: opt.piece, square })
  }

  // Swapping a with b is the same cast as swapping b with a.
  for (const type of ['SWAP', 'SIDESTEP']) {
    if (!shop[type].usable) continue
    const seen = new Set()
    for (const a of shop[type].squares) {
      for (const b of shop[type].partners[a] || []) {
        const pair = a < b ? a + b : b + a
        if (seen.has(pair)) continue
        seen.add(pair)
        out.push({ type, from: a, to: b })
      }
    }
  }

  for (const type of ['NUDGE', 'POKE']) {
    if (!shop[type].usable) continue
    for (const from of shop[type].sources) {
      for (const to of shop[type].targetsBySource[from] || []) out.push({ type, from, to })
    }
  }

  if (shop.TELEPORT.usable) {
    for (const to of shop.TELEPORT.squares) out.push({ type: 'TELEPORT', from: shop.TELEPORT.from, to })
  }
  return out
}

/** Every turn open to the side to move: a chess move or one cast. */
export function actions(p) {
  const moves = legalMoves(p.chess, p.state, p.ply).map((m) => ({
    kind: 'move',
    from: m.from,
    to: m.to,
    promotion: m.promotion,
  }))
  return [...moves, ...spellActions(p).map((spell) => ({ kind: 'spell', spell }))]
}

/** The position after a turn. Mirrors playMove / spendSpell in shared/game.js. */
export function apply(p, action) {
  const q = clonePosition(p)
  const color = q.chess.turn()
  if (action.kind === 'move') {
    const played = makeMove(q.chess, q.state, q.ply, action)
    if (!played.ok) throw new Error(`reference: illegal move ${actionKey(action)}`)
    q.chess = played.chess
    if (played.move.captured) {
      recordCapture(q.state, opposite(color), played.move.captured)
      award(q.state, color, played.move.captured)
    }
  } else {
    const cast = applySpell(q.chess, q.state, color, action.spell, q.ply)
    if (!cast.ok) throw new Error(`reference: illegal cast ${actionKey(action)}: ${cast.error}`)
    q.chess = loadFen(flipSideToMove(cast.chess.fen()))
  }
  q.ply += 1
  return q
}

function canBuy(p) {
  return Object.values(shopOptions(p.chess, p.state, p.ply, p.chess.turn())).some((e) => e.usable)
}

/** The side to move has lost: in check, no move, and nothing it can buy. */
export function isMated(p) {
  if (!inCheck(p.chess, p.state, p.ply)) return false
  if (legalMoves(p.chess, p.state, p.ply).length) return false
  return !canBuy(p)
}

/** Turns that mate at once. `first` stops at the first one found. */
export function matesInOne(p, { first = false } = {}) {
  const out = []
  for (const a of actions(p)) {
    if (!isMated(apply(p, a))) continue
    out.push(a)
    if (first) break
  }
  return out
}

/** With the opponent to move in `q`: does every reply run into mate in one? */
export function everyReplyLoses(q) {
  const replies = actions(q)
  if (!replies.length) return false // stalemate, or a mate the caller already handled
  for (const r of replies) {
    if (!matesInOne(apply(q, r), { first: true }).length) return false
  }
  return true
}

/** Turns that force mate on the following turn, whatever the reply. */
export function matesInTwo(p, { first = false } = {}) {
  const out = []
  for (const a of actions(p)) {
    if (!everyReplyLoses(apply(p, a))) continue
    out.push(a)
    if (first) break
  }
  return out
}

/** Number of distinct turn sequences of exactly `depth` turns. */
export function countSequences(p, depth) {
  if (depth === 0) return 1
  const list = actions(p)
  if (depth === 1) return list.length
  let n = 0
  for (const a of list) n += countSequences(apply(p, a), depth - 1)
  return n
}

/** A stable name for a turn: "e2e4", "e7e8q", "FREEZE:d4", "SWAP:a1c3", "REVIVE:d8q". */
export function actionKey(a) {
  if (a.kind === 'move') return `${a.from}${a.to}${a.promotion || ''}`
  const s = a.spell
  if (s.type === 'FREEZE') return `FREEZE:${s.square}`
  if (s.type === 'REVIVE') return `REVIVE:${s.square}${s.piece}`
  return `${s.type}:${s.from}${s.to}`
}

/** The same name for what chooseTurn returned. */
export function decisionKey(d) {
  if (d.spell) return actionKey({ kind: 'spell', spell: d.spell })
  return d.move || null
}
