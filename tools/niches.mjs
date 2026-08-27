/**
 * Phase 1c: the niche battery.
 *
 * Random self-play never wanders into the rare positions each spell was
 * designed for, so those niches are authored by hand and each spell is asked:
 * are you still the best tool in YOUR situation, and only yours?
 *
 * Healthy: every spell owns its niche. Overpowered: one spell poaching niches
 * that belong to others. Every position's premise is verified before measuring
 * -- authored FENs have been wrong twice in this project's history.
 *
 *   node tools/niches.mjs [depth]
 */
import './harness.mjs'
import os from 'node:os'
import { Chess } from 'chess.js'
import { EnginePool } from '../server/engine.js'
import { createInitialState, legalMoves, inCheck, SPELL_TYPES, SPELL_ORDER, costOf } from '../shared/spells.js'
import { rankSpells } from './measure.mjs'

const DEPTH = Number(process.argv[2] || 6)
const GEM_CP = 25 // centipawns a gem is worth, for net-of-cost ranking
const load = (fen) => {
  const c = new Chess()
  c.load(fen, { skipValidation: true })
  return c
}

const BATTERY = [
  {
    name: 'double check — only moving the king answers',
    fen: 'R5k1/6pp/8/3B4/8/8/8/6K1 b - - 0 1',
    intended: 'TELEPORT',
    premise: (c, st) => (inCheck(c, st, 10, 'b') && legalMoves(c, st, 10).length === 0) || 'expected checkmate-by-chess',
  },
  {
    name: 'zugzwang — any move loses ground',
    fen: '8/8/8/3k4/8/3K4/3P4/8 b - - 0 1',
    intended: 'FREEZE', // spending the turn IS the value: freeze acts as a pass
    acceptable: ['TELEPORT'],
    premise: (c, st) => legalMoves(c, st, 10).length > 0 || 'black must have moves to be in zugzwang',
  },
  {
    name: "scholar's mate threat (Qxf7#) — silence the queen",
    fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 0 1',
    intended: 'FREEZE',
    premise: () => true,
  },
  {
    name: 'down a queen, home square free',
    fen: 'r1b1kbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1',
    intended: 'REVIVE',
    graveyard: { w: [], b: ['q'] },
    premise: () => true,
  },
  {
    name: 'locked pawns — nudge sideways makes a passer',
    fen: '8/5k2/p7/P7/8/8/5K2/8 w - - 0 1',
    intended: 'NUDGE', // a5->b6 reaches a square no pawn MOVE can
    // The payoff is a promotion ~10 plies out; shallow search reads it as 0.
    minDepth: 10,
    premise: (c, st) => legalMoves(c, st, 10).every((m) => m.piece === 'k') || 'the pawns must be immobile',
  },
  {
    name: 'knight entombed in the corner — sidestep it out',
    // Nh1 has no moves (f2/g3 own pawns) and no empty neighbour (g1 rook, g2/h2
    // pawns), so Nudge cannot touch it. Sidestepping with Rg1 frees the knight
    // for 2 gems; Swap does the same for 6. The earlier version of this niche
    // was pre-won (a forced mate in the baseline), which read as -99000 for
    // every spell -- the battery cannot credit a spell in a position that is
    // already won without one.
    fen: '2r3k1/5ppp/2n5/8/8/6P1/5PPP/2K3RN w - - 0 1',
    intended: 'SIDESTEP',
    acceptable: ['SWAP'], // identical effect at three times the price
    premise: (c, st) => {
      const stuck = !legalMoves(c, st, 10).some((m) => m.from === 'h1')
      return stuck || 'the knight must be immobile'
    },
  },
  {
    name: 'promotion square blocked by a knight — poke it aside',
    // The e7 pawn cannot promote while Ne8 sits there and nothing can capture
    // it. Black pawns on d7/f7 stop the pawn nudging sideways, and a pawn can
    // never be nudged onto rank 8 -- so shoving the knight is the only tool.
    fen: '4n3/k2pPp2/8/8/8/8/8/7K w - - 0 1',
    intended: 'POKE',
    minDepth: 8,
    premise: (c, st) => legalMoves(c, st, 10).every((m) => m.piece === 'k') || 'the pawn must be stuck',
  },
  {
    name: 'idle rook, deep bishop — swap mates on the back rank',
    fen: 'r5k1/5ppp/8/1N6/8/8/5PPP/2b3K1 b - - 0 1',
    intended: 'SWAP', // Ra8 <-> Bc1 is Rc1#
    premise: (c, st) => !inCheck(c, st, 10, 'w') || 'white must not already be in check',
  },
]

