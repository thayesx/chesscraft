/**
 * Spell rules, the gems economy, and the modified legality logic they need.
 *
 * Imported by BOTH the Node server and the browser client -- `chess.js` resolves
 * via node_modules on the server and via an import map in the browser, so this
 * file must stay free of environment-specific APIs.
 *
 * THE HARD PART: a frozen piece cannot deliver check. chess.js derives check
 * purely from the position, so it cannot express "this piece is here, still
 * blocks lines, but no longer attacks". Everything under "attack detection"
 * below exists to answer that question ourselves.
 */

import { Chess } from 'chess.js'

export const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }

/**
 * Bringing a piece back costs a gem more than the piece is worth, so a revive is
 * never a straight refund of the capture that paid for it.
 */
export let REVIVE_SURCHARGE = 2

/**
 * Override spell prices at runtime.
 *
 * Exists for the balance harness: elasticity sweeps re-price a spell and replay
 * the same tournament, which must not require editing source. Mutates the live
 * tables (SPELL_TYPES costs, REVIVE_COSTS, SPELL_ORDER) so every consumer --
 * shop, AI, serializer -- sees the new prices with no special cases.
 * Call with no arguments to restore the defaults.
 */
const DEFAULT_COSTS = { FREEZE: 4, SWAP: 6, NUDGE: 3, TELEPORT: 7, SIDESTEP: 2, POKE: 2 }
const DEFAULT_SURCHARGE = 2

export function configureCosts({ costs = {}, reviveSurcharge } = {}) {
  for (const key of Object.keys(DEFAULT_COSTS)) {
    SPELL_TYPES[key].cost = costs[key] ?? DEFAULT_COSTS[key]
  }
  REVIVE_SURCHARGE = reviveSurcharge ?? DEFAULT_SURCHARGE
  for (const t of Object.keys(REVIVE_COSTS)) REVIVE_COSTS[t] = reviveCost(t)
  SPELL_ORDER.length = 0
  SPELL_ORDER.push(
    ...Object.keys(SPELL_TYPES).sort((a, b) => {
      const ca = SPELL_TYPES[a].cost
      const cb = SPELL_TYPES[b].cost
      if (ca === null) return 1
      if (cb === null) return -1
      return ca - cb
    }),
  )
}

export function reviveCost(type) {
  return (PIECE_VALUE[type] || 0) + REVIVE_SURCHARGE
}

/** Every revivable piece and what it costs -- the single source of that pricing. */
export const REVIVE_COSTS = Object.fromEntries(
  Object.keys(PIECE_VALUE)
    .filter((t) => t !== 'k')
    .map((t) => [t, reviveCost(t)]),
)
export const PIECE_NAME = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' }

export const SPELL_TYPES = {
  FREEZE: {
    id: 'FREEZE',
    name: 'Freeze',
    cost: 4,
    color: '#5fc8e8',
    icon: '❄',
    blurb: 'An enemy piece cannot move for 2 turns, and cannot give check while frozen. Kings cannot be frozen.',
  },
  REVIVE: {
    id: 'REVIVE',
    name: 'Revive',
    cost: null, // priced at the value of the piece being brought back
    color: '#7bd88f',
    icon: '✦',
    blurb: 'Return a captured piece to one of its own starting squares, if empty. Costs its value plus 2.',
  },
  SWAP: {
    id: 'SWAP',
    name: 'Swap',
    cost: 6,
    color: '#b98cf0',
    icon: '⇄',
    blurb: 'Swap the positions of any two of your own pieces. Not your king.',
  },
  NUDGE: {
    id: 'NUDGE',
    name: 'Nudge',
    cost: 3,
    color: '#f2c14e',
    icon: '↗',
    blurb: 'Move one of your own pieces one square in any direction, onto an empty square. Not your king.',
  },
  SIDESTEP: {
    id: 'SIDESTEP',
    name: 'Sidestep',
    cost: 2,
    color: '#5eead4',
    icon: '⇋',
    blurb: 'Swap two of your own adjacent pieces. Not your king.',
  },
  POKE: {
    id: 'POKE',
    name: 'Poke',
    cost: 2,
    color: '#fb923c',
    icon: '➤',
    blurb: 'Push an enemy piece one square in any direction, onto an empty square. Not the king.',
  },
  TELEPORT: {
    id: 'TELEPORT',
    name: 'Teleport',
    cost: 7,
    color: '#e5645e',
    icon: '◎',
    blurb: 'Teleport your king up to two squares in any direction, onto an empty square. No clear path needed.',
  },
}

