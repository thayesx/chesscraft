/**
 * Self-play between spell POLICIES.
 *
 * Both sides use the same chess engine at the same strength, so chess skill
 * cancels out and the spell policy is the only variable. That is what makes a
 * win-rate gap attributable to the spells rather than to the search.
 */
import { EnginePool } from '../server/engine.js'
import { chooseTurn, AI_CONFIG } from '../server/ai.js'
import { createGame, statusOf, spendSpell, playMove, skipTurn } from '../shared/game.js'
import { legalMoves, SPELL_ORDER, costOf } from '../shared/spells.js'
import { profileFor } from '../shared/difficulty.js'
import { writeFileSync } from 'node:fs'

/** Last completed unit of work, for an external watchdog. */
export function heartbeat(text) {
  const f = process.env.HEARTBEAT_FILE
  if (!f) return
  try {
    writeFileSync(f, `${Date.now()} ${text}\n`)
  } catch {
    /* best effort */
  }
}

/**
 * Policy archetypes.
 *
 * `mono-*` is the key instrument: if one single-spell strategy beats the others
 * and beats pure chess by a wide margin, that spell is overpowered.
 */
export function policies() {
  const out = {
    never: { label: 'no spells', cfg: { allowSpells: [] } },
    measured: { label: 'buys when it measures well', cfg: {} },
    greedy: { label: 'buys whenever affordable', cfg: { useThreshold: -100000 } },
  }
  for (const s of SPELL_ORDER) {
    out[`only-${s}`] = { label: `only ${s.toLowerCase()}`, cfg: { allowSpells: [s] } }
  }
  // Two-spell kits: dominance usually emerges from synergies, not single spells,
  // so mono-policies alone cannot catch it.
  const KITS = {
    'kit-emergency': ['FREEZE', 'TELEPORT'], // the two check-answering tools
    'kit-value': ['REVIVE', 'NUDGE'], // cheap material + cheap tempo
    'kit-active': ['SWAP', 'REVIVE'], // piece activity + material
  }
  for (const [name, spells] of Object.entries(KITS)) {
    out[name] = { label: spells.map((x) => x.toLowerCase()).join('+'), cfg: { allowSpells: spells } }
  }
  // Hoarders: bank every gem and spend only to dodge death. A 400cp threshold
  // means a spell must beat the best move by four pawns -- mate-adjacent
  // territory -- and the forced path (zero legal moves) stays active. This is
  // the "extra lives" strategy: does stockpiling defensive escapes beat playing?
  out.hoard = { label: 'hoard: emergency freeze/teleport only', cfg: { allowSpells: ['FREEZE', 'TELEPORT'], useThreshold: 400 } }
  out['hoard-any'] = { label: 'hoard: any spell, emergencies only', cfg: { useThreshold: 400 } }
  return out
}

/** Deterministic PRNG so a run is reproducible from its seed. */
export function rng(seed) {
  let s = (seed >>> 0) || 1
  return () => {
    s ^= s << 13; s >>>= 0
    s ^= s >> 17
    s ^= s << 5; s >>>= 0
    return s / 0xffffffff
  }
}

/**
 * A set of random opening lines, as move specs.
 *
 * Without this every game in a pairing is identical: both engines are
 * deterministic at a fixed strength and every game starts from the same
 * position, so N games only ever replay the same two. Openings supply the
 * variance; playing each one twice with colours reversed keeps it fair, since
 * any advantage baked into an opening is handed to both sides once.
 */
export function makeOpenings(count, plies = 8, seed = 20250820) {
  const rand = rng(seed)
  const out = []
  while (out.length < count) {
    const g = createGame({ seed: 1 })
    const moves = []
    let ok = true
    for (let i = 0; i < plies; i++) {
      const legal = legalMoves(g.chess, g.state, g.ply)
      if (!legal.length) { ok = false; break }
      const m = legal[Math.floor(rand() * legal.length)]
      const spec = { from: m.from, to: m.to, promotion: m.promotion }
      if (!playMove(g, spec).ok) { ok = false; break }
      moves.push(spec)
    }
    if (ok && !statusOf(g).over) out.push(moves)
  }
  return out
}

/** Play one game. Returns the result plus what each side actually spent. */
export async function playGame(pool, whitePolicy, blackPolicy, { elo = 1320, depth = null, maxPlies = 160, opening = [], label = '' } = {}) {
  const profile = profileFor(elo)
  if (depth) {
    profile.depth = depth
    profile.screenDepth = Math.max(2, depth - 2)
  }
  const g = createGame({ seed: 1, humanColor: 'w' })
  const spent = { w: [], b: [] }
  const gains = []

  // Both sides inherit the same opening; the policies take over after it.
  for (const spec of opening) {
    if (!playMove(g, spec).ok) break
  }

  for (let i = 0; i < maxPlies; i++) {
    const st = statusOf(g)
    if (st.over) break
    const color = g.chess.turn()
    const policy = color === 'w' ? whitePolicy : blackPolicy

    const cfg = { ...AI_CONFIG, ...policy.cfg, profile }
    let decision
    try {
      decision = await chooseTurn({ pool, fen: g.chess.fen(), state: g.state, ply: g.ply, color, cfg })
    } catch {
      break
    }

    if (decision.spell) {
      const r = spendSpell(g, color, decision.spell)
      if (!r.ok) break
      spent[color].push({ type: decision.spell.type, cost: costOf(decision.spell.type, decision.spell) })
      if (decision.telemetry.chosen) gains.push({ type: decision.spell.type, gain: decision.telemetry.chosen.gain, cost: costOf(decision.spell.type, decision.spell) })
      continue
    }
    if (!decision.move) {
      if (!legalMoves(g.chess, g.state, g.ply).length) skipTurn(g, color)
      else break
      continue
    }
    const played = playMove(g, {
      from: decision.move.slice(0, 2),
      to: decision.move.slice(2, 4),
      promotion: decision.move[4] || 'q',
    })
    if (!played.ok) break
  }

  const st = statusOf(g)
  let winner = null
  let adjudicated = false
  if (st.over && /Checkmate/.test(st.text)) {
    winner = /White wins/.test(st.text) ? 'w' : 'b'
  } else if (!st.over) {
    // Hit the ply cap. Adjudicate on an ENGINE EVALUATION of the final position,
    // not on material.
    //
    // Material alone is biased here: a spell that buys position rather than
    // pieces (freeze, nudge, teleport) looks like a pure loss on a piece count,
    // so every spell strategy would be scored down against one that never
    // spends. Counting unspent gems as material made that worse -- it directly
    // rewarded hoarding. An eval judges the position both sides actually reached.
    try {
      const res = await pool.evaluate({ fen: g.chess.fen(), depth: 8, perspective: 'w' })
      if (Math.abs(res.cp) >= 150) {
        winner = res.cp > 0 ? 'w' : 'b'
        adjudicated = true
      }
    } catch {
      // Engine unavailable: leave it a draw rather than guess.
    }
  }

  heartbeat(`game done ${label} plies=${g.ply} winner=${winner || 'draw'}`)
  return {
    winner, // null = genuine draw
    adjudicated,
    plies: g.ply,
    reason: st.text || 'move limit',
    spent,
    gains,
    gems: { ...g.state.gems },
  }
}
