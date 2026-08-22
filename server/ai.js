/**
 * Two-level search: the spell layer on top, Stockfish underneath.
 *
 * Stockfish knows nothing about spells or gems. We never ask it to. Every
 * spell either rearranges pieces (REVIVE, SWAP, NUDGE) or restricts a side's
 * move list (FREEZE) -- and spending one costs the whole turn, so the resulting
 * position always has the OPPONENT to move, exactly like a normal chess move.
 * That puts both options on one comparable scale:
 *
 *     gain = eval(position after spending) - eval(position after best move)
 *
 * Both measured, never assigned, so the value is automatically state-dependent.
 *
 * KNOWN LIMITATION: Stockfish shares chess.js's view of check, so it cannot see
 * that a frozen piece no longer gives check. In those positions (flagged by
 * `checkDisagreement`) the engine offers only check evasions while our rules
 * allow more. We fall back rather than play something illegal -- see `pickFallback`.
 */

import { Chess } from 'chess.js'
import { MATE_SCORE } from './engine.js'
import { profileFor, sampleLine } from '../shared/difficulty.js'
import {
  legalMoves,
  legalMovesUci,
  activeFreezes,
  shopOptions,
  applySpell,
  flipSideToMove,
  canAfford,
  costOf,
  boardMap,
  kingSquare,
  checkDisagreement,
  opposite,
  fileIdx,
  rankIdx,
} from '../shared/spells.js'

export const AI_CONFIG = {
  screenDepth: 8, // cheap pass that ranks candidate spell buys
  finalDepth: 13, // full-strength pass on the branch we commit to
  multiPv: 4,
  maxFreeze: 5,
  maxRevive: 6,
  maxSwap: 8,
  maxNudge: 6,
  maxTeleport: 6,
  maxSidestep: 6,
  maxPoke: 6,
  // A spell must beat the move it replaces by this much to be worth buying.
  // Gems have option value, so we lean toward saving them.
  useThreshold: 45,
  // Restrict which spells may be considered. null = all. Used by the balance
  // harness to pit single-spell strategies against each other.
  allowSpells: null,
  // Re-measure the top spell candidate at full depth before spending. Screening
  // depth alone overvalues spells; see the comment at the verification site.
  verifyBuys: true,
}

const CP = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 }

function loadFen(fen) {
  const c = new Chess()
  c.load(fen, { skipValidation: true })
  return c
}

const cloneState = (s) => JSON.parse(JSON.stringify(s))

function distanceTo(square, target) {
  if (!target) return 8
  return Math.max(Math.abs(fileIdx(square) - fileIdx(target)), Math.abs(rankIdx(square) - rankIdx(target)))
}

function centrality(square) {
  return -(Math.abs(fileIdx(square) - 3.5) + Math.abs(rankIdx(square) - 3.5))
}

/**
 * Enumerate affordable spell buys, pre-pruned.
 *
 * SWAP is the problem child: any two non-king pieces is ~400 pairs, far too many
 * to hand to the engine. These heuristics only decide what gets MEASURED -- the
 * engine still makes the actual call -- but a good candidate pruned here is a
 * good move never found, so they matter.
 */