export const SPELL_IDS = Object.keys(SPELL_TYPES)

/**
 * Display order: cheapest first, with Revive last because its price varies with
 * the piece being brought back. Derived from the costs rather than hardcoded, so
 * retuning a price reorders the list automatically.
 */
export const SPELL_ORDER = [...SPELL_IDS].sort((a, b) => {
  const ca = SPELL_TYPES[a].cost
  const cb = SPELL_TYPES[b].cost
  if (ca === null) return 1
  if (cb === null) return -1
  return ca - cb
})

export const CONFIG = {
  freezeTurns: 2, // a freeze blocks the target's next 2 turns
  teleportRange: 2, // king-steps; the king jumps, so nothing in between blocks it
  startingGems: 0,
}

/** Where each piece type begins the game -- the only squares REVIVE may use. */
export const START_SQUARES = {
  w: {
    p: ['a2', 'b2', 'c2', 'd2', 'e2', 'f2', 'g2', 'h2'],
    r: ['a1', 'h1'],
    n: ['b1', 'g1'],
    b: ['c1', 'f1'],
    q: ['d1'],
    k: ['e1'],
  },
  b: {
    p: ['a7', 'b7', 'c7', 'd7', 'e7', 'f7', 'g7', 'h7'],
    r: ['a8', 'h8'],
    n: ['b8', 'g8'],
    b: ['c8', 'f8'],
    q: ['d8'],
    k: ['e8'],
  },
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const KNIGHT_DELTAS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]]
const KING_DELTAS = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]]
const ROOK_DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]]
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, -1], [-1, 1]]

export const NUDGE_DELTAS = KING_DELTAS

/* ------------------------------ geometry ------------------------------ */

export const fileIdx = (sq) => sq.charCodeAt(0) - 97
export const rankIdx = (sq) => parseInt(sq[1], 10) - 1
export const sqName = (f, r) => `${FILES[f]}${r + 1}`
const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8
export const opposite = (c) => (c === 'w' ? 'b' : 'w')

export function allSquares() {
  const out = []
  for (let r = 7; r >= 0; r--) for (let f = 0; f < 8; f++) out.push(sqName(f, r))
  return out
}

/** chess.js position -> plain { square: {type, color} } map. */
export function boardMap(chess) {
  const out = {}
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell) out[cell.square] = { type: cell.type, color: cell.color }
    }
  }
  return out
}

/* --------------------------- attack detection --------------------------- */

/**
 * Every square the piece on `sq` attacks. Sliding pieces stop at the first
 * occupied square (which they still attack -- it may be capturable).
 * Pawns attack diagonally only; their forward pushes are not attacks.
 */
export function attackedSquares(board, sq) {
  const p = board[sq]
  if (!p) return []
  const f = fileIdx(sq)
  const r = rankIdx(sq)
  const out = []

  const slide = (dirs) => {
    for (const [df, dr] of dirs) {
      let nf = f + df
      let nr = r + dr
      while (onBoard(nf, nr)) {
        const name = sqName(nf, nr)
        out.push(name)
        if (board[name]) break // blocked, but the blocker itself is attacked
        nf += df
        nr += dr
      }
    }
  }

  switch (p.type) {
    case 'p': {
      const dr = p.color === 'w' ? 1 : -1
      for (const df of [-1, 1]) if (onBoard(f + df, r + dr)) out.push(sqName(f + df, r + dr))
      break
    }
    case 'n':
      for (const [df, dr] of KNIGHT_DELTAS) if (onBoard(f + df, r + dr)) out.push(sqName(f + df, r + dr))
      break
    case 'b':
      slide(BISHOP_DIRS)
      break
    case 'r':
      slide(ROOK_DIRS)
      break
    case 'q':
      slide([...ROOK_DIRS, ...BISHOP_DIRS])
      break
    case 'k':
      for (const [df, dr] of KING_DELTAS) if (onBoard(f + df, r + dr)) out.push(sqName(f + df, r + dr))
      break
    default:
      break
  }
  return out
}

/**
 * Is `target` attacked by `byColor`, ignoring any piece standing on a frozen
 * square? Frozen pieces still occupy their square (so they keep blocking lines)
 * but contribute no attacks -- which is exactly "cannot deliver check".
 */
export function isAttacked(board, target, byColor, frozen = new Set()) {
  for (const sq of Object.keys(board)) {
    const p = board[sq]
    if (p.color !== byColor) continue
    if (frozen.has(sq)) continue
    if (attackedSquares(board, sq).includes(target)) return true
  }
  return false
}

