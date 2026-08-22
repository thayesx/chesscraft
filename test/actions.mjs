/**
 * Build a legal spell action from a shop entry, dispatching on the entry's
 * SHAPE rather than the spell's name -- so a new spell with a familiar shape
 * (Sidestep is Swap-shaped, Poke is Nudge-shaped) works in every test driver
 * without five hand-updated branch chains.
 */
export function buildSpellAction(type, entry, gems = 99) {
  if (entry.targets) return entry.targets.length ? { type, square: entry.targets[0] } : null
  if (entry.pieces) {
    const p = entry.pieces.find((x) => x.cost <= gems)
    return p ? { type, piece: p.piece, square: p.squares[0] } : null
  }
  if (entry.partners) {
    const a = entry.squares[0]
    return a ? { type, from: a, to: entry.partners[a][0] } : null
  }
  if (entry.targetsBySource) {
    const f = entry.sources[0]
    return f ? { type, from: f, to: entry.targetsBySource[f][0] } : null
  }
  if (entry.squares) return entry.squares.length ? { type, to: entry.squares[0] } : null
  return null
}
