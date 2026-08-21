/**
 * Opponent strength.
 *
 * Stockfish's own limiter (`UCI_LimitStrength` + `UCI_Elo`) bottoms out at 1320,
 * so every preset from 1320 up is just Stockfish's calibrated handicap -- no
 * guesswork on our part.
 *
 * The one preset below the floor (Beginner) cannot use it, so it drives
 * `Skill Level` directly and samples from a wide MultiPV list instead of always
 * playing the top move. Its rating is approximate; the 1320+ presets are not.
 */

export const PRESETS = [
  { id: 'beginner', label: 'Beginner', elo: 800, approximate: true },
  { id: 'casual', label: 'Casual', elo: 1320 },
  { id: 'intermediate', label: 'Intermediate', elo: 1700 },
  { id: 'strong', label: 'Strong', elo: 2200 },
  { id: 'max', label: 'Full strength', elo: null },
]

export const DEFAULT_PRESET = 'casual'

const ELO_FLOOR = 1320
const lerp = (a, b, t) => a + (b - a) * Math.max(0, Math.min(1, t))

/** Engine and search settings for a target rating. `null` means no handicap. */
export function profileFor(elo) {
  if (elo === null || elo === undefined) {
    return { elo: null, limitStrength: false, skillLevel: 20, depth: 13, screenDepth: 8, multiPv: 4, temperature: 0 }
  }

  if (elo >= ELO_FLOOR) {
    // Hand the handicap to Stockfish, which calibrates it properly.
    const t = (elo - ELO_FLOOR) / (2800 - ELO_FLOOR)
    return {
      elo,
      limitStrength: true,
      uciElo: Math.round(elo),
      skillLevel: 20,
      depth: Math.round(lerp(9, 14, t)),
      screenDepth: Math.round(lerp(6, 9, t)),
      multiPv: 4,
      temperature: 0,
    }
  }

  // Below the floor: Skill Level plus sampling over a wide candidate list.
  // The width matters -- Stockfish's 4th-best move is usually still strong, so a
  // narrow pool barely weakens it. Real mistakes need a wide pool.
  const t = (elo - 400) / (ELO_FLOOR - 400)
  return {
    elo,
    limitStrength: false,
    skillLevel: Math.round(lerp(0, 4, t)),
    depth: Math.round(lerp(3, 7, t)),
    screenDepth: Math.round(lerp(2, 5, t)),
    multiPv: Math.round(lerp(16, 6, t)),
    // In quiet positions the candidates score within a few centipawns of each
    // other and this is effectively uniform -- which is fine, those moves really
    // are interchangeable. It only bites in sharp positions, where it keeps the
    // sampling away from outright blunders.
    temperature: Math.round(lerp(260, 60, t)),
  }
}

export function presetById(id) {
  return PRESETS.find((p) => p.id === id) || PRESETS.find((p) => p.id === DEFAULT_PRESET)
}

/**
 * Pick a move from scored candidates, softmax-weighted by how much worse each is
 * than the best. A `temperature` of 0 always returns the top line.
 * Scores are side-to-move relative, so higher is always better for the mover.
 */
export function sampleLine(lines, temperature, rand = Math.random) {
  if (!lines.length) return null
  if (!temperature || lines.length === 1) return lines[0]

  const best = lines[0].cp
  // Never sample into a line that hangs mate when the best move does not.
  const pool = lines.filter((l) => !(l.cp < -9000 && best > -9000))
  const use = pool.length ? pool : [lines[0]]

  const weights = use.map((l) => Math.exp((l.cp - best) / temperature))
  const total = weights.reduce((a, b) => a + b, 0)
  let r = rand() * total
  for (let i = 0; i < use.length; i++) {
    r -= weights[i]
    if (r <= 0) return use[i]
  }
  return use[0]
}
