/**
 * Seeded test positions for the reference suite.
 *
 * Whole games from the opening almost never pass through a forced mate, so
 * these are sparse boards built directly: one side has the attacking material,
 * the other a king that tends to sit on the edge. Each seed yields at most one
 * position, always the same one, and only if it is legal under the game's own
 * rules (the side that just moved is not left in check) and could arise in play
 * (a freeze only ever lapses on its caster's turn).
 *
 *   attack -- the side to move is the attacker; its opponent is usually broke,
 *             because a player with gems can nearly always buy out of a mate.
 *   defend -- the side to move is the defender; the attacker has gems to spend.
 */
import {
  allSquares,
  createInitialState,
  inCheck,
  kingDistance,
  opposite,
  sqName,
} from '../../shared/spells.js'
import { loadFen } from './search.mjs'

/** Small deterministic generator (mulberry32) so a seed means the same board everywhere. */
export function seededRandom(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SQUARES = allSquares()
const ATTACKERS = ['q', 'r', 'r', 'b', 'n', 'p', 'p']
const DEFENDERS = ['r', 'b', 'n', 'p', 'p', 'p', 'q']
const GRAVE = ['p', 'n', 'b', 'r', 'q']
const onEdge = (sq) => 'ah'.includes(sq[0]) || '18'.includes(sq[1])

function boardRows(board) {
  const rows = []
  for (let rank = 7; rank >= 0; rank--) {
    let row = ''
    let empty = 0
    for (let file = 0; file < 8; file++) {
      const p = board[sqName(file, rank)]
      if (!p) {
        empty++
        continue
      }
      if (empty) {
        row += empty
        empty = 0
      }
      row += p.color === 'w' ? p.type.toUpperCase() : p.type
    }
    rows.push(row + (empty || ''))
  }
  return rows.join('/')
}

/**
 * Build the position for a seed, or null when the seed yields none.
 * The order of the random draws is part of the contract: changing it changes
 * every position, and with it the committed suite.
 */
export function buildPosition(seed, profile) {
  if (profile !== 'attack' && profile !== 'defend') throw new Error(`unknown profile ${profile}`)
  const r = seededRandom(seed)
  const pick = (list) => list[Math.floor(r() * list.length)]
  const board = {}
  const place = (type, color, allowed = () => true) => {
    for (let i = 0; i < 50; i++) {
      const sq = pick(SQUARES)
      if (board[sq] || !allowed(sq)) continue
      if (type === 'p' && (sq[1] === '1' || sq[1] === '8')) continue
      board[sq] = { type, color }
      return sq
    }
    return null
  }

  const mover = r() < 0.5 ? 'w' : 'b'
  const other = opposite(mover)
  const attacker = profile === 'attack' ? mover : other
  const defender = opposite(attacker)

  const edgeBias = r() < 0.7 ? onEdge : undefined
  const defKing = place('k', defender, edgeBias)
  const attKing = place('k', attacker, (sq) => kingDistance(sq, defKing) > 1)
  if (!defKing || !attKing) return null

  const nAttack = 2 + Math.floor(r() * 4)
  const nDefend = Math.floor(r() * 5)
  for (let i = 0; i < nAttack; i++) place(pick(ATTACKERS), attacker)
  for (let i = 0; i < nDefend; i++) place(pick(DEFENDERS), defender)

  const state = createInitialState(seed)
  if (profile === 'attack') {
    state.gems[attacker] = Math.floor(r() * 11)
    state.gems[defender] = r() < 0.7 ? Math.floor(r() * 2) : Math.floor(r() * 11)
  } else {
    state.gems[attacker] = 2 + Math.floor(r() * 9)
    state.gems[defender] = Math.floor(r() * 7)
  }
  for (const color of ['w', 'b']) {
    const n = Math.floor(r() * 3)
    for (let i = 0; i < n; i++) state.graveyard[color].push(pick(GRAVE))
  }

  const ply = 20 + (mover === 'b' ? 1 : 0)
  if (r() < (profile === 'attack' ? 0.45 : 0.3)) {
    const candidates = Object.keys(board).filter((sq) => board[sq].type !== 'k')
    if (candidates.length) {
      const square = pick(candidates)
      // A freeze cast on ply c lasts until ply c + 4, which is the caster's own
      // turn again. So a freeze on the mover's piece can only lapse on an odd
      // number of plies from now, and one on the opponent's piece exactly two
      // plies from now (four would mean it has not been cast yet).
      const late = r() < 0.5
      const remaining = board[square].color === mover ? (late ? 3 : 1) : 2
      state.frozen.push({ square, color: board[square].color, untilPly: ply + remaining })
    }
  }

  const position = { chess: loadFen(`${boardRows(board)} ${mover} - - 0 20`), state, ply }
  if (inCheck(position.chess, position.state, position.ply, other)) return null
  if (profile === 'defend' && inCheck(position.chess, position.state, position.ply)) return null
  return position
}
