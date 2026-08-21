/**
 * The statistics the harness is allowed to print.
 *
 * Every rate goes out with a Wilson interval attached, and a difference is only
 * ever described as real when the interval says so. This exists because the
 * first three balance runs each produced confident, wrong numbers -- the
 * discipline has to live in code, not in the reader.
 */

/** Wilson score interval for a proportion, 95% by default. */
export function wilson(successes, n, z = 1.96) {
  if (n === 0) return { p: 0.5, lo: 0, hi: 1, half: 0.5 }
  const p = successes / n
  const z2 = z * z
  const denom = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / denom
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half), half }
}

/**
 * Verdict on "is this score different from 50%?".
 * Draws count half, so `score` is the summed match points.
 */
export function verdict(score, n) {
  // Treat the score sum as successes for interval purposes. Draws shrink real
  // variance below Bernoulli, so this interval is conservative -- it will call
  // "unclear" slightly too often, never "real" too often.
  const w = wilson(score, n)
  if (w.lo > 0.5) return { ...w, call: 'above' }
  if (w.hi < 0.5) return { ...w, call: 'below' }
  return { ...w, call: 'unclear' }
}

export function fmtPct(w) {
  return `${(w.p * 100).toFixed(0)}% ±${(w.half * 100).toFixed(0)}`
}

/**
 * Sequential pairing runner.
 *
 * Plays in batches and stops as soon as the interval excludes 50% -- decisive
 * results are cheap, and only genuinely close pairings spend the full cap.
 *
 * @param {(gameIndex: number) => Promise<number>} playOne  returns 1 / 0.5 / 0 for side A
 * @param {object} opts  { cap, batch, concurrency }
 */
export async function runPairing(playOne, { cap = 150, batch = 14, concurrency = 7 } = {}) {
  let score = 0
  let n = 0
  while (n < cap) {
    const size = Math.min(batch, cap - n)
    const indices = Array.from({ length: size }, (_, i) => n + i)
    const results = []
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(concurrency, size) }, async () => {
        while (next < indices.length) {
          const i = next++
          results[i] = await playOne(indices[i])
        }
      }),
    )
    for (const r of results) score += r
    n += size
    const v = verdict(score, n)
    if (v.call !== 'unclear') return { score, n, ...v, early: n < cap }
  }
  return { score, n, ...verdict(score, n), early: false }
}
