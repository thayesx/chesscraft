/**
 * Turn mechanics, shared by the live server and the replay viewer.
 *
 * These used to live in server/index.js. Replaying a shared game has to advance
 * state exactly as a live game does -- gems, graveyard, freeze timers, notation --
 * so a second implementation would drift the moment either side changed.
 */

import { Chess } from 'chess.js'
import {
  createInitialState,
  applySpell,
  legalMoves,
  recordCapture,
  award,
  shopOptions,
  inCheck,
  makeMove,
  flipSideToMove,
  activeFreezes,
  availableRevives,
  SPELL_TYPES,
  PIECE_VALUE,
} from './spells.js'
import { presetById, DEFAULT_PRESET } from './difficulty.js'
import {
  spellToken,
  moveToken,
  PASS_TOKEN,
  isSpellToken,
  parseSpellToken,
  parseLongMove,
  resultToken,
  parseResultToken,
} from './notation.js'

export function createGame({ seed = 1, humanColor = 'w', difficulty: level } = {}) {
  return {
    chess: new Chess(),
    state: createInitialState(seed),
    ply: 0,
    humanColor,
    aiColor: humanColor === 'w' ? 'b' : 'w',
    lastMove: null,
    lastAi: null,
    lastSpell: null,
    events: [],
    sanHistory: [],
    historySpells: [],
    notation: [],
    difficulty: level || presetById(DEFAULT_PRESET),
    lastSeen: Date.now(),
    pending: null,
  }
}

const COLOR_NAME = { w: 'White', b: 'Black' }
const GAME_OVER = { ok: false, error: 'Game is over' }

export function statusOf(g) {
  // A forfeit ends the game whatever the position says.
  if (g.forfeit) {
    const winner = g.forfeit === 'w' ? 'b' : 'w'
    return { over: true, text: `${COLOR_NAME[g.forfeit]} forfeits - ${COLOR_NAME[winner]} wins`, forfeit: g.forfeit, winner }
  }
  const key = `${g.ply}|${g.chess.fen()}`
  if (g._statusKey === key) return g._status
  const result = computeStatus(g)
  g._statusKey = key
  g._status = result
  return result
}

function computeStatus(g) {
  const { chess, state, ply } = g
  const moves = legalMoves(chess, state, ply)
  const checked = inCheck(chess, state, ply)
  const winner = chess.turn() === 'w' ? 'Black' : 'White'
  const canBuy = affordableCount(g, chess.turn()) > 0

  if (moves.length === 0) {
    // With no moves left, a purchase is still a legal turn.
    if (canBuy) {
      return { over: false, text: checked ? 'Check - only a spell can save you' : 'No moves - you must buy', mustBuy: true }
    }
    if (checked) return { over: true, text: `Checkmate - ${winner} wins` }
    return { over: true, text: 'Stalemate - draw' }
  }
  if (chess.isInsufficientMaterial()) return { over: true, text: 'Insufficient material - draw' }
  return { over: false, text: checked ? 'Check' : '' }
}

/** How many spells `color` could actually buy and use right now. */
export function affordableCount(g, color) {
  const shop = shopOptions(g.chess, g.state, g.ply, color)
  return Object.values(shop).filter((e) => e.usable).length
}

function pushHistory(g, san, spellType, token) {
  g.sanHistory.push(san)
  g.historySpells.push(spellType)
  g.notation.push(token)
}

/** Close out a turn: record it, award gems for captures, hand over the move. */
export function endTurn(g, move, color) {
  g.lastSpell = null
  if (move) {
    pushHistory(g, move.san, null, moveToken(move, { manual: move._manual }))
    if (move.captured) {
      recordCapture(g.state, color === 'w' ? 'b' : 'w', move.captured)
      award(g.state, color, move.captured)
      g.events.push({ ply: g.ply, kind: 'capture', color, piece: move.captured, gems: PIECE_VALUE[move.captured] })
    }
  }
  g.ply += 1
}

/** Hand the move over without playing one -- spells and forced passes. */
export function passTurn(g) {
  const next = new Chess()
  next.load(flipSideToMove(g.chess.fen()), { skipValidation: true })
  g.chess = next
  g.ply += 1
}

export function spellSan(action) {
  const icon = SPELL_TYPES[action.type].icon
  if (action.type === 'REVIVE') return `${icon}${action.piece.toUpperCase()}${action.square}`
  if (action.type === 'SWAP' || action.type === 'SIDESTEP') return `${icon}${action.from}${action.to}`
  if (action.type === 'NUDGE' || action.type === 'POKE') return `${icon}${action.from}-${action.to}`
  if (action.type === 'TELEPORT') return `${icon}${action.to}`
  return `${icon}${action.square}`
}

/** Squares a cast should radiate from -- Swap touches two, everything else one. */
export function spellOrigins(action) {
  if (action.type === 'SWAP' || action.type === 'SIDESTEP') return [action.from, action.to]
  if (action.type === 'NUDGE' || action.type === 'POKE' || action.type === 'TELEPORT') return [action.to]
  return [action.square]
}

export function spellHighlight(action) {
  if (action.type === 'REVIVE') return { from: action.square, to: action.square }
  if (action.type === 'SWAP' || action.type === 'SIDESTEP') return { from: action.from, to: action.to }
  if (action.type === 'NUDGE' || action.type === 'POKE') return { from: action.from, to: action.to }
  if (action.type === 'TELEPORT') return { from: action.from, to: action.to }
  return null // freeze paints its own target
}

