import { Board } from './board.js'

const $ = (id) => document.getElementById(id)
const els = {
  board: $('board'), promo: $('promo-overlay'), toast: $('board-toast'),
  status: $('status-line'), moveList: $('move-list'), eventLog: $('event-log'),
  topCaptured: $('top-captured'), bottomCaptured: $('bottom-captured'),
  topGems: $('top-gems'), bottomGems: $('bottom-gems'),
  playerTop: $('player-top'), playerBottom: $('player-bottom'), topRating: $('top-rating'),
  topThinking: $('top-thinking'),
  newGame: $('new-game'), shareGame: $('share-game'), forfeitGame: $('forfeit-game'), sideSelect: $('side-select'), difficulty: $('difficulty-select'),
  shop: $('shop'), engineTiming: $('engine-timing'), engineConsidered: $('engine-considered'),
  engineAlts: $('engine-alts'), enginePv: $('engine-pv'),
  infoModal: $('info-modal'), infoBody: $('info-body'), infoOpen: $('info-open'), infoClose: $('info-close'),
}

const PIECE_NAME = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' }

let state = null
let busy = false
let armed = null // { type, step, piece, from }
let aiStalled = false
let aiThinking = false

const board = new Board(els.board, { onMove: handleMove, onSquare: () => {} })

/* ------------------------------- api ------------------------------- */

/**
 * A stable per-browser id, so the server can keep this visitor's game separate
 * from everyone else's. Without it a shared deployment hands every player the
 * same board.
 */
const CLIENT_ID_KEY = 'chesscraft.clientId'

function clientId() {
  let id = null
  try {
    id = localStorage.getItem(CLIENT_ID_KEY)
    if (!id) {
      id = (crypto.randomUUID?.() || `c${Date.now()}${Math.floor(Math.random() * 1e6)}`).replace(/[^\w-]/g, '')
      localStorage.setItem(CLIENT_ID_KEY, id)
    }
  } catch {
    // Private mode with storage disabled: fall back to the server's cookie.
  }
  return id
}

async function api(path, body) {
  const headers = { 'Content-Type': 'application/json' }
  const id = clientId()
  if (id) headers['X-Client-Id'] = id
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Request failed')
  return data
}

// Each cast animates once; the server stamps it with the ply it happened on.
let lastAnimatedCast = -1

function setState(next, animate) {
  state = next
  board.setOrientation(state.humanColor)
  board.render(state, { animateFrom: animate ? state.lastMove : null })

  const cast = state.lastSpell
  if (cast && cast.ply !== lastAnimatedCast) {
    lastAnimatedCast = cast.ply
    board.playSpellRings(cast.squares, state.meta.types[cast.type].color)
  }

  renderPanels()
}

/* --------------------------- interaction --------------------------- */