const pool = new EnginePool({ size: Math.max(2, Math.min(8, os.cpus().length - 1)), threads: 1, hashMb: 32 })
await pool.start()

console.log(`\nPhase 1c niche battery — depth ${DEPTH}\n`)
const owned = {}
const poached = {}
let sound = true

for (const entry of BATTERY) {
  const chess = load(entry.fen)
  const state = createInitialState(1)
  state.gems = { w: 99, b: 99 }
  if (entry.graveyard) state.graveyard = entry.graveyard

  const premise = entry.premise(chess, state)
  if (premise !== true) {
    console.log(`   ✗ PREMISE BROKEN — ${entry.name}: ${premise}`)
    sound = false
    continue
  }

  // caps: 99 -- the battery is seven positions, so measure every candidate.
  // The default pruning heuristic once dropped the only candidate that mattered
  // (a5->b6 in the locked-pawns niche scored below aimless king steps).
  const { best } = await rankSpells(pool, entry.fen, state, 10, { depth: Math.max(DEPTH, entry.minDepth || 0), caps: 99 })
  // Net of gems at a rough market rate (Phase 1 measured ~20-28 cp/gem), so a
  // cheap spell with the same effect as a dear one wins the comparison -- which
  // is what a player actually decides.
  const net = ([, r]) => r.gain - costOf(r.action.type, r.action) * GEM_CP
  const ranked = Object.entries(best).sort((a, b) => net(b) - net(a))
  const top = ranked[0]?.[0]
  const topGain = ranked[0] ? net(ranked[0]) : -Infinity
  // A spell only owns a niche by BEATING the best free move by a margin -- a
  // tie at 0cp means "identical to just moving", which with gems spent is
  // strictly worse. (A king-nudge, for instance, always ties the free king
  // move it duplicates.)
  const moot = topGain < 25
  const ok = !moot && top === entry.intended
  const acceptable = !ok && !moot && (entry.acceptable || []).includes(top)

  owned[entry.intended] = owned[entry.intended] || { own: 0, total: 0 }
  if (!moot) {
    owned[entry.intended].total += 1
    if (ok) owned[entry.intended].own += 1
    if (!ok && !acceptable && top) poached[top] = (poached[top] || 0) + 1
  }

  const verdictTxt = moot
    ? 'MOOT — no spell earns its cost; an ordinary move is best'
    : ok ? 'OWNED' : acceptable ? `shared (${top})` : `POACHED by ${top || 'nothing'}`
  console.log(`   ${moot ? '·' : ok ? '✓' : acceptable ? '~' : '✗'} ${entry.name}`)
  console.log(`        intended ${entry.intended} -> ${verdictTxt}`)
  console.log(
    `        ${ranked.map(([t, r]) => `${SPELL_TYPES[t].icon}${t.slice(0, 3)} ${r.gain > 9000 ? 'mate' : Math.round(r.gain) + 'cp'} (net ${r.gain > 9000 ? 'mate' : Math.round(net([t, r]))})`).join('   ')}`,
  )
}

console.log('\nSUMMARY')
for (const s of SPELL_ORDER) {
  const o = owned[s]
  const line = o ? `owns ${o.own}/${o.total} of its niches` : 'no authored niche'
  const p = poached[s] ? `, poaches ${poached[s]}` : ''
  console.log(`   ${SPELL_TYPES[s].icon} ${s.padEnd(10)} ${line}${p}`)
}
if (!sound) console.log('\n   ⚠ one or more premises failed — fix the positions before reading the summary')
console.log()
await pool.quit()
process.exit(sound ? 0 : 1)