/** Shared path for spending a spell, used by both the human and the AI. */
export function spendSpell(g, color, action) {
  if (g.forfeit) return GAME_OVER
  const result = applySpell(g.chess, g.state, color, action, g.ply)
  if (!result.ok) return result
  g.chess = result.chess
  g.events.push({ ply: g.ply, kind: 'buy', color, type: action.type, cost: result.cost })
  pushHistory(g, spellSan(action), action.type, spellToken(action))
  g.lastMove = spellHighlight(action)
  // Carries the cast to the client so it can animate it exactly once.
  g.lastSpell = { type: action.type, squares: spellOrigins(action), ply: g.ply, color }
  passTurn(g)
  fixNotation(g)
  return result
}

/**
 * chess.js writes "#" whenever IT thinks the position is mate, but a player with
 * gems may still have a legal purchase that answers the check -- and a frozen
 * piece may not be giving check at all. Rewrite the suffix from our own status.
 */
export function fixNotation(g) {
  const i = g.sanHistory.length - 1
  const last = g.sanHistory[i]
  if (!last || last === '--') return
  const bare = last.replace(/[+#]$/, '')
  if (!inCheck(g.chess, g.state, g.ply)) {
    g.sanHistory[i] = bare
    return
  }
  g.sanHistory[i] = bare + (statusOf(g).over ? '#' : '+')
}

/**
 * Play a chess move under our rules and close out the turn.
 * Returns { ok, error }.
 */
export function playMove(g, { from, to, promotion }) {
  if (g.forfeit) return GAME_OVER
  const played = makeMove(g.chess, g.state, g.ply, { from, to, promotion })
  if (!played.ok) return played
  g.chess = played.chess
  g.lastMove = { from, to }
  // Tag it so the notation falls back to long-algebraic, which our own SAN
  // fallback cannot disambiguate.
  endTurn(g, { ...played.move, _manual: played.manual }, g.chess.turn() === 'w' ? 'b' : 'w')
  fixNotation(g)
  return { ok: true, move: played.move }
}

/** Skip a turn entirely -- only when there is neither a move nor a purchase. */
export function skipTurn(g, color) {
  g.events.push({ ply: g.ply, kind: 'skip', color })
  pushHistory(g, PASS_TOKEN, null, PASS_TOKEN)
  passTurn(g)
}

/**
 * Give the game up: `color` loses and the other side wins, wherever the position
 * stands. Recorded as the closing result token, so a replay ends the same way.
 * Returns { ok, error }.
 */
export function forfeit(g, color) {
  if (statusOf(g).over) return GAME_OVER
  g.forfeit = color
  g.lastSpell = null
  const token = resultToken(color === 'w' ? 'b' : 'w')
  pushHistory(g, token, null, token)
  return { ok: true }
}

/**
 * Rebuild a game from share notation, capturing a snapshot after every turn.
 *
 * Replay runs the same `playMove` / `spendSpell` path a live game does, so gems,
 * the graveyard, freeze timers and affordability are all re-derived rather than
 * trusted. A tampered or truncated link fails here instead of producing a
 * position that could never have occurred.
 */
export function replayGame(tokens, { humanColor = 'w' } = {}) {
  const g = createGame({ seed: 1, humanColor })
  const frames = [snapshot(g, null)]
  const errors = []

  for (const [i, token] of tokens.entries()) {
    const color = g.chess.turn()
    let result

    const winner = parseResultToken(token)
    if (statusOf(g).over) {
      // Nothing can follow the end of a game, a second result included.
      result = GAME_OVER
    } else if (winner) {
      result = forfeit(g, winner === 'w' ? 'b' : 'w')
    } else if (token === PASS_TOKEN) {
      skipTurn(g, color)
      result = { ok: true }
    } else if (isSpellToken(token)) {
      const action = parseSpellToken(token)
      result = action ? spendSpell(g, color, action) : { ok: false, error: `Unreadable spell "${token}"` }
    } else {
      const long = parseLongMove(token)
      const spec = long || sanToSpec(g, token)
      result = spec ? playMove(g, spec) : { ok: false, error: `Unreadable move "${token}"` }
    }

    if (!result.ok) {
      errors.push({ index: i, token, error: result.error })
      break
    }
    frames.push(snapshot(g, token))
  }

  return { frames, errors, game: g }
}

/** Resolve a SAN string against the moves OUR rules allow in this position. */
function sanToSpec(g, san) {
  const bare = san.replace(/[+#]/g, '')
  const match = legalMoves(g.chess, g.state, g.ply).find((m) => (m.san || '').replace(/[+#]/g, '') === bare)
  return match ? { from: match.from, to: match.to, promotion: match.promotion } : null
}

function snapshot(g, token) {
  return {
    token,
    fen: g.chess.fen(),
    ply: g.ply,
    turn: g.chess.turn(),
    check: inCheck(g.chess, g.state, g.ply),
    status: statusOf(g),
    lastMove: g.lastMove,
    lastSpell: g.lastSpell,
    gems: { ...g.state.gems },
    frozen: activeFreezes(g.chess, g.state, g.ply).map((f) => ({
      ...f,
      turnsLeft: Math.ceil((f.untilPly - g.ply) / 2),
    })),
    history: [...g.sanHistory],
    historySpells: [...g.historySpells],
    captured: { w: availableRevives(g.state, 'w'), b: availableRevives(g.state, 'b') },
  }
}
