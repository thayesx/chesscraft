/**
 * URL-safe game notation, used for share links.
 *
 * Chess moves keep standard SAN so a link stays readable (`d4,Nf6,Bf4`). Spells
 * get a two-letter prefix plus their squares.
 *
 *   Nu  Nudge     Nub2c1     from + to
 *   Fr  Freeze    Frc1       target
 *   Sw  Swap      Swf1g1     both squares
 *   Te  Teleport  Tee2       destination
 *   Rv  Revive    RvQd8      piece + square
 *
 * Revive is `Rv`, not `Re`: `Re1` and `Rexd4` are real SANs for a rook moving to
 * the e-file, so an `Re` prefix would be ambiguous. The other four are safe --
 * no SAN can begin `Nu`, `Fr`, `Sw`, `Te` or `Rv`, since u/r/w/e/v are not files.
 *
 * A game that ends by forfeit closes with the standard result token, as a PGN
 * does: `1-0` when White wins, `0-1` when Black wins. It is always the last
 * token, and no SAN or spell token can start with a digit.
 */

export const SPELL_TOKENS = {
  NUDGE: 'Nu',
  FREEZE: 'Fr',
  SWAP: 'Sw',
  TELEPORT: 'Te',
  REVIVE: 'Rv',
  SIDESTEP: 'Sd', // 'S' is not a piece letter in English SAN, so no collision
  POKE: 'Pk', // capital P is not used by pawn SAN either
}

export const TOKEN_SPELLS = Object.fromEntries(Object.entries(SPELL_TOKENS).map(([k, v]) => [v, k]))

export const PASS_TOKEN = '--'

/** Result tokens, keyed by the winning colour. */
export const RESULT_TOKENS = { w: '1-0', b: '0-1' }

export function resultToken(winner) {
  return RESULT_TOKENS[winner]
}

/** The winning colour if this token is a result, else null. */
export function parseResultToken(token) {
  if (token === RESULT_TOKENS.w) return 'w'
  if (token === RESULT_TOKENS.b) return 'b'
  return null
}

const SQ = '[a-h][1-8]'
const LONG_MOVE = new RegExp(`^(${SQ})(${SQ})([qrbn])?$`)

export function spellToken(action) {
  const p = SPELL_TOKENS[action.type]
  if (!p) return null
  if (action.type === 'REVIVE') return `${p}${action.piece.toUpperCase()}${action.square}`
  if (['SWAP', 'NUDGE', 'SIDESTEP', 'POKE'].includes(action.type)) return `${p}${action.from}${action.to}`
  if (action.type === 'TELEPORT') return `${p}${action.to}`
  return `${p}${action.square}`
}

/**
 * A chess move's token.
 *
 * SAN when chess.js produced it, because chess.js disambiguates properly
 * (`Nbd7`). Our own fallback notation for freeze-modified positions does NOT
 * disambiguate, so those moves are written long-algebraic (`b8d7`) instead --
 * unambiguous, if less pretty. The parser accepts both.
 */
export function moveToken(move, { manual = false } = {}) {
  if (manual || !move.san) return `${move.from}${move.to}${move.promotion || ''}`
  return move.san.replace(/[+#]/g, '')
}

export function parseSpellToken(token) {
  const type = TOKEN_SPELLS[token.slice(0, 2)]
  if (!type) return null
  const rest = token.slice(2)
  if (type === 'REVIVE') return { type, piece: rest[0]?.toLowerCase(), square: rest.slice(1) }
  if (['SWAP', 'NUDGE', 'SIDESTEP', 'POKE'].includes(type)) return { type, from: rest.slice(0, 2), to: rest.slice(2, 4) }
  if (type === 'TELEPORT') return { type, to: rest }
  return { type, square: rest }
}

export function isSpellToken(token) {
  return Boolean(TOKEN_SPELLS[token.slice(0, 2)])
}

/** Long-algebraic form (`e2e4`, `e7e8q`) if this token is one, else null. */
export function parseLongMove(token) {
  const m = LONG_MOVE.exec(token)
  return m ? { from: m[1], to: m[2], promotion: m[3] || undefined } : null
}

export function encodeGame(tokens) {
  return tokens.join(',')
}

export function decodeGame(text) {
  return String(text || '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
}
