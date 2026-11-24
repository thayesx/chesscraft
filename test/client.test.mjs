/**
 * Runs the real client against the real server inside jsdom.
 *
 * `node --check` catches syntax and eslint catches scope, but neither exercises
 * the render path -- a throw inside renderPanels() aborts the rest of the UI and
 * only shows up in a browser console. This boots the actual page and asserts the
 * interface came out the other side.
 */
import { readFileSync } from 'node:fs'
import { buildSpellAction } from './actions.mjs'
import { bootDom, stubFetch } from './dom.mjs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BASE = 'http://localhost:3000'

let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

const TEST_CLIENT = 'client-test'
const { dom, errors } = bootDom(path.join(ROOT, 'public/index.html'), { url: BASE, clientId: TEST_CLIENT })
// Direct calls from this test must address the SAME game the page is driving.
stubFetch(BASE, TEST_CLIENT)

// Fresh game so assertions are deterministic.
await fetch('/api/new', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ seed: 5, humanColor: 'w', difficulty: 'casual' }),
})

try {
  await import('../public/js/main.js')
} catch (err) {
  console.log(`  ✗ main.js threw on load: ${err.message}`)
  fail++
}

const $ = (id) => document.getElementById(id)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
await wait(400)

console.log('SPELLS COLUMN')
{
  const cards = $('shop').querySelectorAll('.shop-card')
  ok(cards.length === 7, `all seven spells render (${cards.length} cards)`)

  const names = [...cards].map((c) => c.querySelector('.shop-name')?.textContent)
  ok(
    JSON.stringify(names) === JSON.stringify(['Sidestep', 'Poke', 'Nudge', 'Freeze', 'Swap', 'Teleport', 'Revive']),
    `ordered by cost with Revive last: ${names.join(', ')}`,
  )

  const costs = [...cards].map((c) => c.querySelector('.shop-cost')?.textContent)
  ok(JSON.stringify(costs) === JSON.stringify(['2', '2', '3', '4', '6', '7', '—']), `costs are bare numbers (${costs.join(' ')})`)
  ok(!$('shop').querySelector('.shop-cost em'), 'no "pt" suffix on the cards')
  ok(![...cards].some((c) => c.textContent.includes('💎')), 'no gem emoji on the cards')
  const nameColours = [...cards].map((c) => dom.window.getComputedStyle(c.querySelector('.shop-name')).color)
  ok(nameColours.every(Boolean), 'spell names carry a colour')
  ok(!$('shop').querySelector('.shop-blurb'), 'descriptions are NOT in the column')
  ok(!$('shop').querySelector('.shop-balance'), 'gems line is gone from the column')
  ok(!document.querySelector('.shop-explainer'), 'explainer line is gone from the header')
  ok([...cards].every((c) => c.disabled), 'all locked at 0 gems')
  ok([...cards].every((c) => c.style.getPropertyValue('--sp').includes('text-mute')),
     'unaffordable spells render grey, not in their own colour')
  ok([...cards].every((c) => !c.style.opacity), 'and are not faded out')
}

console.log('\nNAMING')
{
  ok($('top-name').textContent === 'Chad', `opponent is named Chad (${$('top-name').textContent})`)
  ok(document.querySelector('[data-who="ai"]').textContent === '😈', 'Chad has the devil avatar')
  ok(document.querySelector('[data-who="me"]').textContent === '🧙', 'you have the wizard avatar')
  ok(document.querySelector('.shop-title').textContent === 'Spells', 'column heading says Spells')
  ok(document.title === 'Chesscraft', `page title is Chesscraft (${document.title})`)
  ok(document.querySelector('.brand').textContent.includes('Chesscraft'), 'brand reads Chesscraft')
  ok(document.querySelector('.brand-mark').textContent === '🔮', 'brand mark is the crystal ball')
  ok(!document.body.textContent.includes('Abilit'), 'no stale "Abilities" wording anywhere on the page')
}

console.log('\nTYPOGRAPHY')
{
  const link = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.href)
  ok(link.some((h) => h.includes('family=Texturina')), 'Texturina is requested from Google Fonts')
  ok(link.some((h) => h.includes('wght@0,12..72,100..900')), 'the full variable weight + optical size range is requested')
  ok(link.some((h) => h.includes('display=swap')), 'font-display=swap so text is never invisible while loading')
  const pre = [...document.querySelectorAll('link[rel="preconnect"]')].map((l) => l.href)
  ok(pre.some((h) => h.includes('fonts.gstatic.com')), 'preconnects to the font host')
}

