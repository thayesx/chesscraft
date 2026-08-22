/**
 * The expanding ring a spell leaves on the board.
 * Checks the cast reaches the client, renders the right number of rings in the
 * right colour, and does not replay on later turns.
 */
import { bootDom, stubFetch } from './dom.mjs'
import { buildSpellAction } from './actions.mjs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = 'http://localhost:3000'
const CLIENT = 'castfx-test'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

const call = async (p, b) => {
  const res = await fetch(BASE + p, {
    method: b ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT },
    body: b ? JSON.stringify(b) : undefined,
  })
  const d = await res.json()
  if (!res.ok) throw new Error(`${p}: ${d.error}`)
  return d
}
const hexToRgb = (h) => {
  const m = h.replace('#', '')
  return `rgb(${parseInt(m.slice(0, 2), 16)}, ${parseInt(m.slice(2, 4), 16)}, ${parseInt(m.slice(4, 6), 16)})`
}

// Play until a spell is affordable, then cast a chosen type.
async function reachSpell(want) {
  let s = await call('/api/new', { seed: 11, difficulty: 'casual' })
  for (let i = 0; i < 60; i++) {
    // The shop is always computed for the human, so `usable` can be true while it
    // is still the engine's move -- casting then would be refused.
    const entry = s.shop[want]
    if (entry?.usable && s.turn === 'w') return { s, entry }
    if (s.status.over) break
    if (s.turn === 'w') {
      if (!s.moves.length) {
        // Checkmated-by-chess with gems in hand: buy ANY escape and play on,
        // as a real player would -- the capture-greedy walk lands here sometimes.
        const escape = Object.entries(s.shop).find(([, e]) => e.usable)
        if (!escape) break
        const act = buildSpellAction(escape[0], escape[1], s.gems.w)
        if (!act) break
        s = await call('/api/move', { spell: act })
        continue
      }
      const caps = s.moves.filter((m) => m.san && m.san.includes('x'))
      const m = caps[0] || s.moves[0]
      s = await call('/api/move', { from: m.from, to: m.to, promotion: 'q' })
    } else s = await call('/api/ai', {})
  }
  return { s, entry: null }
}

console.log('SERVER REPORTS THE CAST')
let swapState = null
{
  const { entry } = await reachSpell('SIDESTEP')
  ok(Boolean(entry), 'reached an affordable Sidestep')
  const a = entry.squares[0]
  const b = entry.partners[a][0]
  swapState = await call('/api/move', { spell: { type: 'SIDESTEP', from: a, to: b } })

  ok(Boolean(swapState.lastSpell), 'payload carries lastSpell')
  ok(swapState.lastSpell.type === 'SIDESTEP', 'with the spell type')
  ok(swapState.lastSpell.squares.length === 2, `Sidestep reports TWO origin squares (${swapState.lastSpell.squares})`)
  ok(swapState.lastSpell.squares.join() === [a, b].join(), 'which are the two swapped squares')
  ok(typeof swapState.lastSpell.ply === 'number', 'stamped with a ply so it animates once')
}

console.log('\nAN ORDINARY MOVE CLEARS IT')
{
  let s = swapState
  if (s.turn !== 'w') s = await call('/api/ai', {})
  if (s.turn === 'w' && s.moves.length) {
    const m = s.moves[0]
    s = await call('/api/move', { from: m.from, to: m.to, promotion: 'q' })
    ok(s.lastSpell === null, 'lastSpell is null after a normal move, so no ring replays')
  } else ok(true, '(no move available to check)')
}

console.log('\nRINGS RENDER ON THE BOARD')
{
  // Fresh page pointed at a game whose last turn was a Swap.
  const { entry } = await reachSpell('SIDESTEP')
  if (!entry) { console.log('  (could not reach Swap again)'); }
  else {
    const a = entry.squares[0]
    const b = entry.partners[a][0]
    const cast = await call('/api/move', { spell: { type: 'SIDESTEP', from: a, to: b } })

    const { dom } = bootDom(path.join(ROOT, 'public/index.html'), { url: BASE, clientId: CLIENT })
    stubFetch(BASE, CLIENT)
    await import(`../public/js/main.js?castfx=${Date.now()}`)
    await new Promise((r) => setTimeout(r, 400))

    const doc = dom.window.document
    ok(Boolean(doc.querySelector('.fx-layer')), 'the board has an fx overlay')
    const all = [...doc.querySelectorAll('.fx-layer .spell-ring')]
    ok(all.length > 0, `rings were drawn (${all.length})`)

    // Booting the page also lets the engine take its turn, and it may cast a
    // spell of its own -- so identify OUR two rings rather than counting them all.
    const files = 'abcdefgh'
    const centres = cast.lastSpell.squares.map((sq) => ({
      x: files.indexOf(sq[0]) + 0.5,
      y: 8 - parseInt(sq[1], 10) + 0.5,
    }))
    const expected = hexToRgb(cast.meta.types.SIDESTEP.color)
    const mine = all.filter((r) =>
      centres.some((c) => Number(r.getAttribute('cx')) === c.x && Number(r.getAttribute('cy')) === c.y),
    )
    ok(mine.length === 2, `the Sidestep drew exactly TWO rings, one per square (${mine.length})`)
    ok(mine.every((r) => r.style.stroke === expected), `both in the Sidestep colour (${mine[0]?.style.stroke})`)
    ok(new Set(mine.map((r) => r.style.animationDelay)).size === 2, 'the pair is staggered')

    // The target squares themselves flash in the spell colour.
    const tints = [...doc.querySelectorAll('.fx-under .spell-tint')].filter((t) =>
      centres.some((c) => Number(t.getAttribute('x')) === c.x - 0.5 && Number(t.getAttribute('y')) === c.y - 0.5),
    )
    ok(tints.length === 2, `both swapped squares are tinted (${tints.length})`)
    ok(tints.every((t) => t.style.fill === expected), `in the Swap colour (${tints[0]?.style.fill})`)
    ok(
      tints.every((t, i) => t.style.animationDelay === mine[i]?.style.animationDelay),
      'each tint is staggered in step with its ring',
    )

    // The tint must render BELOW the pieces, or it washes out the piece it marks.
    const layers = [...doc.querySelector('.board').children].map((c) => c.getAttribute('class') || c.className)
    const under = layers.findIndex((c) => String(c).includes('fx-under'))
    const pieces = layers.findIndex((c) => String(c).includes('piece-layer'))
    const over = layers.findIndex((c) => String(c).includes('fx-over'))
    ok(under < pieces, 'the tint layer is inserted before the piece layer')
    ok(over > pieces, 'the ring layer sits after it')

    // In a real browser `animationend` removes these; jsdom never fires it, so
    // drive it manually to prove both cleanup paths are wired.
    const beforeRings = doc.querySelectorAll('.spell-ring').length
    mine[0].dispatchEvent(new dom.window.Event('animationend'))
    ok(doc.querySelectorAll('.spell-ring').length === beforeRings - 1, 'a finished ring removes itself')

    const beforeTints = doc.querySelectorAll('.spell-tint').length
    tints[0].dispatchEvent(new dom.window.Event('animationend'))
    ok(doc.querySelectorAll('.spell-tint').length === beforeTints - 1, 'and a finished tint removes itself')
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
