/**
 * Shared-game viewer.
 *
 * Reconstructs the whole game in the browser from the notation in the URL --
 * `/analysis/d4,Nf6,Frc1,...` -- using the same turn mechanics the live server runs
 * (shared/game.js), so a replayed position cannot drift from the real one.
 * Nothing is fetched: the link IS the game.
 */
import { Board } from './board.js'
import { replayGame } from 'shared/game.js'
import { decodeGame } from 'shared/notation.js'
import { SPELL_TYPES, PIECE_VALUE } from 'shared/spells.js'

const $ = (id) => document.getElementById(id)
const PIECE_NAME = { p: 'Pawn', n: 'Knight', b: 'Bishop', r: 'Rook', q: 'Queen', k: 'King' }

const els = {
  board: $('board'), status: $('status-line'), moveList: $('move-list'),
  topGems: $('top-gems'), bottomGems: $('bottom-gems'),
  topCaptured: $('top-captured'), bottomCaptured: $('bottom-captured'),
  playerTop: $('player-top'), playerBottom: $('player-bottom'),
  counter: $('rp-counter'), error: $('replay-error'),
  start: $('rp-start'), prev: $('rp-prev'), next: $('rp-next'), end: $('rp-end'), flip: $('rp-flip'),
}

// /analysis/<notation>  (?side=b orients the board for black)
const raw = decodeURIComponent(location.pathname.replace(/^\/analysis\/?/, ''))
const side = new URLSearchParams(location.search).get('side') === 'b' ? 'b' : 'w'
const tokens = decodeGame(raw)

const { frames, errors } = replayGame(tokens, { humanColor: side })
let index = frames.length - 1
let orientation = side

const board = new Board(els.board, { onMove: () => {}, onSquare: () => {} })

if (errors.length) {
  els.error.hidden = false
  els.error.textContent = `Could not read turn ${errors[0].index + 1} ("${errors[0].token}"): ${errors[0].error}. Showing the game up to that point.`
}

/** Frames carry only what the viewer needs, so shim the shape Board expects. */
function toBoardState(frame) {
  return {
    fen: frame.fen,
    turn: frame.turn,
    humanColor: orientation,
    check: frame.check,
    lastMove: frame.lastMove,
    frozen: frame.frozen,
    moves: [], // nothing is playable in a replay
    meta: { types: SPELL_TYPES },
  }
}

function render({ animate = false, cast = null } = {}) {
  const frame = frames[index]
  board.setOrientation(orientation)
  board.render(toBoardState(frame), { animateFrom: animate ? frame.lastMove : null })

  if (cast) board.playSpellRings(cast.squares, SPELL_TYPES[cast.type].color)

  els.topGems.textContent = frame.gems[orientation === 'w' ? 'b' : 'w']
  els.bottomGems.textContent = frame.gems[orientation]
  $('top-name').textContent = orientation === 'w' ? 'Black' : 'White'
  $('bottom-name').textContent = orientation === 'w' ? 'White' : 'Black'
  els.playerTop.classList.toggle('to-move', frame.turn !== orientation && !frame.status.over)
  els.playerBottom.classList.toggle('to-move', frame.turn === orientation && !frame.status.over)

  renderCaptured(els.bottomCaptured, frame.captured[orientation === 'w' ? 'b' : 'w'], orientation === 'w' ? 'b' : 'w')
  renderCaptured(els.topCaptured, frame.captured[orientation], orientation)

  els.status.textContent = frame.status.over
    ? frame.status.text
    : frame.status.text || `${frame.turn === 'w' ? 'White' : 'Black'} to move`
  els.status.className = 'status-line' + (frame.status.over ? ' over' : frame.check ? ' alert' : '')

  els.counter.textContent = `${index} / ${frames.length - 1}`
  els.start.disabled = els.prev.disabled = index === 0
  els.end.disabled = els.next.disabled = index === frames.length - 1

  renderMoveList()
}

function renderCaptured(el, lost, color) {
  el.innerHTML = ''
  for (const t of [...lost].sort((a, b) => PIECE_VALUE[a] - PIECE_VALUE[b])) {
    const img = document.createElement('img')
    img.src = `/img/pieces/${color === 'w' ? 'l' : 'd'}${t}.svg`
    img.title = PIECE_NAME[t]
    el.appendChild(img)
  }
}

function renderMoveList() {
  const frame = frames[index]
  const h = frame.history
  els.moveList.innerHTML = ''
  for (let i = 0; i < h.length; i += 2) {
    const n = i / 2 + 1
    const num = document.createElement('div')
    num.className = 'num' + (n % 2 === 0 ? ' row-even' : '')
    num.textContent = `${n}.`
    els.moveList.appendChild(num)
    for (const j of [i, i + 1]) {
      const cell = document.createElement('div')
      const spell = frame.historySpells[j]
      cell.className =
        'san' + (n % 2 === 0 ? ' row-even' : '') + (j === h.length - 1 ? ' latest' : '') + (spell ? ' spell' : '')
      if (spell) cell.style.color = SPELL_TYPES[spell].color
      cell.textContent = h[j] || ''
      // Click any entry to jump to that turn.
      if (h[j]) {
        cell.style.cursor = 'pointer'
        cell.onclick = () => goTo(j + 1)
      }
      els.moveList.appendChild(cell)
    }
  }
  const active = els.moveList.querySelector('.san.latest')
  active?.scrollIntoView?.({ block: 'nearest' })
}

function goTo(i, { animate = false } = {}) {
  const next = Math.max(0, Math.min(frames.length - 1, i))
  const stepped = animate && next === index + 1
  index = next
  // Replay the cast animation only when stepping forward onto that very turn.
  render({ animate: stepped, cast: stepped ? frames[index].lastSpell : null })
}

els.start.onclick = () => goTo(0)
els.prev.onclick = () => goTo(index - 1)
els.next.onclick = () => goTo(index + 1, { animate: true })
els.end.onclick = () => goTo(frames.length - 1)
els.flip.onclick = () => {
  orientation = orientation === 'w' ? 'b' : 'w'
  render()
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') goTo(index - 1)
  else if (e.key === 'ArrowRight') goTo(index + 1, { animate: true })
  else if (e.key === 'Home') goTo(0)
  else if (e.key === 'End') goTo(frames.length - 1)
})

render()