console.log('\nMOBILE LAYOUT')
{
  const css = readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8')
  const mq = css.slice(css.indexOf('@media (max-width: 1240px)'))
  const layout = mq.slice(mq.indexOf('.layout {'), mq.indexOf('}', mq.indexOf('.layout {')))
  ok(layout.includes('flex-direction: column'), 'stacks into a column on narrow viewports')
  ok(layout.includes('overflow-y: auto'), 'the stacked layout scrolls')
  // Centring on the scroll axis makes overflow above the origin unreachable.
  ok(layout.includes('justify-content: flex-start'), 'does NOT centre on the scroll axis')
}

console.log('\nPLAYER BARS')
{
  ok($('bottom-gems').textContent === '0', 'your gem count renders')
  ok($('top-gems').textContent === '0', "Chad's gem count renders")
  ok(document.querySelectorAll('.gem-icon').length === 2, 'both bars show the 💎 icon')
  ok([...document.querySelectorAll('.gem-icon')].every((e) => e.textContent === '💎'), 'icon is the gem emoji')
  ok(!document.body.textContent.match(/\bpts?\b/i), 'no "pt"/"pts" wording left on the page')
  ok($('top-rating').textContent === '(1320)', `rating reflects the level (${$('top-rating').textContent})`)
}

console.log('\nENGINE STATE SITS BESIDE CHAD')
{
  const tag = $('top-thinking')
  ok(Boolean(tag), 'there is an engine tag in the opponent bar')
  ok(tag.closest('#player-top') !== null, "it lives inside Chad's player bar, not the sidebar")
  ok(tag.previousElementSibling?.id === 'top-rating', 'positioned right after his name and rating')
  ok(tag.hidden, 'hidden while the engine is idle')
  ok(!$('status-line').textContent.includes('Engine thinking'), 'the sidebar no longer carries the thinking text')
}

console.log('\nBOARD')
{
  ok(document.querySelectorAll('#board .sq').length === 64, '64 squares rendered')
  ok(document.querySelectorAll('#board .piece').length === 32, '32 pieces rendered')
}

console.log('\nINFO MODAL')
{
  ok($('info-modal').hidden, 'modal starts closed')
  $('info-open').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await wait(50)
  ok(!$('info-modal').hidden, 'ⓘ opens it')
  const rules = $('info-body').querySelectorAll('.rule-card')
  ok(rules.length === 7, `all seven spells described inside (${rules.length})`)
  const body = $('info-body').textContent.replace(/\s+/g, ' ')
  ok(body.includes('pawn 1, knight/bishop 3, rook 5, queen 9'), 'states the piece values')
  ok(body.includes('Using a spell costs a turn'), 'states the turn cost')
  ok(body.includes('may not leave your king in check'), 'states the check restriction')
  ok(body.includes('Kings cannot be frozen'), 'the modal says kings cannot be frozen')
  ok(body.includes('Teleport your king'), 'teleport is described as teleporting your king')
  ok(body.includes('value plus 2'), 'revive is described as costing value plus 2')
  ok(!body.includes('frozen piece keeps blocking'), 'frozen-piece note is gone')
  const rows = [...$('info-body').querySelectorAll('.rule-card')]
  ok(rows.every((r) => r.querySelector('.rcost')), 'every modal row has its own cost cell')
  ok(rows.every((r) => r.lastElementChild.classList.contains('rcost')), 'the cost cell is the LAST child, i.e. on the right')
  ok(rows.every((r) => r.querySelector('.rcost').textContent.startsWith('💎')), 'modal costs carry the gem icon')
  $('info-close').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await wait(50)
  ok($('info-modal').hidden, 'close button dismisses it')
}

console.log('\nNEW GAME')
{
  // Play a move so the position differs from the starting one.
  await fetch('/api/move', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'e2', to: 'e4' }),
  })
  $('new-game').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  await wait(1200)
  const moves = $('move-list').textContent.trim()
  ok(document.querySelectorAll('#board .piece').length === 32, 'board reset to 32 pieces')
  ok($('bottom-gems').textContent === '0', 'gems reset')
  ok(!moves.includes('e4') || moves.length < 12, `move list reset (got "${moves.slice(0, 24)}")`)
}