export function enumerateBuys(chess, state, ply, color, cfg = AI_CONFIG, hints = {}) {
  const allowed = cfg.allowSpells
  const shopAll = shopOptions(chess, state, ply, color)
  // A policy may be limited to a subset of spells; anything excluded simply
  // reads as unusable, so the rest of this function needs no special cases.
  const shop = allowed
    ? Object.fromEntries(
        Object.entries(shopAll).map(([k, v]) => [k, allowed.includes(k) ? v : { ...v, usable: false, affordable: false }]),
      )
    : shopAll
  const board = boardMap(chess)
  const theirKing = kingSquare(board, opposite(color))
  const ourKing = kingSquare(board, color)
  const out = []

  // FREEZE -- the piece worth freezing is the one about to act, which the
  // opponent's own principal variation names for us.
  if (shop.FREEZE.usable) {
    const mobility = enemyMobility(chess, color)
    const scored = shop.FREEZE.targets.map((square) => ({
      type: 'FREEZE',
      square,
      _score:
        (hints.opponentReplyFrom === square ? 10000 : 0) +
        (mobility.get(square) || 0) * 40 +
        CP[board[square].type] * 0.25 -
        distanceTo(square, ourKing) * 6,
    }))
    scored.sort((a, b) => b._score - a._score)
    out.push(...scored.slice(0, cfg.maxFreeze))
  }

  // REVIVE -- few options by construction (starting squares only).
  for (const opt of shop.REVIVE.pieces) {
    if (state.gems[color] < opt.cost) continue
    for (const square of opt.squares) {
      out.push({ type: 'REVIVE', piece: opt.piece, square, _score: CP[opt.piece] })
    }
  }
  out.sort((a, b) => (b._score || 0) - (a._score || 0))

  // SWAP -- favour dragging our strong pieces toward their king, and their
  // pieces away from it.
  if (shop.SWAP.usable) {
    const scored = []
    const seen = new Set()
    for (const a of shop.SWAP.squares) {
      for (const b of shop.SWAP.partners[a] || []) {
        const key = a < b ? `${a}${b}` : `${b}${a}`
        if (seen.has(key)) continue
        seen.add(key)
        const pa = board[a]
        const pb = board[b]
        let score = 0
        for (const [piece, from, to] of [[pa, a, b], [pb, b, a]]) {
          const closer = distanceTo(from, theirKing) - distanceTo(to, theirKing)
          score += piece.color === color ? CP[piece.type] * 0.02 * closer : -CP[piece.type] * 0.02 * closer
        }
        scored.push({ type: 'SWAP', from: a, to: b, _score: score })
      }
    }
    scored.sort((x, y) => y._score - x._score)
    out.push(...scored.slice(0, cfg.maxSwap))
  }

  // NUDGE -- shuffle a piece toward their king or into the centre.
  if (shop.NUDGE.usable) {
    const scored = []
    for (const from of shop.NUDGE.sources) {
      for (const to of shop.NUDGE.targetsBySource[from] || []) {
        const piece = board[from]
        const closer = distanceTo(from, theirKing) - distanceTo(to, theirKing)
        scored.push({ type: 'NUDGE', from, to, _score: CP[piece.type] * 0.03 * closer + centrality(to) * 3 })
      }
    }
    scored.sort((x, y) => y._score - x._score)
    out.push(...scored.slice(0, cfg.maxNudge))
  }

  // SIDESTEP -- the adjacent subset of swap, same heuristic.
  if (shop.SIDESTEP.usable) {
    const scored = []
    const seen = new Set()
    for (const a of shop.SIDESTEP.squares) {
      for (const b of shop.SIDESTEP.partners[a] || []) {
        const key = a < b ? `${a}${b}` : `${b}${a}`
        if (seen.has(key)) continue
        seen.add(key)
        const pa = board[a]
        const pb = board[b]
        let score = 0
        for (const [piece, from, to] of [[pa, a, b], [pb, b, a]]) {
          const closer = distanceTo(from, theirKing) - distanceTo(to, theirKing)
          score += CP[piece.type] * 0.02 * closer + centrality(to)
        }
        scored.push({ type: 'SIDESTEP', from: a, to: b, _score: score })
      }
    }
    scored.sort((x, y) => y._score - x._score)
    out.push(...scored.slice(0, cfg.maxSidestep))
  }

  // POKE -- shove valuable enemies away from the centre and their king's defence.
  if (shop.POKE.usable) {
    const scored = []
    for (const from of shop.POKE.sources) {
      for (const to of shop.POKE.targetsBySource[from] || []) {
        const piece = board[from]
        const away = distanceTo(to, theirKing) - distanceTo(from, theirKing)
        scored.push({ type: 'POKE', from, to, _score: CP[piece.type] * 0.02 * away - centrality(to) * 2 })
      }
    }
    scored.sort((x, y) => y._score - x._score)
    out.push(...scored.slice(0, cfg.maxPoke))
  }

  // TELEPORT -- king safety is the whole point, so favour corners and distance
  // from the enemy king. The engine still makes the real call.
  if (shop.TELEPORT.usable) {
    const scored = shop.TELEPORT.squares.map((to) => ({
      type: 'TELEPORT',
      from: shop.TELEPORT.from,
      to,
      _score: distanceTo(to, theirKing) * 10 - centrality(to) * 4,
    }))
    scored.sort((x, y) => y._score - x._score)
    out.push(...scored.slice(0, cfg.maxTeleport))
  }

  return out.filter((a) => canAfford(state, color, a.type, a))
}