export function kingSquare(board, color) {
  for (const sq of Object.keys(board)) {
    const p = board[sq]
    if (p.type === 'k' && p.color === color) return sq
  }
  return null
}

/* ------------------------------- freezes ------------------------------- */

export function createInitialState(seed = 12345) {
  return {
    gems: { w: CONFIG.startingGems, b: CONFIG.startingGems },
    frozen: [], // { square, color, untilPly }
    graveyard: { w: [], b: [] }, // pieces of each colour that have been captured
    revived: { w: [], b: [] },
    seed,
    log: [],
  }
}

/** Freezes still in force. A freeze lapses if its piece was captured or replaced. */
export function activeFreezes(chess, state, ply) {
  const board = boardMap(chess)
  return state.frozen.filter((f) => {
    if (ply >= f.untilPly) return false
    const piece = board[f.square]
    return Boolean(piece) && piece.color === f.color
  })
}

export function frozenSquares(chess, state, ply) {
  return new Set(activeFreezes(chess, state, ply).map((f) => f.square))
}

/** Freeze bookkeeping keyed off a board map rather than a Chess instance. */
function frozenSquaresFromBoard(board, state, ply) {
  const out = new Set()
  for (const f of state.frozen) {
    if (ply >= f.untilPly) continue
    const piece = board[f.square]
    if (piece && piece.color === f.color) out.add(f.square)
  }
  return out
}

/* ------------------------- modified legality ------------------------- */

/** Apply a chess.js verbose move to a plain board map, castling and en passant included. */
export function boardAfterMove(board, m) {
  const b = { ...board }
  const piece = b[m.from]
  if (!piece) return b
  delete b[m.from]

  if (m.flags && m.flags.includes('e')) {
    // En passant: the captured pawn sits beside the destination, not on it.
    const behind = piece.color === 'w' ? -1 : 1
    delete b[sqName(fileIdx(m.to), rankIdx(m.to) + behind)]
  }

  b[m.to] = { type: m.promotion || piece.type, color: piece.color }

  if (m.flags && m.flags.includes('k')) {
    const r = piece.color === 'w' ? '1' : '8'
    delete b[`h${r}`]
    b[`f${r}`] = { type: 'r', color: piece.color }
  }
  if (m.flags && m.flags.includes('q')) {
    const r = piece.color === 'w' ? '1' : '8'
    delete b[`a${r}`]
    b[`d${r}`] = { type: 'r', color: piece.color }
  }
  return b
}

/** Would this move leave our own king attacked by a piece that is not frozen? */
function moveIsSafe(board, state, m, ply, color) {
  const after = boardAfterMove(board, m)
  const k = kingSquare(after, color)
  if (!k) return false
  return !isAttacked(after, k, opposite(color), frozenSquaresFromBoard(after, state, ply))
}

/**
 * Capture moves onto `square`, rebuilt by hand.
 *
 * Needed because generating moves against a board where frozen enemy pieces have
 * been neutralised loses the spell to capture them. We find our own non-frozen
 * pieces that attack the square and synthesise the captures.
 */
function captureMovesOnto(board, square, color, frozen) {
  const victim = board[square]
  if (!victim || victim.color === color) return []
  const out = []
  const targetRank = rankIdx(square)

  for (const from of Object.keys(board)) {
    const p = board[from]
    if (p.color !== color) continue
    if (frozen.has(from)) continue
    if (!attackedSquares(board, from).includes(square)) continue

    const base = { from, to: square, piece: p.type, color, captured: victim.type, flags: 'c' }
    const promoting = p.type === 'p' && (targetRank === 7 || targetRank === 0)
    if (promoting) {
      for (const promo of ['q', 'r', 'b', 'n']) out.push({ ...base, promotion: promo, flags: 'cp' })
    } else {
      out.push(base)
    }
  }
  return out
}

/**
 * Legal moves with freeze rules applied.
 *
 * Fast path: with no active freezes this is plain chess.js.
 *
 * Slow path: frozen ENEMY pieces are swapped for knights of our own colour
 * before generation. A friendly knight blocks the square exactly as the frozen
 * piece did, but cannot attack us, pin us, or check us -- which is precisely the
 * rule we want. We then discard the fake pieces' own moves, restore the captures
 * that swap destroyed, drop moves by our own frozen pieces, and re-verify every
 * survivor against the REAL board.
 */