async function handleMove(from, to, matches) {
  if (busy || state.status.over || state.turn !== state.humanColor) return
  let promotion = null
  if (matches.some((m) => m.promotion)) {
    promotion = await board.askPromotion(to, state.humanColor, els.promo)
    if (!promotion) return board.clearSelection()
  }
  busy = true
  try {
    setState(await api('/api/move', { from, to, promotion }), true)
    await runAi()
  } catch (err) {
    toast(err.message)
    board.clearSelection()
  } finally {
    busy = false
    renderPanels()
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Drive the engine's turns.
 *
 * A failure here used to be terminal: it toasted and returned, leaving the
 * status line permanently claiming "Engine thinking" with nothing left to
 * re-trigger the turn. Now it retries, and whatever happens the UI is re-rendered
 * so it never misrepresents the state.
 */
async function runAi() {
  for (let guard = 0; guard < 8; guard++) {
    if (!state || state.status.over) return
    if (state.turn !== state.aiColor) break

    showThinking()
    let ok = false
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      // A forfeit can land while this turn is being requested or retried.
      if (state.status.over) {
        aiThinking = false
        renderPanels()
        return
      }
      try {
        setState(await api('/api/ai', {}), true)
        ok = true
        aiThinking = false
      } catch (err) {
        if (attempt === 2) {
          aiThinking = false
          aiStalled = true
          renderPanels() // clear the "thinking" indicator -- do not leave it lying
          toast(`Engine: ${err.message}`)
          return
        }
        await sleep(400 * (attempt + 1))
      }
    }
  }

  aiThinking = false
  aiStalled = false
  renderEngineTag()
  if (state && !state.status.over && state.turn === state.humanColor && !state.moves.length && !state.status.mustBuy) {
    toast('No legal moves and nothing affordable - turn skipped')
    setState(await api('/api/pass', {}), false)
    await runAi()
  }
}

/** Last-resort recovery: if the engine still owes us a move, ask again. */
async function resumeIfStalled() {
  if (!state || state.status.over) return
  if (state.turn !== state.aiColor) return
  if (busy) return
  aiStalled = false
  await runAi()
}

/* --------------------------- spell flow --------------------------- */

function disarm() {
  armed = null
  board.clearTargetMode()
  renderPanels()
}

function arm(type) {
  if (busy || state.turn !== state.humanColor || state.status.over) return
  if (armed && armed.type === type) return disarm()
  armed = { type, step: 0 }
  syncTargeting()
  renderPanels()
}

function advance(patch) {
  armed = { ...armed, ...patch }
  syncTargeting()
  renderPanels()
}

/** Point the board at whatever the armed spell's current step needs. */
function syncTargeting() {
  if (!armed) return board.clearTargetMode()
  const { type, step } = armed
  const entry = state.shop[type]
  if (!entry) return disarm()

  if (type === 'FREEZE') {
    board.setTargetMode(entry.targets, (square) => commit({ type, square }))
  } else if (type === 'REVIVE') {
    if (step === 0) return board.clearTargetMode() // the piece is chosen in the panel
    const opt = entry.pieces.find((x) => x.piece === armed.piece)
    board.setTargetMode(opt ? opt.squares : [], (square) => commit({ type, piece: armed.piece, square }))
  } else if (type === 'SWAP' || type === 'SIDESTEP') {
    if (step === 0) board.setTargetMode(entry.squares, (from) => advance({ step: 1, from }))
    else {
      board.setTargetMode(entry.partners[armed.from] || [], (to) => commit({ type, from: armed.from, to }), {
        origin: armed.from,
      })
    }
  } else if (type === 'TELEPORT') {
    // The king is the only possible source, so this is a single step.
    board.setTargetMode(entry.squares, (to) => commit({ type, to }), { origin: entry.from })
  } else {
    if (step === 0) board.setTargetMode(entry.sources, (from) => advance({ step: 1, from }))
    else {
      board.setTargetMode(entry.targetsBySource[armed.from] || [], (to) => commit({ type, from: armed.from, to }), {
        origin: armed.from,
      })
    }
  }
}

async function commit(action) {
  busy = true
  board.clearTargetMode()
  try {
    const next = await api('/api/move', { spell: action })
    armed = null
    setState(next, false)
      await runAi()
  } catch (err) {
    toast(err.message)
    armed = null
  } finally {
    busy = false
    renderPanels()
  }
}

/* ----------------------------- panels ----------------------------- */

function renderPanels() {
  if (!state) return
  const me = state.humanColor
  const them = state.aiColor

  els.playerTop.classList.toggle('to-move', state.turn === them && !state.status.over)
  els.playerBottom.classList.toggle('to-move', state.turn === me && !state.status.over)
  els.topGems.textContent = state.gems[them]

  // Keep the opponent's label honest about the level actually being played.
  const preset = state.meta.presets.find((x) => x.id === state.meta.difficulty)
  els.topRating.textContent = preset ? (preset.elo === null ? '(full strength)' : `(${preset.approximate ? '~' : ''}${preset.elo})`) : ''
  els.bottomGems.textContent = state.gems[me]

  renderCaptured(els.bottomCaptured, state.captured[them], them)
  renderCaptured(els.topCaptured, state.captured[me], me)

  let text
  if (state.status.over) text = state.status.text
  else if (state.turn === me) text = state.status.text || 'Your move'
  else text = state.status.text || "Chad's move"
  els.status.textContent = text
  els.status.className = 'status-line' + (state.status.over ? ' over' : state.check ? ' alert' : '')

  renderEngineTag()

  els.shareGame.disabled = !state.notation?.length
  els.forfeitGame.disabled = state.status.over
  fillDifficulty()
  renderShop()
  renderMoveList()
  renderEvents()
  renderEngine()
}

/* ------------------------------ shop ------------------------------ */

function renderShop() {
  els.shop.innerHTML = ''
  if (armed) renderArmedPanel()
  else renderShopList()
}

function costLabel(type, entry) {
  if (type !== 'REVIVE') return entry.cost
  const pieces = entry.pieces || []
  return pieces.length ? `${Math.min(...pieces.map((p) => p.cost))}+` : '—'
}

function renderShopList() {
  const me = state.humanColor
  const myTurn = state.turn === me && !state.status.over && !busy

  for (const type of state.meta.order) {
    const meta = state.meta.types[type]
    const entry = state.shop[type] || {}
    const usable = myTurn && entry.usable

    const card = document.createElement('button')
    card.className = 'shop-card' + (usable ? ' usable' : ' locked')
    // Unaffordable spells go grey rather than translucent, so they stay legible.
    card.style.setProperty('--sp', usable ? meta.color : 'var(--text-mute)')
    card.disabled = !usable
    card.innerHTML =
      `<span class="shop-icon">${meta.icon}</span>` +
      `<span class="shop-name">${meta.name}</span>` +
      `<span class="shop-cost">${costLabel(type, entry)}</span>`
    card.title = meta.blurb // still available on hover
    if (usable) card.onclick = () => arm(type)
    els.shop.appendChild(card)
  }
}

/** Focused mode: the column collapses to the selected spell and a way out. */
function renderArmedPanel() {
  const { type, step } = armed
  const meta = state.meta.types[type]
  const entry = state.shop[type] || {}
  const mine = state.humanColor === 'w' ? 'l' : 'd'

  const panel = document.createElement('div')
  panel.className = 'armed-panel'
  panel.style.setProperty('--sp', meta.color)

  const cost = type === 'REVIVE' && armed.piece ? state.meta.reviveCosts[armed.piece] : costLabel(type, entry)
  panel.innerHTML =
    `<div class="armed-head"><span class="armed-icon">${meta.icon}</span>` +
    `<span class="armed-name">${meta.name}</span>` +
    `<span class="armed-cost">${cost}<em>pt</em></span></div>` +
    `<div class="armed-blurb">${meta.blurb}</div>`

  const body = document.createElement('div')
  body.className = 'armed-body'

  const prompt = document.createElement('div')
  prompt.className = 'armed-prompt'
  prompt.textContent = promptFor(type, step)
  body.appendChild(prompt)

  if (type === 'REVIVE' && step === 0) {
    const grid = document.createElement('div')
    grid.className = 'piece-picker'
    for (const opt of entry.pieces.filter((p) => p.cost <= state.gems[state.humanColor])) {
      const b = document.createElement('button')
      b.className = 'piece-option'
      b.innerHTML =
        `<img src="/img/pieces/${mine}${opt.piece}.svg" alt="">` +
        `<span class="po-name">${PIECE_NAME[opt.piece]}</span>` +
        `<span class="po-cost">💎${opt.cost}</span>`
      b.onclick = () => advance({ step: 1, piece: opt.piece })
      grid.appendChild(b)
    }
    body.appendChild(grid)
  }

  if (type === 'REVIVE' && step === 1) {
    const chosen = document.createElement('div')
    chosen.className = 'armed-chosen'
    chosen.innerHTML = `<img src="/img/pieces/${mine}${armed.piece}.svg" alt=""><span>${PIECE_NAME[armed.piece]}</span>`
    body.appendChild(chosen)
  }

  if (armed.from) {
    const chosen = document.createElement('div')
    chosen.className = 'armed-chosen'
    chosen.innerHTML = `<span class="sqchip">${armed.from}</span><span>selected</span>`
    body.appendChild(chosen)
  }

  panel.appendChild(body)

  const actions = document.createElement('div')
  actions.className = 'armed-actions'
  if (step > 0) {
    const back = document.createElement('button')
    back.className = 'armed-btn ghost'
    back.textContent = 'Back'
    back.onclick = () => {
      armed = { type: armed.type, step: 0 }
      syncTargeting()
      renderPanels()
    }
    actions.appendChild(back)
  }
  const cancel = document.createElement('button')
  cancel.className = 'armed-btn cancel'
  cancel.textContent = 'Cancel'
  cancel.onclick = disarm
  actions.appendChild(cancel)
  panel.appendChild(actions)

  const note = document.createElement('div')
  note.className = 'armed-note'
  note.innerHTML = 'Buying a spell uses a turn. <span class="kbd">Esc</span> to cancel.'
  panel.appendChild(note)

  els.shop.appendChild(panel)
}

function promptFor(type, step) {
  if (type === 'FREEZE') return 'Click a highlighted enemy piece to freeze it.'
  if (type === 'REVIVE') {
    return step === 0 ? 'Choose which captured piece to bring back.' : 'Click a highlighted starting square to place it.'
  }
  if (type === 'SWAP') return step === 0 ? 'Click one of your pieces.' : 'Click the piece to swap it with.'
  if (type === 'SIDESTEP') return step === 0 ? 'Click one of your pieces.' : 'Click the adjacent piece to swap it with.'
  if (type === 'TELEPORT') return 'Click any empty square to move your king there.'
  if (type === 'POKE') return step === 0 ? "Click one of your opponent's pieces." : 'Click an adjacent empty square.'
  return step === 0 ? 'Click one of your pieces.' : 'Click an adjacent empty square.'
}

/* ---------------------------- side panels ---------------------------- */

function renderCaptured(el, lost, color) {
  el.innerHTML = ''
  for (const t of [...lost].sort((a, b) => state.meta.values[a] - state.meta.values[b])) {
    const img = document.createElement('img')
    img.src = `/img/pieces/${color === 'w' ? 'l' : 'd'}${t}.svg`
    img.title = `${PIECE_NAME[t]} (revivable for 💎${state.meta.reviveCosts[t]})`
    el.appendChild(img)
  }
}

function renderMoveList() {
  const h = state.history
  els.moveList.innerHTML = ''
  for (let i = 0; i < h.length; i += 2) {
    const n = i / 2 + 1
    const num = document.createElement('div')
    num.className = 'num' + (n % 2 === 0 ? ' row-even' : '')
    num.textContent = `${n}.`
    els.moveList.appendChild(num)
    for (const j of [i, i + 1]) {
      const cell = document.createElement('div')
      const spell = state.historySpells?.[j]
      cell.className =
        'san' + (n % 2 === 0 ? ' row-even' : '') + (j === h.length - 1 ? ' latest' : '') + (spell ? ' spell' : '')
      // Spell turns are written in that spell's own colour.
      if (spell) cell.style.color = state.meta.types[spell].color
      cell.textContent = h[j] || ''
      els.moveList.appendChild(cell)
    }
  }
  els.moveList.scrollTop = els.moveList.scrollHeight
}

function renderEvents() {
  els.eventLog.innerHTML = ''
  for (const e of [...(state.events || [])].reverse()) {
    const who = e.color === state.humanColor ? 'You' : 'Engine'
    const row = document.createElement('div')
    row.className = 'event'
    let text
    let color = '#6f6b67'
    if (e.kind === 'capture') text = `${who} captured a ${PIECE_NAME[e.piece].toLowerCase()} (+💎${e.gems})`
    else if (e.kind === 'buy') {
      text = `${who} bought ${state.meta.types[e.type].name} (-💎${e.cost})`
      color = state.meta.types[e.type].color
    } else text = `${who} had no legal turn`
    row.innerHTML = `<span class="dot" style="background:${color}"></span><span>${text}</span>`
    els.eventLog.appendChild(row)
  }
}

function renderEngine() {
  const t = state.lastAi
  if (!t) return
  const rating = t.elo === null ? 'full strength' : `~${t.elo}`
  els.engineTiming.textContent = `${rating} · ${t.engineCalls} searches · ${t.ms}ms · depth ${t.depth}`

  els.engineConsidered.innerHTML = ''
  if (!t.considered?.length) {
    els.engineConsidered.innerHTML = `<span class="muted">Nothing affordable (engine has 💎${t.gems ?? 0}).</span>`
  } else {
    for (const c of t.considered) {
      const meta = state.meta.types[c.type]
      const picked = t.chosen && t.chosen.type === c.type && t.chosen.gain === c.gain
      const row = document.createElement('div')
      row.className = 'considered' + (picked ? ' picked' : '')
      row.style.setProperty('--sp', meta.color)
      let label = `${meta.icon} ${meta.name}`
      if (c.type === 'REVIVE') label += ` ${PIECE_NAME[c.piece]}→${c.square}`
      else if (c.type === 'SWAP') label += ` ${c.from}⇄${c.to}`
      else if (c.from) label += ` ${c.from}→${c.to}`
      else label += ` ${c.square}`
      const sign = c.gain > 0 ? 'pos' : c.gain < 0 ? 'neg' : ''
      row.innerHTML =
        `<span class="label">${label}</span><span class="pcost">💎${c.cost}</span>` +
        `<span class="gain ${sign}">${c.gain > 0 ? '+' : ''}${c.gain}</span>`
      els.engineConsidered.appendChild(row)
    }
    const note = document.createElement('div')
    note.className = 'muted'
    note.style.marginTop = '6px'
    note.textContent = t.chosen
      ? t.chosen.forced
        ? 'Forced: no legal move was available.'
        : `Bought it: +${t.chosen.gain}cp clears the ${t.threshold}cp threshold.`
      : `Saved its gems: nothing cleared the ${t.threshold}cp threshold.`
    els.engineConsidered.appendChild(note)
  }

  // At reduced strength the engine deliberately plays a sampled move, not the best one.
  const sampled = t.temperature > 0 && t.played && t.bestAvailable && t.played !== t.bestAvailable
  els.engineAlts.innerHTML =
    (t.alternatives || [])
      .map((a) => {
        const tag = a.move === t.played ? ' <em class="chosen-tag">played</em>' : ''
        return `<div class="alt"><span class="mv">${a.move}</span><span class="raw">${fmtCp(a.cp)}</span>${tag}</div>`
      })
      .join('') || '<span class="muted">&mdash;</span>'
  if (sampled) {
    const n = document.createElement('div')
    n.className = 'muted'
    n.style.marginTop = '6px'
    n.textContent = `Handicap: played ${t.played} instead of ${t.bestAvailable}.`
    els.engineAlts.appendChild(n)
  }

  els.enginePv.textContent = (t.pv || []).join(' ') || '—'
  const warn = $('engine-warning')
  if (warn) warn.hidden = !t.engineBlind
}

/** The reference sheet, built once and shown in the info modal. */
function buildInfoBody() {
  if (els.infoBody.dataset.done) return
  let html = `<p class="modal-lede">Capturing a piece pays you gems equal to its
    value (pawn 1, knight/bishop 3, rook 5, queen 9). Using a spell costs a turn.
    A spell may not leave your king in check.</p>`
  for (const key of state.meta.order) {
    const m = state.meta.types[key]
    // Cost sits in its own column on the right of the row.
    const cost = key === 'REVIVE' ? 'piece value' : m.cost
    html += `<div class="rule-card" style="--sp:${m.color}">
      <div class="ricon">${m.icon}</div>
      <div class="rtext"><div class="rname">${m.name}</div>
      <div class="rdesc">${m.blurb}</div></div>
      <div class="rcost">💎${cost}</div></div>`
  }
  els.infoBody.innerHTML = html
  els.infoBody.dataset.done = '1'
}

function openInfo() {
  buildInfoBody()
  els.infoModal.hidden = false
}

function closeInfo() {
  els.infoModal.hidden = true
}

/* ----------------------------- helpers ----------------------------- */

const fmtCp = (cp) => (Math.abs(cp) > 90000 ? (cp > 0 ? 'mate' : '-mate') : (cp > 0 ? '+' : '') + (cp / 100).toFixed(2))

let toastTimer = null
function toast(msg) {
  els.toast.textContent = msg
  els.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2800)
}

