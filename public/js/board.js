/**
 * Board rendering and interaction.
 *
 * Layout mirrors chess.com: coordinates inside the edge squares, a yellow
 * last-move highlight, a grey dot for quiet legal moves and a ring for captures,
 * drag-and-drop plus click-click piece movement.
 */

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const PIECE_SRC = (color, type) => `/img/pieces/${color === 'w' ? 'l' : 'd'}${type}.svg`

export class Board {
  constructor(el, { onMove, onSquare } = {}) {
    this.el = el
    this.onMove = onMove
    this.onSquare = onSquare
    this.orientation = 'w'
    this.state = null
    this.selected = null
    this.targetMode = null
    this.drag = null
    this.squares = new Map()
    this.pieceLayer = null
    this.#build()
    this.#bindPointer()
  }

  #build() {
    this.el.innerHTML = ''
    this.squares.clear()
    for (let i = 0; i < 64; i++) {
      const div = document.createElement('div')
      div.className = 'sq'
      this.el.appendChild(div)
    }
    this.pieceLayer = document.createElement('div')
    this.pieceLayer.className = 'piece-layer'
    this.el.appendChild(this.pieceLayer)

    // Two SVG overlays, both with an 8x8 viewBox so one unit is one square and
    // positioning is independent of the board's pixel size. Square tints go
    // BELOW the pieces (otherwise they wash out the piece being highlighted);
    // the rings go above everything.
    const svg = (cls) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      el.setAttribute('class', cls)
      el.setAttribute('viewBox', '0 0 8 8')
      el.setAttribute('preserveAspectRatio', 'none')
      return el
    }
    this.fxUnder = svg('fx-layer fx-under')
    this.el.insertBefore(this.fxUnder, this.pieceLayer)
    this.fxLayer = svg('fx-layer fx-over')
    this.el.appendChild(this.fxLayer)
  }

  setOrientation(color) {
    this.orientation = color
    if (this.state) this.render(this.state)
  }

  /** Board-view coordinates (0,0 = top-left as displayed) for a square name. */
  viewXY(square) {
    const f = FILES.indexOf(square[0])
    const r = parseInt(square[1], 10)
    return this.orientation === 'w' ? { x: f, y: 8 - r } : { x: 7 - f, y: r - 1 }
  }

  squareAtView(x, y) {
    if (x < 0 || x > 7 || y < 0 || y > 7) return null
    const f = this.orientation === 'w' ? x : 7 - x
    const r = this.orientation === 'w' ? 8 - y : y + 1
    return `${FILES[f]}${r}`
  }

  squareFromEvent(ev) {
    const rect = this.el.getBoundingClientRect()
    const size = rect.width / 8
    const x = Math.floor((ev.clientX - rect.left) / size)
    const y = Math.floor((ev.clientY - rect.top) / size)
    return this.squareAtView(x, y)
  }

  /** All squares in display order, top-left to bottom-right. */
  #orderedSquares() {
    const out = []
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) out.push(this.squareAtView(x, y))
    return out
  }

  render(state, { animateFrom = null } = {}) {
    this.state = state
    const cells = this.el.querySelectorAll('.sq')
    const order = this.#orderedSquares()

    const legalFrom = new Map()
    for (const m of state.moves || []) {
      if (!legalFrom.has(m.from)) legalFrom.set(m.from, [])
      legalFrom.get(m.from).push(m)
    }
    this.legalFrom = legalFrom

    const frozenSquares = new Map((state.frozen || []).map((f) => [f.square, f]))
    const board = parseFen(state.fen)
    const kingInCheck = state.check ? findKing(board, state.turn) : null
    const selectedMoves = this.selected ? legalFrom.get(this.selected) || [] : []
    const targets = new Set(selectedMoves.map((m) => m.to))
    const modeSquares = new Set(this.targetMode ? this.targetMode.squares : [])

    order.forEach((sq, i) => {
      const cell = cells[i]
      const f = FILES.indexOf(sq[0])
      const r = parseInt(sq[1], 10)
      const dark = (f + r) % 2 === 1

      const classes = ['sq', dark ? 'dark' : 'light']
      if (state.lastMove && (state.lastMove.from === sq || state.lastMove.to === sq)) classes.push('last-move')
      if (this.selected === sq) classes.push('selected')
      if (kingInCheck === sq) classes.push('check')
      if (frozenSquares.has(sq)) classes.push('frozen-sq')
      if (modeSquares.has(sq)) classes.push('target-hl')
      if (this.originSquare === sq) classes.push('origin-hl')
      cell.className = classes.join(' ')
      cell.innerHTML = ''

      // coordinates, chess.com-style: ranks down the left edge, files along the bottom
      const x = i % 8
      const y = Math.floor(i / 8)
      if (x === 0) {
        const c = document.createElement('span')
        c.className = 'coord rank'
        c.textContent = r
        cell.appendChild(c)
      }
      if (y === 7) {
        const c = document.createElement('span')
        c.className = 'coord file'
        c.textContent = sq[0]
        cell.appendChild(c)
      }

      if (targets.has(sq)) {
        const hint = document.createElement('span')
        const occupied = Boolean(board[sq])
        hint.className = `hint ${occupied ? 'capture' : 'quiet'}`
        cell.appendChild(hint)
      }

      const frost = frozenSquares.get(sq)
      if (frost) {
        const b = document.createElement('span')
        b.className = 'frost-badge'
        b.textContent = frost.turnsLeft
        cell.appendChild(b)
      }
    })

    this.#renderPieces(board, frozenSquares, animateFrom)
  }

  #renderPieces(board, frozenSquares, animateFrom) {
    this.pieceLayer.innerHTML = ''
    for (const [sq, piece] of Object.entries(board)) {
      const el = document.createElement('div')
      el.className = 'piece' + (frozenSquares.has(sq) ? ' frozen' : '')
      el.dataset.square = sq
      el.dataset.color = piece.color
      el.style.backgroundImage = `url(${PIECE_SRC(piece.color, piece.type)})`
      const { x, y } = this.viewXY(sq)
      el.style.transform = `translate(${x * 100}%, ${y * 100}%)`
      this.pieceLayer.appendChild(el)
    }

    // Slide the piece that just moved from its origin square.
    if (animateFrom && animateFrom.from && animateFrom.to) {
      const moved = this.pieceLayer.querySelector(`.piece[data-square="${animateFrom.to}"]`)
      if (moved) {
        const a = this.viewXY(animateFrom.from)
        const b = this.viewXY(animateFrom.to)
        moved.style.transform = `translate(${a.x * 100}%, ${a.y * 100}%)`
        void moved.offsetWidth // force reflow so the transition has a start value
        moved.classList.add('animating')
        moved.style.transform = `translate(${b.x * 100}%, ${b.y * 100}%)`
        moved.addEventListener('transitionend', () => moved.classList.remove('animating'), { once: true })
      }
    }
  }

  /**
   * Expanding ring from each given square, in the spell's colour.
   *
   * The circle is scaled rather than having its radius animated, with
   * `vector-effect: non-scaling-stroke` keeping the outline a constant thickness
   * however far it grows -- otherwise the ring would fatten into a blob.
   */
  playSpellRings(squares, color) {
    for (const [i, sq] of (squares || []).entries()) {
      const { x, y } = this.viewXY(sq)
      // Stagger a two-square cast slightly so the pair reads as two events.
      const delay = `${i * 160}ms`

      // The target square itself flashes in the spell's colour underneath.
      const tint = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      tint.setAttribute('class', 'spell-tint')
      tint.setAttribute('x', x)
      tint.setAttribute('y', y)
      tint.setAttribute('width', 1)
      tint.setAttribute('height', 1)
      tint.style.fill = color
      tint.style.animationDelay = delay
      tint.addEventListener('animationend', () => tint.remove(), { once: true })
      this.fxUnder.appendChild(tint)

      const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      ring.setAttribute('class', 'spell-ring')
      ring.setAttribute('cx', x + 0.5)
      ring.setAttribute('cy', y + 0.5)
      ring.setAttribute('r', 0.5)
      ring.style.stroke = color
      ring.style.animationDelay = delay
      ring.addEventListener('animationend', () => ring.remove(), { once: true })
      this.fxLayer.appendChild(ring)
    }
  }

  /** Enter spell targeting: highlight `squares` and resolve on click. */
  setTargetMode(squares, onPick, { origin = null } = {}) {
    this.targetMode = { squares: squares || [], onPick }
    this.originSquare = origin
    this.selected = null
    if (this.state) this.render(this.state)
  }

  clearTargetMode() {
    this.targetMode = null
    this.originSquare = null
    if (this.state) this.render(this.state)
  }

  clearSelection() {
    this.selected = null
    if (this.state) this.render(this.state)
  }

  #bindPointer() {
    this.el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return
      const sq = this.squareFromEvent(ev)
      if (!sq) return

      if (this.targetMode) {
        ev.preventDefault()
        if (this.targetMode.squares.includes(sq)) this.targetMode.onPick(sq)
        else this.onSquare?.(sq, { inTargetMode: true, valid: false })
        return
      }

      // Completing a move onto a highlighted target.
      if (this.selected) {
        const moves = this.legalFrom.get(this.selected) || []
        const match = moves.filter((m) => m.to === sq)
        if (match.length) {
          const from = this.selected
          this.selected = null
          this.onMove?.(from, sq, match)
          return
        }
      }

      const pieceEl = this.pieceLayer.querySelector(`.piece[data-square="${sq}"]`)
      const mine = pieceEl && pieceEl.dataset.color === this.state?.humanColor
      if (!mine) {
        this.selected = null
        this.render(this.state)
        return
      }

      ev.preventDefault()
      this.selected = sq
      this.render(this.state)
      this.#startDrag(ev, sq)
    })
  }

  #startDrag(ev, from) {
    const pieceEl = this.pieceLayer.querySelector(`.piece[data-square="${from}"]`)
    if (!pieceEl) return
    const rect = this.el.getBoundingClientRect()
    const size = rect.width / 8

    this.drag = { from, pieceEl, size, rect, moved: false, hover: null }
    pieceEl.classList.add('dragging')
    pieceEl.setPointerCapture?.(ev.pointerId)

    const place = (clientX, clientY) => {
      const x = clientX - rect.left - size / 2
      const y = clientY - rect.top - size / 2
      pieceEl.style.transform = `translate(${x}px, ${y}px)`
    }
    place(ev.clientX, ev.clientY)

    const onMove = (e) => {
      this.drag.moved = true
      place(e.clientX, e.clientY)
      const sq = this.squareFromEvent(e)
      if (sq !== this.drag.hover) {
        if (this.drag.hover) this.#cellFor(this.drag.hover)?.classList.remove('hover-hl')
        if (sq) this.#cellFor(sq)?.classList.add('hover-hl')
        this.drag.hover = sq
      }
    }

    const onUp = (e) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (this.drag.hover) this.#cellFor(this.drag.hover)?.classList.remove('hover-hl')
      pieceEl.classList.remove('dragging')

      const to = this.squareFromEvent(e)
      const dragged = this.drag.moved
      this.drag = null

      if (dragged && to && to !== from) {
        const moves = (this.legalFrom.get(from) || []).filter((m) => m.to === to)
        if (moves.length) {
          this.selected = null
          this.onMove?.(from, to, moves)
          return
        }
      }
      // Snap back; keep the piece selected so click-click still works.
      this.render(this.state)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  #cellFor(square) {
    const order = this.#orderedSquares()
    const idx = order.indexOf(square)
    return idx === -1 ? null : this.el.querySelectorAll('.sq')[idx]
  }

  /** chess.com-style promotion picker anchored to the promotion square. */
  askPromotion(square, color, overlayEl) {
    return new Promise((resolve) => {
      const { x, y } = this.viewXY(square)
      overlayEl.hidden = false
      overlayEl.innerHTML = ''

      const picker = document.createElement('div')
      picker.className = 'promo-picker'
      picker.style.left = `${x * 12.5}%`
      const downward = y > 3
      if (downward) picker.style.bottom = `${(7 - y) * 12.5}%`
      else picker.style.top = `${y * 12.5}%`

      const order = downward ? ['q', 'r', 'b', 'n'] : ['q', 'r', 'b', 'n']
      for (const t of order) {
        const b = document.createElement('button')
        b.style.backgroundImage = `url(${PIECE_SRC(color, t)})`
        b.onclick = () => {
          overlayEl.hidden = true
          overlayEl.innerHTML = ''
          resolve(t)
        }
        picker.appendChild(b)
      }

      overlayEl.appendChild(picker)
      overlayEl.onclick = (e) => {
        if (e.target === overlayEl) {
          overlayEl.hidden = true
          overlayEl.innerHTML = ''
          resolve(null)
        }
      }
    })
  }
}

/** Minimal FEN board parser -> { square: {type, color} }. */
export function parseFen(fen) {
  const out = {}
  const rows = fen.split(' ')[0].split('/')
  for (let r = 0; r < 8; r++) {
    let file = 0
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) {
        file += parseInt(ch, 10)
        continue
      }
      const square = `${FILES[file]}${8 - r}`
      out[square] = { type: ch.toLowerCase(), color: ch === ch.toUpperCase() ? 'w' : 'b' }
      file++
    }
  }
  return out
}

function findKing(board, color) {
  for (const [sq, p] of Object.entries(board)) {
    if (p.type === 'k' && p.color === color) return sq
  }
  return null
}
