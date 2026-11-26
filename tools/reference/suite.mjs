/**
 * Build and verify the reference suite: positions with a proven answer.
 *
 * Every entry names the seed it came from and lists the turns the reference
 * search accepts, so an entry can be re-derived from nothing but its seed:
 *
 *   node tools/reference/suite.mjs scan attack 1 500           # print entries for seeds 1..500
 *   node tools/reference/suite.mjs scan attack 1 500 --mate2   # also search for two-turn mates (slow)
 *   node tools/reference/suite.mjs scan defend 1 500
 *   node tools/reference/suite.mjs verify [file]               # re-derive every entry and compare
 *
 * Kinds:
 *   mate1-move    a chess move mates at once (plain chess sees it too)
 *   mate1-spell   only a cast mates at once
 *   mate1-frozen  a move mates at once, but only under the freeze rules
 *   mate2         no mate at once; these turns force it next turn
 *   defend        some turns allow mate in one and some do not; `accept` is the safe ones
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { checkDisagreement, flipSideToMove } from '../../shared/spells.js'
import { buildPosition } from './positions.mjs'
import { actions, apply, actionKey, clonePosition, loadFen, matesInOne, matesInTwo, toRecord } from './search.mjs'

export const SUITE_FILE = fileURLToPath(new URL('./suite.json', import.meta.url))

/** Classify the position a seed produces. Returns an entry, or null if it proves nothing. */
export function classify(seed, profile, { mate2 = false } = {}) {
  const p = buildPosition(seed, profile)
  if (!p) return null
  const all = actions(p)
  if (!all.length) return null
  const base = { seed, profile, ...toRecord(p) }
  const frozenCheck = checkDisagreement(p.chess, p.state, p.ply)
  const wins = matesInOne(p)

  if (profile === 'attack') {
    if (wins.length) {
      const plain = new Set(p.chess.moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion || ''}`))
      const spellOnly = wins.every((a) => a.kind === 'spell')
      const needsRules = wins.every((a) => a.kind === 'spell' || !plain.has(actionKey(a)))
      const kind = spellOnly ? 'mate1-spell' : needsRules || frozenCheck ? 'mate1-frozen' : 'mate1-move'
      return { ...base, kind, frozenCheck, accept: wins.map(actionKey) }
    }
    if (!mate2) return null
    const forced = matesInTwo(p)
    if (!forced.length) return null
    return { ...base, kind: 'mate2', frozenCheck, accept: forced.map(actionKey) }
  }

  // defend: the attacker must be threatening mate, and the mover must have a real choice
  if (wins.length) return null
  const passed = clonePosition(p)
  passed.chess = loadFen(flipSideToMove(passed.chess.fen()))
  passed.ply += 1
  const threats = matesInOne(passed)
  if (!threats.length) return null
  const safe = []
  let losing = 0
  for (const a of all) {
    if (matesInOne(apply(p, a), { first: true }).length) losing++
    else safe.push(actionKey(a))
  }
  if (!losing || !safe.length) return null
  return {
    ...base,
    kind: 'defend',
    frozenCheck,
    spellThreat: threats.every((a) => a.kind === 'spell'),
    losing,
    accept: safe,
  }
}

export function readSuite(file = SUITE_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function main(argv) {
  const [command, ...rest] = argv
  if (command === 'scan') {
    const [profile, from, to] = rest
    const mate2 = rest.includes('--mate2')
    for (let seed = Number(from); seed <= Number(to); seed++) {
      const entry = classify(seed, profile, { mate2 })
      if (entry) console.log(JSON.stringify(entry))
    }
    return 0
  }
  if (command === 'verify') {
    const entries = readSuite(rest[0] || SUITE_FILE)
    let bad = 0
    for (const e of entries) {
      const again = classify(e.seed, e.profile, { mate2: e.kind === 'mate2' })
      if (JSON.stringify(again) !== JSON.stringify(e)) {
        bad++
        console.log(`MISMATCH ${e.profile} seed ${e.seed} (${e.kind})`)
      }
    }
    console.log(`${entries.length - bad} of ${entries.length} entries re-derived exactly`)
    return bad ? 1 : 0
  }
  console.log('usage: suite.mjs scan <attack|defend> <fromSeed> <toSeed> [--mate2] | verify [file]')
  return 2
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
