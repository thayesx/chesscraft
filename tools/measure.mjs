/**
 * Per-spell measurement in a single position.
 *
 * Ranks every spell type by its best candidate's measured gain, all at the SAME
 * depth against the same full-strength baseline -- unlike live play, where
 * screening depth and the buy threshold shape what surfaces. This is the
 * instrument behind preference profiles and the niche battery.
 */
import { Chess } from 'chess.js'
import { enumerateBuys, scoreBuy, AI_CONFIG } from '../server/ai.js'
import { legalMovesUci, inCheck } from '../shared/spells.js'
import { MATE_SCORE } from '../server/engine.js'
import { profileFor } from '../shared/difficulty.js'
import { heartbeat } from './selfplay.mjs'

/** Full-strength engine settings at a chosen depth: measurement, not play. */
export function measureProfile(depth) {
  const p = profileFor(null)
  p.depth = depth
  p.screenDepth = depth
  return p
}

/**
 * @returns {{ baseCp, best: { [type]: { action, gain } } }}
 *   `gain` is relative to the best ordinary move at the same depth.
 */
export async function rankSpells(pool, fen, state, ply, { depth = 6, caps = 3 } = {}) {
  const chess = new Chess()
  chess.load(fen, { skipValidation: true })
  const color = chess.turn()
  const profile = measureProfile(depth)
  const cfg = {
    ...AI_CONFIG,
    profile,
    screenDepth: depth,
    allowSpells: null,
    maxFreeze: caps,
    maxRevive: caps,
    maxSwap: caps,
    maxNudge: caps,
    maxTeleport: caps,
  }

  const legal = legalMovesUci(chess, state, ply)
  let baseCp
  if (legal.length) {
    const base = await pool.search({ fen, depth, multiPv: 1, searchMoves: legal, strength: profile })
    baseCp = base.lines[0] ? base.lines[0].cp : 0
  } else {
    // No ordinary move exists: the do-nothing branch is checkmate (or a
    // stalemate draw). Scoring it 0 made a game-saving teleport read as -469cp.
    baseCp = inCheck(chess, state, ply, color) ? -MATE_SCORE : 0
  }

  const buys = enumerateBuys(chess, state, ply, color, cfg, {})
  const best = {}
  for (const action of buys) {
    const cp = await scoreBuy(pool, chess, state, action, color, ply, cfg)
    if (cp === null) continue
    const gain = cp - baseCp
    if (!(action.type in best) || gain > best[action.type].gain) best[action.type] = { action, gain }
  }
  heartbeat(`rankSpells ${fen}`)
  return { baseCp, best, color }
}
