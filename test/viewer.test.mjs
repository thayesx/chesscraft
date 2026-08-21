/** The /game/<notation> viewer, driven in a real DOM. */
import { register } from 'node:module'
import { bootDom } from './dom.mjs'

// Resolve the `shared/` prefix the way the browser's import map does.
register('./shared-loader.mjs', import.meta.url)
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = 'http://localhost:3000'
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

/**
 * Build the fixture by actually PLAYING a game, rather than hand-writing
 * notation. A hand-written link is easy to get wrong -- an invented spell turn
 * can be unaffordable at that point in the game and silently truncate the replay.
 */
const CLIENT = 'viewer-test'
const api = async (p, b) => {
  const r = await fetch(BASE + p, { method: b ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT },
    body: b ? JSON.stringify(b) : undefined })
  const d = await r.json(); if (!r.ok) throw new Error(`${p}: ${d.error}`); return d
}

let live = await api('/api/new', { seed: 11, difficulty: 'casual' })
let casts = 0
for (let i = 0; i < 40 && !live.status.over; i++) {
  if (live.turn === 'w') {
    const usable = Object.entries(live.shop).find(([, e]) => e.usable)
    if (usable && casts < 2) {
      const [type, e] = usable
      let act
      if (type === 'FREEZE') act = { type, square: e.targets[0] }
      else if (type === 'REVIVE') { const pc = e.pieces.find((x) => x.cost <= live.gems.w); act = { type, piece: pc.piece, square: pc.squares[0] } }
      else if (type === 'SWAP') { const a = e.squares[0]; act = { type, from: a, to: e.partners[a][0] } }
      else if (type === 'NUDGE') { const f = e.sources[0]; act = { type, from: f, to: e.targetsBySource[f][0] } }
      else act = { type, to: e.squares[0] }
      live = await api('/api/move', { spell: act }); casts++; continue
    }
    if (!live.moves.length) break
    const caps = live.moves.filter((m) => m.san && m.san.includes('x'))
    const m = caps[0] || live.moves[0]
    live = await api('/api/move', { from: m.from, to: m.to, promotion: 'q' })
  } else live = await api('/api/ai', {})
}
const NOTATION = live.notation.join(',')

const { dom, errors } = bootDom(path.join(ROOT, 'public/replay.html'), { url: `${BASE}/game/${NOTATION}` })

await import(`../public/js/replay.js?v=${Date.now()}`)
await new Promise((r) => setTimeout(r, 300))
const doc = dom.window.document
const $ = (id) => doc.getElementById(id)
const click = (el) => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
const key = (k) => doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }))

console.log('LOADS FROM THE URL ALONE')
{
  ok(errors.length === 0, errors.length ? `page threw: ${errors[0]}` : 'no page errors')
  ok(doc.querySelectorAll('#board .sq').length === 64, 'board rendered')
  ok($('replay-error').hidden, 'no parse error for a valid link')
  const total = NOTATION.split(',').length
  ok($('rp-counter').textContent === `${total} / ${total}`, `opens at the final position (${$('rp-counter').textContent})`)
  const icons = Object.values(await api('/api/state').then((x) => x.meta.types)).map((t) => t.icon)
  ok(icons.some((ic) => $('move-list').textContent.includes(ic)), 'the spell turn shows in the move list with its icon')
}

console.log('\nSTEPPING THROUGH TURNS')
{
  const total = NOTATION.split(',').length
  click($('rp-start'))
  ok($('rp-counter').textContent === `0 / ${total}`, 'jumps to the start')
  ok($('rp-prev').disabled && $('rp-start').disabled, 'back controls disable at the start')
  ok(doc.querySelectorAll('#board .piece').length === 32, 'start position has 32 pieces')

  click($('rp-next'))
  ok($('rp-counter').textContent === `1 / ${total}`, 'steps forward one turn')
  const played = [...doc.querySelectorAll('#move-list .san')].filter((c) => c.textContent.trim())
  ok(played.length === 1 && played[0].textContent === live.history[0],
     `move list shows only what has been played (${played.map((c) => c.textContent).join()})`)

  key('ArrowRight'); key('ArrowRight')
  ok($('rp-counter').textContent === `3 / ${total}`, 'arrow keys step forward')
  key('ArrowLeft')
  ok($('rp-counter').textContent === `2 / ${total}`, 'and backward')

  click($('rp-end'))
  ok($('rp-counter').textContent === `${total} / ${total}`, 'jumps to the end')
  ok($('rp-next').disabled && $('rp-end').disabled, 'forward controls disable at the end')

  // Every frame is a genuinely different position.
  const seen = new Set()
  for (let i = 0; i <= total; i++) {
    click($('rp-start'))
    for (let j = 0; j < i; j++) click($('rp-next'))
    seen.add([...doc.querySelectorAll('#board .piece')].map((p) => p.dataset.square + p.style.backgroundImage).join('|'))
  }
  ok(seen.size > total / 2, `stepping produces distinct positions (${seen.size} unique of ${total + 1})`)
}

console.log('\nJUMPING AND FLIPPING')
{
  const cells = [...doc.querySelectorAll('#move-list .san')].filter((c) => c.textContent.trim())
  click(cells[2])
  ok($('rp-counter').textContent.startsWith('3 '), 'clicking a move-list entry jumps to that turn')

  const before = doc.querySelector('#board .sq .coord.rank')?.textContent
  click($('rp-flip'))
  const after = doc.querySelector('#board .sq .coord.rank')?.textContent
  ok(before !== after, `flip reverses the board (rank ${before} -> ${after})`)
}

console.log('\nA BROKEN LINK DEGRADES GRACEFULLY')
{
  const { dom: bad } = bootDom(path.join(ROOT, 'public/replay.html'), { url: `${BASE}/game/e4,e5,Qxf7` })
  await import(`../public/js/replay.js?v=${Date.now()}b`)
  await new Promise((r) => setTimeout(r, 200))
  const bdoc = bad.window.document
  ok(!bdoc.getElementById('replay-error').hidden, 'the parse error is surfaced')
  ok(/Qxf7/.test(bdoc.getElementById('replay-error').textContent), 'naming the offending turn')
  ok(bdoc.querySelectorAll('#board .piece').length > 0, 'and the board still renders what it could read')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