/** Move count per enemy piece, as an activity proxy for freeze ranking. */
function enemyMobility(chess, color) {
  const out = new Map()
  const parts = chess.fen().split(' ')
  parts[1] = opposite(color)
  parts[3] = '-'
  const probe = new Chess()
  try {
    probe.load(parts.join(' '), { skipValidation: true })
  } catch {
    return out
  }
  for (const m of probe.moves({ verbose: true })) out.set(m.from, (out.get(m.from) || 0) + 1)
  return out
}

/** Score a spell buy by applying it to a scratch board and asking the engine. */
export async function scoreBuy(pool, chess, state, action, color, ply, cfg) {
  const probe = loadFen(chess.fen())
  const scratch = cloneState(state)
  const applied = applySpell(probe, scratch, color, action, ply)
  if (!applied.ok) return null

  const afterFen = flipSideToMove(applied.chess.fen())
  const next = loadFen(afterFen)
  const allowed = legalMovesUci(next, scratch, ply + 1)

  const res = await pool.evaluate({
    fen: afterFen,
    depth: cfg.screenDepth,
    perspective: color,
    searchMoves: allowed.length ? allowed : null,
    strength: cfg.profile || null,
  })
  return res.cp
}

/** Last resort when the engine cannot help: prefer the most valuable capture. */
function pickFallback(chess, state, ply) {
  const moves = legalMoves(chess, state, ply)
  if (!moves.length) return null
  const scored = moves.map((m) => ({ m, v: m.captured ? CP[m.captured] : 0 }))
  scored.sort((a, b) => b.v - a.v)
  return `${scored[0].m.from}${scored[0].m.to}${scored[0].m.promotion || ''}`
}

/**
 * Choose the AI's turn: EITHER a chess move OR one spell purchase.
 * @returns {{ spell: object|null, move: string|null, telemetry: object }}
 */