export function legalMoves(chess, state, ply) {
  const frozen = frozenSquares(chess, state, ply)
  if (frozen.size === 0) return chess.moves({ verbose: true })

  const me = chess.turn()
  const board = boardMap(chess)
  const enemyFrozen = [...frozen].filter((sq) => board[sq] && board[sq].color !== me)

  let candidates
  if (enemyFrozen.length) {
    const probe = new Chess()
    probe.load(chess.fen(), { skipValidation: true })
    for (const sq of enemyFrozen) {
      probe.remove(sq)
      probe.put({ type: 'n', color: me }, sq)
    }
    candidates = probe.moves({ verbose: true }).filter((m) => !enemyFrozen.includes(m.from))
    for (const sq of enemyFrozen) candidates.push(...captureMovesOnto(board, sq, me, frozen))
  } else {
    candidates = chess.moves({ verbose: true })
  }

  return candidates.filter((m) => !frozen.has(m.from)).filter((m) => moveIsSafe(board, state, m, ply, me))
}

export function legalMovesUci(chess, state, ply) {
  return legalMoves(chess, state, ply).map(moveToUci)
}

export function moveToUci(move) {
  return `${move.from}${move.to}${move.promotion || ''}`
}

/** Check, judged by our rules rather than chess.js's. */
export function inCheck(chess, state, ply, color = chess.turn()) {
  const board = boardMap(chess)
  const k = kingSquare(board, color)
  if (!k) return false
  return isAttacked(board, k, opposite(color), frozenSquares(chess, state, ply))
}

/**
 * True when chess.js and our rules disagree about check -- i.e. the only pieces
 * attacking our king are frozen. Stockfish shares chess.js's view, so this flags
 * the positions where the engine will be more constrained than we actually are.
 */
export function checkDisagreement(chess, state, ply) {
  return chess.inCheck() && !inCheck(chess, state, ply)
}

/* ------------------------------- gems ------------------------------- */

export function award(state, color, pieceType) {
  state.gems[color] += PIECE_VALUE[pieceType] || 0
}

export function recordCapture(state, victimColor, type) {
  state.graveyard[victimColor].push(type)
}

/** Pieces of `color` that were captured and have not yet been brought back. */
export function availableRevives(state, color) {
  const pool = [...(state.graveyard[color] || [])]
  for (const spent of state.revived[color] || []) {
    const i = pool.indexOf(spent)
    if (i !== -1) pool.splice(i, 1)
  }
  return pool
}

export function costOf(type, action) {
  if (type === 'REVIVE') return reviveCost(action?.piece)
  return SPELL_TYPES[type].cost
}

export function canAfford(state, color, type, action) {
  return state.gems[color] >= costOf(type, action)
}

/* --------------------------- spell options --------------------------- */

/** Would the position that results from a spell leave our own king safe? */
function resultIsSafe(board, state, ply, color, extraFrozen = null) {
  const k = kingSquare(board, color)
  if (!k) return false
  const frozen = frozenSquaresFromBoard(board, state, ply)
  if (extraFrozen) frozen.add(extraFrozen)
  return !isAttacked(board, k, opposite(color), frozen)
}

/**
 * FREEZE targets: enemy pieces not already frozen, and only those whose freezing
 * leaves our king safe. This is what lets a freeze answer a check -- freezing the
 * checking piece is legal precisely because it removes the attack.
 */
export function freezeTargets(chess, state, ply, color) {
  const board = boardMap(chess)
  const already = frozenSquares(chess, state, ply)
  const out = []
  for (const sq of Object.keys(board)) {
    const p = board[sq]
    if (p.color === color) continue
    if (p.type === 'k') continue // kings cannot be frozen
    if (already.has(sq)) continue
    if (!resultIsSafe(board, state, ply, color, sq)) continue
    out.push(sq)
  }
  return out
}

/** REVIVE: a piece may only return to one of its own empty starting squares. */
export function reviveOptions(chess, state, ply, color) {
  const board = boardMap(chess)
  const pool = [...new Set(availableRevives(state, color))]
  const out = []
  for (const type of pool) {
    const squares = (START_SQUARES[color][type] || []).filter((sq) => {
      if (board[sq]) return false
      const after = { ...board, [sq]: { type, color } }
      return resultIsSafe(after, state, ply, color)
    })
    if (squares.length) out.push({ piece: type, cost: reviveCost(type), squares })
  }
  return out
}