console.log('\nMOVE LIST COLOURING')
{
  const post = (path, body) =>
    fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json())

  // Play until white can afford something, then buy it.
  let st = await post('/api/new', { seed: 11, humanColor: 'w', difficulty: 'casual' })
  let guard = 0
  while (guard++ < 40 && !Object.values(st.shop).some((e) => e.usable)) {
    if (st.status.over || (st.turn === 'w' && !st.moves.length)) break
    if (st.turn === 'w') {
      const cap = st.moves.find((m) => m.san && m.san.includes('x')) || st.moves[0]
      st = await post('/api/move', { from: cap.from, to: cap.to, promotion: 'q' })
    } else st = await post('/api/ai', {})
  }
  if (st.turn !== 'w') st = await post('/api/ai', {})
  const found = Object.entries(st.shop).find(([, e]) => e.usable)

  if (!found) console.log('  (never reached a usable spell this run)')
  else {
    const [type, entry] = found
    
    const act = buildSpellAction(type, entry, st.gems.w)
    st = await post('/api/move', { spell: act })

    ok(st.historySpells.filter(Boolean).length === 1, 'server tags exactly one spell turn')
    ok(st.historySpells.length === st.history.length, 'history and its tags stay the same length')

    // Boot the page fresh against that state. A cache-busting query is required --
    // re-importing the same specifier would hand back the cached module and never
    // re-render, which is exactly how a broken assertion looks like a passing one.
    const { dom: dom2 } = bootDom(path.join(ROOT, 'public/index.html'), { url: BASE, clientId: TEST_CLIENT })
    await import(`../public/js/main.js?reload=${Date.now()}`)
    await wait(500)

    // Booting the page also lets the engine take its turn, and it may buy a spell
    // of its own -- so compare against the CURRENT server state, not the pre-boot one.
    const now = await fetch('/api/state').then((r) => r.json())
    const expectedCount = now.historySpells.filter(Boolean).length

    const cells = [...dom2.window.document.querySelectorAll('#move-list .san')]
    const spellCells = cells.filter((c) => c.classList.contains('spell'))
    ok(spellCells.length === expectedCount, `every spell turn is marked (${spellCells.length} of ${expectedCount})`)

    // Each marked cell must carry ITS OWN spell's colour, not just any colour.
    const toRgbFn = (hex) => {
      const m = hex.replace('#', '')
      return `rgb(${parseInt(m.slice(0, 2), 16)}, ${parseInt(m.slice(2, 4), 16)}, ${parseInt(m.slice(4, 6), 16)})`
    }
    const types = now.historySpells.filter(Boolean)
    const allMatch = spellCells.every((c, i) => c.style.color === toRgbFn(now.meta.types[types[i]].color))
    ok(allMatch, `each entry uses its own spell's colour (${types.join(', ')})`)

    const expected = st.meta.types[type].color
    const actual = spellCells[0]?.style.color || ''
    // jsdom normalises hex to rgb(), so compare on the parsed channels.
    const toRgb = (hex) => {
      const m = hex.replace('#', '')
      return `rgb(${parseInt(m.slice(0, 2), 16)}, ${parseInt(m.slice(2, 4), 16)}, ${parseInt(m.slice(4, 6), 16)})`
    }
    ok(actual === toRgb(expected), `entry is coloured with the ${type} colour (${actual} vs ${toRgb(expected)})`)
    ok(spellCells[0].textContent === st.history.find((h, i) => st.historySpells[i]), `notation matches (${spellCells[0].textContent})`)

    const plainColoured = cells.filter((c) => !c.classList.contains('spell') && c.style.color)
    ok(plainColoured.length === 0, 'ordinary moves are left uncoloured')
  }
}

console.log('\nFORFEIT BUTTON')
{
  // A fresh page on a fresh game, so the button's state is this block's alone.
  await fetch('/api/new', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seed: 9, humanColor: 'w', difficulty: 'casual' }),
  })
  const { dom: dom3 } = bootDom(path.join(ROOT, 'public/index.html'), { url: BASE, clientId: TEST_CLIENT })
  await import(`../public/js/main.js?forfeit=${Date.now()}`)
  await wait(500)
  const doc = dom3.window.document
  const button = doc.getElementById('forfeit-game')
  ok(Boolean(button) && !button.disabled, 'a live game offers Forfeit')

  button.click()
  await wait(500)
  const status = doc.getElementById('status-line')
  ok(status.textContent === 'White forfeits - Black wins', `the status line reports it ("${status.textContent}")`)
  ok(status.classList.contains('over'), 'and is styled as game over')
  ok(button.disabled, 'Forfeit is disabled once the game has ended')
  const cells = [...doc.querySelectorAll('#move-list .san')].map((c) => c.textContent).filter(Boolean)
  ok(cells.at(-1) === '0-1', `the move list closes with the result (${cells.at(-1)})`)
}

console.log('\nUNCAUGHT ERRORS')
ok(errors.length === 0, errors.length ? `page threw: ${errors.join('; ')}` : 'none')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