/**
 * The engine's own state, shown beside its name rather than in the sidebar --
 * it describes Chad, not the position.
 */
function renderEngineTag() {
  const el = els.topThinking
  if (aiStalled) {
    el.hidden = false
    el.className = 'engine-tag stalled'
    el.textContent = 'stalled — retry'
    el.onclick = resumeIfStalled
  } else if (aiThinking) {
    el.hidden = false
    el.className = 'engine-tag'
    el.innerHTML = 'thinking<span class="thinking"><i></i><i></i><i></i></span>'
    el.onclick = null
  } else {
    el.hidden = true
    el.innerHTML = ''
    el.onclick = null
  }
}

function showThinking() {
  aiThinking = true
  renderEngineTag()
  els.engineTiming.textContent = 'searching…'
}

function fillDifficulty() {
  if (els.difficulty.children.length) return
  for (const p of state.meta.presets) {
    const o = document.createElement('option')
    o.value = p.id
    o.textContent = p.elo === null ? p.label : `${p.label} (${p.approximate ? '~' : ''}${p.elo})`
    els.difficulty.appendChild(o)
  }
  els.difficulty.value = state.meta.difficulty
}

/* ------------------------------ boot ------------------------------ */

async function startGame() {
  disarm()
  setState(await api('/api/new', { humanColor: els.sideSelect.value, difficulty: els.difficulty.value }), false)
  await runAi()
}