function pawnWouldStrand(piece, square) {
  if (piece.type !== 'p') return false
  const r = rankIdx(square)
  return r === 0 || r === 7
}

/** SWAP: any two of your OWN pieces, king excluded. */
export function swapOptions(chess, state, ply, color) {
  const board = boardMap(chess)
  const squares = Object.keys(board).filter((sq) => board[sq].color === color && board[sq].type !== 'k')
  const partners = {}
  for (const a of squares) {
    const list = []
    for (const b of squares) {
      if (a === b) continue
      const pa = board[a]
      const pb = board[b]
      if (pa.type === pb.type) continue // swapping identical pieces changes nothing
      if (pawnWouldStrand(pa, b) || pawnWouldStrand(pb, a)) continue
      const after = { ...board, [a]: pb, [b]: pa }
      if (!resultIsSafe(after, state, ply, color)) continue
      list.push(b)
    }
    if (list.length) partners[a] = list
  }
  return { squares: Object.keys(partners), partners }
}

/**
 * SIDESTEP: swap two of your OWN adjacent pieces -- the 2-gem sibling of Swap.
 * Same exclusions (no king, no same-type no-ops, no stranded pawns), plus the
 * pieces must touch. The opening use is the point: a bishop exchanging places
 * with the pawn in front of it is an instant fianchetto.
 */
export function sidestepOptions(chess, state, ply, color) {
  const full = swapOptions(chess, state, ply, color)
  const partners = {}
  for (const a of full.squares) {
    const near = (full.partners[a] || []).filter((b) => kingDistance(a, b) === 1)
    if (near.length) partners[a] = near
  }
  return { squares: Object.keys(partners), partners }
}

/**
 * POKE: push an ENEMY piece (never the king) one square onto an empty square.
 * The return of the original spec's nudge-enemy, as the cheap interactive spell.
 * A frozen piece cannot be poked, and the result must leave the caster's own
 * king safe (poking a pinner free, say, is checked like everything else).
 */
export function pokeOptions(chess, state, ply, color) {
  const board = boardMap(chess)
  const frozen = frozenSquares(chess, state, ply)
  const targets = {}
  for (const from of Object.keys(board)) {
    const p = board[from]
    if (p.color === color) continue
    if (p.type === 'k') continue
    if (frozen.has(from)) continue
    const f = fileIdx(from)
    const r = rankIdx(from)
    const list = []
    for (const [df, dr] of NUDGE_DELTAS) {
      const nf = f + df
      const nr = r + dr
      if (!onBoard(nf, nr)) continue
      const to = sqName(nf, nr)
      if (board[to]) continue
      if (pawnWouldStrand(p, to)) continue
      const after = { ...board }
      delete after[from]
      after[to] = p
      if (!resultIsSafe(after, state, ply, color)) continue
      list.push(to)
    }
    if (list.length) targets[from] = list
  }
  return { sources: Object.keys(targets), targetsBySource: targets }
}

/** NUDGE: one of your own pieces, one square in any direction, onto an empty square. */
export function nudgeOptions(chess, state, ply, color) {
  const board = boardMap(chess)
  const frozen = frozenSquares(chess, state, ply)
  const targets = {}

  for (const from of Object.keys(board)) {
    const p = board[from]
    if (p.color !== color) continue
    // Not the king: a king-nudge requires an empty destination and passes the
    // same safety check as a king MOVE, so it always duplicates a free move at
    // +2 gems -- a pure trap option.
    if (p.type === 'k') continue
    if (frozen.has(from)) continue // a frozen piece cannot be moved at all

    const f = fileIdx(from)
    const r = rankIdx(from)
    const list = []
    for (const [df, dr] of NUDGE_DELTAS) {
      const nf = f + df
      const nr = r + dr
      if (!onBoard(nf, nr)) continue
      const to = sqName(nf, nr)
      if (board[to]) continue // nudging is a move, not a capture
      if (pawnWouldStrand(p, to)) continue
      const after = { ...board }
      delete after[from]
      after[to] = p
      if (!resultIsSafe(after, state, ply, color)) continue
      list.push(to)
    }
    if (list.length) targets[from] = list
  }
  return { sources: Object.keys(targets), targetsBySource: targets }
}

/** King-move distance between two squares -- one step in any direction counts as 1. */
export function kingDistance(a, b) {
  return Math.max(Math.abs(fileIdx(a) - fileIdx(b)), Math.abs(rankIdx(a) - rankIdx(b)))
}