export async function chooseTurn({ pool, fen, state, ply, color, cfg = AI_CONFIG }) {
  const t0 = Date.now()
  let engineCalls = 0
  const chess = loadFen(fen)

  // The difficulty profile overrides search depth, candidate width and the
  // sampling temperature. A weak opponent should misjudge its purchases too, so
  // the screening searches are shallowed by the same profile.
  const profile = cfg.profile || profileFor(cfg.elo === undefined ? null : cfg.elo)
  const depth = profile.depth
  const screenDepth = profile.screenDepth
  const screenCfg = { ...cfg, screenDepth, profile }

  const ourLegal = legalMovesUci(chess, state, ply)
  const frozenOurs = activeFreezes(chess, state, ply).filter((f) => f.color === color).map((f) => f.square)
  const engineBlind = checkDisagreement(chess, state, ply)

  // --- Option A: play a chess move.
  let ranked = []
  let baseline = null
  let shallowBest = null
  if (ourLegal.length) {
    const deep = await pool.search({
      fen,
      depth,
      multiPv: Math.min(profile.multiPv, ourLegal.length),
      searchMoves: ourLegal,
      strength: profile,
    })
    engineCalls++
    ranked = deep.lines.map((l) => ({ ...l, move: l.pv[0] }))
    // Weak opponents pick from the candidate list rather than always taking the
    // best line. This is what makes the mistakes look human instead of merely shallow.
    baseline = sampleLine(ranked, profile.temperature) || ranked[0] || null

    const shallow = await pool.search({ fen, depth: screenDepth, multiPv: 1, searchMoves: ourLegal, strength: profile })
    engineCalls++
    shallowBest = shallow.lines[0] ? shallow.lines[0].cp : null
  }

  // --- Option B: buy a spell instead of moving.
  const opponentReplyFrom = baseline && baseline.pv && baseline.pv[1] ? baseline.pv[1].slice(0, 2) : null
  const buys = enumerateBuys(chess, state, ply, color, cfg, { opponentReplyFrom })

  const measured = await Promise.all(
    buys.map(async (action) => {
      try {
        const cp = await scoreBuy(pool, chess, state, action, color, ply, screenCfg)
        return cp === null ? null : { action, score: cp }
      } catch {
        return null
      }
    }),
  )
  engineCalls += buys.length

  const scored = measured
    .filter(Boolean)
    .map((r) => ({
      action: r.action,
      score: r.score,
      gain: r.score - (shallowBest === null ? -MATE_SCORE : shallowBest),
    }))
    .sort((a, b) => b.gain - a.gain)

  let best = scored[0] || null
  const forced = ourLegal.length === 0 && best
  let worthIt = best && best.gain > cfg.useThreshold
  let verification = null

  /*
   * Verify before committing.
   *
   * Screening happens at screenDepth, and a shallow search systematically
   * overvalues a spell: it cannot see the tempo cost play out over the following
   * moves. Deciding on screen numbers alone made the free-choice policy buy ~11
   * spells a game and lose to every restricted version of itself (25% in
   * self-play -- logically impossible for a sound policy, see tools/BALANCE.md).
   *
   * So the screen pass only RANKS candidates; the top one is re-measured at full
   * depth against the full-depth baseline we already paid for, and only a gain
   * that survives that comparison is spent. One extra search per turn, and only
   * on turns where a buy looked plausible.
   */
  if (worthIt && !forced && cfg.verifyBuys !== false && baseline) {
    try {
      const fullCp = await scoreBuy(pool, chess, state, best.action, color, ply, { ...screenCfg, screenDepth: depth })
      engineCalls++
      const fullGain = fullCp === null ? -Infinity : fullCp - baseline.cp
      verification = { screenGain: Math.round(best.gain), fullGain: Math.round(fullGain) }
      best = { ...best, gain: fullGain }
      worthIt = fullGain > cfg.useThreshold
    } catch {
      // Verification unavailable: fall back to declining the buy rather than
      // trusting the shallow number we already know inflates.
      worthIt = false
    }
  }

  const telemetry = () => ({
    engineCalls,
    ms: Date.now() - t0,
    evalCp: baseline ? baseline.cp : null,
    depth,
    elo: profile.elo,
    temperature: profile.temperature,
    played: baseline ? baseline.move : null,
    bestAvailable: ranked[0] ? ranked[0].move : null,
    pv: baseline ? baseline.pv.slice(0, 6) : [],
    frozenOurs,
    engineBlind,
    gems: state.gems[color],
    considered: scored.slice(0, 6).map((s) => ({
      type: s.action.type,
      square: s.action.square || null,
      from: s.action.from || null,
      to: s.action.to || null,
      piece: s.action.piece || null,
      cost: costOf(s.action.type, s.action),
      gain: Math.round(s.gain),
    })),
    threshold: cfg.useThreshold,
    verification,
    alternatives: ranked.slice(0, 4).map((l) => ({ move: l.move, cp: l.cp })),
  })

  if (forced || worthIt) {
    const chosen = { ...best.action }
    delete chosen._score
    const t = telemetry()
    t.chosen = { type: chosen.type, gain: Math.round(best.gain), cost: costOf(chosen.type, chosen), forced: Boolean(forced) }
    return { spell: chosen, move: null, telemetry: t }
  }

  // The engine may have been unable to offer anything usable (see the limitation
  // note at the top) -- fall back to our own move list rather than pass.
  let move = baseline ? baseline.move : null
  const t = telemetry()
  if (!move && ourLegal.length) {
    move = pickFallback(chess, state, ply)
    t.fallback = true
  }
  t.chosen = null
  return { spell: null, move, telemetry: t }
}