/**
 * Copy a link that replays this game. The notation is the whole payload -- the
 * viewer reconstructs every position from it, so nothing is stored server-side.
 */
async function shareGame() {
  if (!state || !state.notation?.length) return toast('Play a move first')
  const url = `${location.origin}/analysis/${state.notation.join(',')}` +
    (state.humanColor === 'b' ? '?side=b' : '')
  try {
    await navigator.clipboard.writeText(url)
    toast('Link copied')
  } catch {
    // Clipboard blocked (insecure origin, denied permission): show it instead.
    window.prompt('Copy this link:', url)
  }
}

/** Give the game up. The server ends it there and records the result. */
async function forfeitGame() {
  if (!state || state.status.over) return
  disarm()
  try {
    setState(await api('/api/forfeit', {}), false)
  } catch (err) {
    toast(err.message)
  }
}

els.shareGame.onclick = shareGame
els.forfeitGame.onclick = forfeitGame
els.newGame.onclick = startGame
els.difficulty.onchange = startGame
els.sideSelect.onchange = startGame

document.querySelectorAll('.tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab))
    for (const name of ['moves', 'engine']) $(`tab-${name}`).hidden = name !== tab.dataset.tab
  }
})

els.infoOpen.onclick = openInfo
els.infoClose.onclick = closeInfo
els.infoModal.onclick = (e) => { if (e.target === els.infoModal) closeInfo() }

// A backgrounded tab, a dropped request, a sleeping laptop: on return, if the
// engine still owes a move, pick it back up.
window.addEventListener('focus', resumeIfStalled)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) resumeIfStalled()
})

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  // Escape closes the modal first, then cancels an armed spell.
  if (!els.infoModal.hidden) closeInfo()
  else disarm()
})

setState(await api('/api/state'), false)
await runAi()