/**
 * TELEPORT: your king, up to `teleportRange` king-steps away, onto an empty square.
 *
 * Range is measured as king distance, so it is the 5x5 box around the king. The
 * king is teleporting rather than walking, so intervening pieces do NOT block --
 * only the destination has to be empty.
 *
 * The safety filter does the rest: it rejects squares where the king would stand
 * attacked, which also covers landing beside the enemy king, since adjacent kings
 * attack each other.
 */
export function teleportOptions(chess, state, ply, color) {
  const board = boardMap(chess)
  const from = kingSquare(board, color)
  if (!from) return { from: null, squares: [] }
  if (frozenSquares(chess, state, ply).has(from)) return { from, squares: [] }

  const squares = []
  for (const to of allSquares()) {
    if (to === from) continue
    if (kingDistance(from, to) > CONFIG.teleportRange) continue
    if (board[to]) continue
    const after = { ...board }
    delete after[from]
    after[to] = board[from]
    if (!resultIsSafe(after, state, ply, color)) continue
    squares.push(to)
  }
  return { from, squares }
}

/**
 * Everything `color` could buy right now.
 *
 * Two distinct flags, and the difference matters: `affordable` means the gems
 * are there, `usable` means there is also at least one legal target. A spell
 * can easily be affordable but unusable -- a Revive with an occupied home square,
 * a Freeze while every enemy piece is already frozen. Only `usable` should gate
 * a buy; treating `affordable` as "can buy" offers moves that will be rejected.
 */
export function shopOptions(chess, state, ply, color) {
  const gems = state.gems[color]
  const out = {}

  const freezeCost = SPELL_TYPES.FREEZE.cost
  const freezeAffordable = gems >= freezeCost
  const freeze = freezeAffordable ? freezeTargets(chess, state, ply, color) : []
  out.FREEZE = {
    cost: freezeCost,
    affordable: freezeAffordable,
    usable: freezeAffordable && freeze.length > 0,
    targets: freeze,
  }

  // Cheapest first: callers reaching for pieces[0] should get the affordable one.
  const revives = reviveOptions(chess, state, ply, color)
    .filter((r) => r.squares.length > 0)
    .sort((a, b) => a.cost - b.cost)
  const payable = revives.filter((r) => gems >= r.cost)
  out.REVIVE = {
    cost: revives.length ? Math.min(...revives.map((r) => r.cost)) : null,
    affordable: payable.length > 0,
    usable: payable.length > 0,
    pieces: revives,
  }

  const swapCost = SPELL_TYPES.SWAP.cost
  const swapAffordable = gems >= swapCost
  const swaps = swapAffordable ? swapOptions(chess, state, ply, color) : { squares: [], partners: {} }
  out.SWAP = {
    cost: swapCost,
    affordable: swapAffordable,
    usable: swapAffordable && swaps.squares.length > 0,
    ...swaps,
  }

  const nudgeCost = SPELL_TYPES.NUDGE.cost
  const nudgeAffordable = gems >= nudgeCost
  const nudge = nudgeAffordable ? nudgeOptions(chess, state, ply, color) : { sources: [], targetsBySource: {} }
  out.NUDGE = {
    cost: nudgeCost,
    affordable: nudgeAffordable,
    usable: nudgeAffordable && nudge.sources.length > 0,
    ...nudge,
  }

  for (const [key, gen] of [['SIDESTEP', sidestepOptions], ['POKE', pokeOptions]]) {
    const cost = SPELL_TYPES[key].cost
    const affordable = gems >= cost
    const opts = affordable
      ? gen(chess, state, ply, color)
      : key === 'SIDESTEP' ? { squares: [], partners: {} } : { sources: [], targetsBySource: {} }
    const usable = affordable && ((opts.squares && opts.squares.length > 0) || (opts.sources && opts.sources.length > 0))
    out[key] = { cost, affordable, usable, ...opts }
  }

  const tpCost = SPELL_TYPES.TELEPORT.cost
  const tpAffordable = gems >= tpCost
  const tp = tpAffordable ? teleportOptions(chess, state, ply, color) : { from: null, squares: [] }
  out.TELEPORT = {
    cost: tpCost,
    affordable: tpAffordable,
    usable: tpAffordable && tp.squares.length > 0,
    ...tp,
  }

  return out
}

/* ---------------------------- applying them ---------------------------- */

/**
 * Castling rights survive in the FEN even after a spell drags a king or rook
 * off its home square, so recompute them from the actual position.
 */
