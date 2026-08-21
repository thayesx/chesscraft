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
import { createInitialState, legalMoves, inCheck, SPELL_TYPES, SPELL_ORDER } from '../shared/spells.js'
import { rankSpells } from './measure.mjs'

const DEPTH = Number(process.argv[2] || 6)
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
    name: 'back-rank mate threatened (Re1#)',
    fen: '4r1k1/5ppp/8/8/8/8/5PPP/6K1 w - - 0 1',
    intended: 'TELEPORT',
    // Nudging the king one square to f1 covers e1 and defuses the mate for 2
    // gems -- a budget teleport whenever a single step suffices. Teleport's
    // premium is only for range (see the double-check niche). Freeze buys two
    // turns' delay.
    acceptable: ['NUDGE', 'FREEZE'],
    premise: (c, st) => !inCheck(c, st, 10, 'w') || 'white should not be in check yet',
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
  const ranked = Object.entries(best).sort((a, b) => b[1].gain - a[1].gain)
  const top = ranked[0]?.[0]
  const topGain = ranked[0]?.[1].gain ?? -Infinity
  // When every spell measures clearly negative, the position's answer is an
  // ordinary chess move -- ranking the losers is noise, not a niche verdict.
  const moot = topGain < -25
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
    `        ${ranked.map(([t, r]) => `${SPELL_TYPES[t].icon}${t.slice(0, 3)} ${r.gain > 9000 ? 'mate' : Math.round(r.gain) + 'cp'}`).join('   ')}`,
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