export function sanitizeCastling(chess) {
  const board = boardMap(chess)
  const parts = chess.fen().split(' ')
  let rights = ''
  const ok = (color, kingSq, rookSq, letter) => {
    const k = board[kingSq]
    const r = board[rookSq]
    if (k && k.type === 'k' && k.color === color && r && r.type === 'r' && r.color === color) rights += letter
  }
  const current = parts[2]
  if (current.includes('K')) ok('w', 'e1', 'h1', 'K')
  if (current.includes('Q')) ok('w', 'e1', 'a1', 'Q')
  if (current.includes('k')) ok('b', 'e8', 'h8', 'k')
  if (current.includes('q')) ok('b', 'e8', 'a8', 'q')
  parts[2] = rights || '-'
  parts[3] = '-'
  const next = new Chess()
  next.load(parts.join(' '), { skipValidation: true })
  return next
}

/** Flip the side to move -- spending a spell ends your turn without a move. */
export function flipSideToMove(fen) {
  const parts = fen.split(' ')
  parts[1] = parts[1] === 'w' ? 'b' : 'w'
  parts[3] = '-'
  return parts.join(' ')
}

/**
 * Apply a spell. Mutates `chess` and `state`, and charges the gems.
 * Returns { ok, error, chess } -- `chess` may be a NEW instance when castling
 * rights had to be recomputed.
 */
export function applySpell(chess, state, color, action, ply) {
  const type = action && action.type
  if (!SPELL_TYPES[type]) return { ok: false, error: `Unknown spell ${type}` }

  const cost = costOf(type, action)
  if (state.gems[color] < cost) {
    return { ok: false, error: `Not enough gems (need ${cost}, have ${state.gems[color]})` }
  }

  let result = chess

  if (type === 'FREEZE') {
    if (!freezeTargets(chess, state, ply, color).includes(action.square)) {
      return { ok: false, error: 'Cannot freeze that piece' }
    }
    state.frozen.push({
      square: action.square,
      color: opposite(color),
      untilPly: ply + CONFIG.freezeTurns * 2,
    })
  } else if (type === 'REVIVE') {
    const opt = reviveOptions(chess, state, ply, color).find((r) => r.piece === action.piece)
    if (!opt || !opt.squares.includes(action.square)) {
      return { ok: false, error: 'Cannot revive that piece there' }
    }
    state.revived[color].push(action.piece)
    chess.put({ type: action.piece, color }, action.square)
    result = sanitizeCastling(chess)
  } else if (type === 'SWAP') {
    const opts = swapOptions(chess, state, ply, color)
    if (!opts.partners[action.from] || !opts.partners[action.from].includes(action.to)) {
      return { ok: false, error: 'Cannot swap those pieces' }
    }
    const a = chess.get(action.from)
    const b = chess.get(action.to)
    chess.remove(action.from)
    chess.remove(action.to)
    chess.put({ type: a.type, color: a.color }, action.to)
    chess.put({ type: b.type, color: b.color }, action.from)
    // A frozen piece keeps its freeze when swapped, so follow it to its new square.
    for (const f of state.frozen) {
      if (f.square === action.from) f.square = action.to
      else if (f.square === action.to) f.square = action.from
    }
    result = sanitizeCastling(chess)
  } else if (type === 'SIDESTEP') {
    const opts = sidestepOptions(chess, state, ply, color)
    if (!opts.partners[action.from] || !opts.partners[action.from].includes(action.to)) {
      return { ok: false, error: 'Cannot sidestep those pieces' }
    }
    const a = chess.get(action.from)
    const b = chess.get(action.to)
    chess.remove(action.from)
    chess.remove(action.to)
    chess.put({ type: a.type, color: a.color }, action.to)
    chess.put({ type: b.type, color: b.color }, action.from)
    for (const f of state.frozen) {
      if (f.square === action.from) f.square = action.to
      else if (f.square === action.to) f.square = action.from
    }
    result = sanitizeCastling(chess)
  } else if (type === 'POKE') {
    const opts = pokeOptions(chess, state, ply, color)
    if (!opts.targetsBySource[action.from] || !opts.targetsBySource[action.from].includes(action.to)) {
      return { ok: false, error: 'Cannot poke that piece there' }
    }
    const p = chess.get(action.from)
    chess.remove(action.from)
    chess.put({ type: p.type, color: p.color }, action.to)
    result = sanitizeCastling(chess)
  } else if (type === 'NUDGE') {
    const opts = nudgeOptions(chess, state, ply, color)
    if (!opts.targetsBySource[action.from] || !opts.targetsBySource[action.from].includes(action.to)) {
      return { ok: false, error: 'Cannot nudge that piece there' }
    }
    const p = chess.get(action.from)
    chess.remove(action.from)
    chess.put({ type: p.type, color: p.color }, action.to)
    result = sanitizeCastling(chess)
  } else if (type === 'TELEPORT') {
    const opts = teleportOptions(chess, state, ply, color)
    if (!opts.from || !opts.squares.includes(action.to)) {
      return { ok: false, error: 'Cannot teleport your king there' }
    }
    chess.remove(opts.from)
    chess.put({ type: 'k', color }, action.to)
    // The king has left its home square, so castling rights lapse.
    result = sanitizeCastling(chess)
  }

  state.gems[color] -= cost
  state.log.push({ ply, color, type, action, cost })
  return { ok: true, chess: result, cost }
}

/* ------------------------------ making moves ------------------------------ */

/** Assemble a FEN from a board map plus the bookkeeping fields. */
function fenAfter(chess, m) {
  const board = boardAfterMove(boardMap(chess), m)
  const parts = chess.fen().split(' ')
  const mover = m.color || chess.turn()

  const rows = []
  for (let r = 7; r >= 0; r--) {
    let row = ''
    let empty = 0
    for (let f = 0; f < 8; f++) {
      const p = board[sqName(f, r)]
      if (!p) {
        empty += 1
        continue
      }
      if (empty) {
        row += empty
        empty = 0
      }
      row += p.color === 'w' ? p.type.toUpperCase() : p.type
    }
    if (empty) row += empty
    rows.push(row)
  }

  let rights = parts[2] === '-' ? '' : parts[2]
  const drop = (ch) => {
    rights = rights.split(ch).join('')
  }
  if (m.piece === 'k') {
    if (mover === 'w') {
      drop('K')
      drop('Q')
    } else {
      drop('k')
      drop('q')
    }
  }
  // A rook leaving, or being captured on, a corner kills that right either way.
  for (const sq of [m.from, m.to]) {
    if (sq === 'a1') drop('Q')
    if (sq === 'h1') drop('K')
    if (sq === 'a8') drop('q')
    if (sq === 'h8') drop('k')
  }

  let ep = '-'
  if (m.piece === 'p' && Math.abs(rankIdx(m.to) - rankIdx(m.from)) === 2) {
    ep = sqName(fileIdx(m.from), (rankIdx(m.from) + rankIdx(m.to)) / 2)
  }

  const halfmove = m.piece === 'p' || m.captured ? 0 : parseInt(parts[4] || '0', 10) + 1
  const fullmove = parseInt(parts[5] || '1', 10) + (mover === 'b' ? 1 : 0)

  return `${rows.join('/')} ${mover === 'w' ? 'b' : 'w'} ${rights || '-'} ${ep} ${halfmove} ${fullmove}`
}

/**
 * Notation for moves chess.js declined to make for us.
 * Disambiguation is omitted -- this only runs on the freeze path, where the
 * alternative is no notation at all.
 */
function simpleSan(m) {
  const target = (m.captured ? 'x' : '') + m.to
  const promo = m.promotion ? `=${m.promotion.toUpperCase()}` : ''
  if (m.piece === 'p') return (m.captured ? `${m.from[0]}x${m.to}` : m.to) + promo
  return m.piece.toUpperCase() + target
}

/**
 * Play a move under our rules.
 *
 * chess.js handles the ordinary case. It will refuse moves that our freeze rules
 * permit -- a piece "pinned" by a frozen enemy, or any non-evasion while a frozen
 * piece appears to be giving check -- so those positions are assembled by hand.
 *
 * Returns { ok, move, chess } where `chess` may be a new instance.
 */
export function makeMove(chess, state, ply, spec) {
  const promotion = spec.promotion || 'q'
  const legal = legalMoves(chess, state, ply)
  const m = legal.find(
    (x) => x.from === spec.from && x.to === spec.to && (!x.promotion || x.promotion === promotion),
  )
  if (!m) return { ok: false, error: 'Illegal move' }

  try {
    const played = chess.move({ from: spec.from, to: spec.to, promotion })
    return { ok: true, move: played, chess }
  } catch {
    // chess.js disagrees; build the position ourselves.
  }

  const next = new Chess()
  next.load(fenAfter(chess, m), { skipValidation: true })
  return { ok: true, move: { ...m, san: m.san || simpleSan(m) }, chess: next, manual: true }
}
