import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

import { getPool } from './engine.js'
import { chooseTurn, AI_CONFIG } from './ai.js'
import { PRESETS, DEFAULT_PRESET, presetById, profileFor } from '../shared/difficulty.js'
import {
  createGame,
  statusOf,
  affordableCount,
  spendSpell,
  playMove,
  skipTurn,
  forfeit,
} from '../shared/game.js'
import {
  legalMoves,
  inCheck,
  SPELL_TYPES,
  activeFreezes,
  availableRevives,
  shopOptions,
  SPELL_ORDER,
  PIECE_VALUE,
  REVIVE_COSTS,
  CONFIG,
} from '../shared/spells.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const app = express()
app.use(express.json())

/**
 * One game per client, held in memory.
 *
 * A client is identified by an `X-Client-Id` header (the browser generates one
 * and keeps it in localStorage) or, failing that, a cookie we mint. Without this
 * every visitor would share a single board and immediately overwrite each other.
 *
 * Nothing is persisted: a redeploy or an idle timeout starts everyone fresh.
 */
const GAMES = new Map() // clientId -> game
const IDLE_MS = Number(process.env.GAME_IDLE_MS || 45 * 60 * 1000)
const MAX_GAMES = Number(process.env.MAX_GAMES || 500)

function parseCookies(header) {
  const out = {}
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=')
    if (i === -1) continue
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

/** Drop idle games, then trim the oldest if we are still over the cap. */
function evictStale(now) {
  for (const [id, g] of GAMES) {
    if (now - g.lastSeen > IDLE_MS) GAMES.delete(id)
  }
  if (GAMES.size <= MAX_GAMES) return
  const byAge = [...GAMES.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen)
  for (const [id] of byAge.slice(0, GAMES.size - MAX_GAMES)) GAMES.delete(id)
}

/** Resolve the caller's client id, minting and setting a cookie when absent. */
function clientIdFor(req, res) {
  const header = req.get('X-Client-Id')
  if (header && /^[\w-]{1,64}$/.test(header)) return header
  const cookies = parseCookies(req.headers.cookie)
  if (cookies.ccid && /^[\w-]{1,64}$/.test(cookies.ccid)) return cookies.ccid
  const minted = randomUUID()
  res.setHeader('Set-Cookie', `ccid=${minted}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(IDLE_MS / 1000)}`)
  return minted
}

/** The caller's game, creating one on first contact. */
function gameFor(req, res, { create = true } = {}) {
  const now = Date.now()
  evictStale(now)
  const id = clientIdFor(req, res)
  let g = GAMES.get(id)
  if (!g && create) {
    g = newGame({})
    GAMES.set(id, g)
  }
  if (g) g.lastSeen = now
  return g
}

function newGame(opts = {}) {
  return createGame({ seed: Math.floor(Math.random() * 1e9), humanColor: 'w', ...opts })
}

/**
 * Status under OUR rules. Memoised per position: it calls shopOptions, which is
 * the most expensive thing in a request, and serialize would otherwise pay twice.
 */
function serialize(g, viewer = g.humanColor) {
  const { chess, state, ply } = g
  return {
    fen: chess.fen(),
    ply,
    turn: chess.turn(),
    humanColor: viewer,
    aiColor: g.aiColor,
    check: inCheck(chess, state, ply),
    status: statusOf(g),
    lastMove: g.lastMove,
    lastAi: g.lastAi,
    lastSpell: g.lastSpell || null,
    events: g.events.slice(-8),
    moves: legalMoves(chess, state, ply).map((m) => ({
      from: m.from,
      to: m.to,
      promotion: m.promotion || null,
      san: m.san || null,
    })),
    gems: state.gems,
    shop: shopOptions(chess, state, ply, viewer),
    frozen: activeFreezes(chess, state, ply).map((f) => ({
      ...f,
      turnsLeft: Math.ceil((f.untilPly - ply) / 2),
    })),
    history: g.sanHistory,
    historySpells: g.historySpells,
    notation: g.notation,
    captured: { w: availableRevives(state, 'w'), b: availableRevives(state, 'b') },
    meta: {
      types: SPELL_TYPES,
      order: SPELL_ORDER,
      config: CONFIG,
      values: PIECE_VALUE,
      reviveCosts: REVIVE_COSTS,
      presets: PRESETS,
      difficulty: g.difficulty.id,
    },
  }
}

/**
 * Record one entry in the move list. `spellType` tags spell turns so the UI can
 * colour them; pushing both arrays here keeps them the same length by construction.
 */
/** Health check for the platform. Reports whether the engine actually came up. */
app.get('/healthz', async (req, res) => {
  try {
    const pool = await getPool()
    res.json({
      ok: true,
      engine: pool.idName || 'unknown',
      eloRange: pool.eloRange,
      appliedElo: pool.appliedElo,
      pool: pool.size,
    })
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message })
  }
})

app.post('/api/new', async (req, res) => {
  const { seed, humanColor, difficulty: id } = req.body || {}
  const clientId = clientIdFor(req, res)
  const level = id ? presetById(id) : (GAMES.get(clientId)?.difficulty ?? presetById(DEFAULT_PRESET))
  const g = newGame({ seed, humanColor: humanColor === 'b' ? 'b' : 'w', difficulty: level })
  GAMES.set(clientId, g)
  res.json(serialize(g))
})

app.get('/api/state', (req, res) => {
  res.json(serialize(gameFor(req, res)))
})

app.post('/api/move', (req, res) => {
  const g = gameFor(req, res)
  const { from, to, promotion, spell } = req.body || {}
  if (statusOf(g).over) return res.status(400).json({ error: 'Game is over' })
  if (g.chess.turn() !== g.humanColor) return res.status(400).json({ error: 'Not your turn' })

  if (spell) {
    if (from || to) return res.status(400).json({ error: 'Buying a spell uses a turn' })
    const r = spendSpell(g, g.humanColor, spell)
    if (!r.ok) return res.status(400).json({ error: r.error })
    return res.json(serialize(g))
  }

  if (!from || !to) return res.status(400).json({ error: 'No move supplied' })

  const played = playMove(g, { from, to, promotion })
  if (!played.ok) return res.status(400).json({ error: played.error })
  res.json(serialize(g))
})

/**
 * Give up. Allowed at any point in a live game, on either side's turn -- including
 * while the engine is still thinking about its reply.
 */
app.post('/api/forfeit', (req, res) => {
  const g = gameFor(req, res)
  const r = forfeit(g, g.humanColor)
  if (!r.ok) return res.status(400).json({ error: r.error })
  res.json(serialize(g))
})

/** Skip a turn -- only when you have neither a legal move nor anything to buy. */
app.post('/api/pass', (req, res) => {
  const g = gameFor(req, res)
  const st = statusOf(g)
  if (st.over) return res.status(400).json({ error: 'Game is over' })
  if (legalMoves(g.chess, g.state, g.ply).length) return res.status(400).json({ error: 'You have legal moves' })
  if (affordableCount(g, g.chess.turn()) > 0) return res.status(400).json({ error: 'You can still buy a spell' })
  skipTurn(g, g.chess.turn())
  res.json(serialize(g))
})

app.post('/api/ai', async (req, res) => {
  const g = gameFor(req, res)
  if (statusOf(g).over) return res.status(400).json({ error: 'Game is over' })
  if (g.chess.turn() !== g.aiColor) return res.status(400).json({ error: 'Not the AI turn' })

  // Overlapping requests are normal -- a reload mid-turn, a New Game click while
  // the engine is working, a network retry. Rejecting the duplicate left the
  // client with no way back: it gave up and the game sat there forever. Instead
  // the second caller waits for the turn already running and gets its result.
  if (g.pending) {
    try {
      await g.pending
    } catch {
      // The original request reports its own failure; just return current state.
    }
    return res.json(serialize(g))
  }

  let finishTurn
  g.pending = new Promise((resolve) => {
    finishTurn = resolve
  })

  try {
    const pool = await getPool()
    const cfg = { ...AI_CONFIG, profile: profileFor(g.difficulty.elo), ...(req.body?.cfg || {}) }
    // The pool is shared, so its handicap must be set for THIS game's level each
    // turn -- another client may have left it on a different setting.
    await pool.setStrength(profileFor(g.difficulty.elo))
    const decision = await chooseTurn({
      pool,
      fen: g.chess.fen(),
      state: g.state,
      ply: g.ply,
      color: g.aiColor,
      cfg,
    })

    // The human may have forfeited while the engine was thinking; its reply is moot.
    if (statusOf(g).over) return res.json(serialize(g))

    if (decision.spell) {
      const r = spendSpell(g, g.aiColor, decision.spell)
      if (r.ok) {
        g.lastAi = decision.telemetry
        return res.json(serialize(g))
      }
      decision.telemetry.spellError = r.error
    }

    if (!decision.move) {
      g.lastAi = decision.telemetry
      skipTurn(g, g.aiColor)
      return res.json(serialize(g))
    }

    const played = playMove(g, {
      from: decision.move.slice(0, 2),
      to: decision.move.slice(2, 4),
      promotion: decision.move[4] || 'q',
    })
    if (!played.ok) return res.status(500).json({ error: `Engine chose an illegal move: ${decision.move}` })
    g.lastAi = decision.telemetry
    res.json(serialize(g))
  } catch (err) {
    console.error('[ai]', err)
    res.status(500).json({ error: err.message })
  } finally {
    g.pending = null
    finishTurn()
  }
})


app.use('/vendor/chess.js', express.static(path.join(ROOT, 'node_modules/chess.js/dist/esm/chess.js')))
app.use('/shared', express.static(path.join(ROOT, 'shared')))
// Share links: /analysis/<notation> renders the replay viewer, which reconstructs
// the position client-side from the notation alone.
app.get(/^\/analysis(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(ROOT, 'public/replay.html'))
})

app.use(express.static(path.join(ROOT, 'public')))

const PORT = process.env.PORT || 3000

// A silent bind failure is worse than a crash: an older process keeps serving
// stale code and every subsequent test passes against the wrong build.
const server = app.listen(PORT, () => {
  console.log(`\n  Chesscraft running at http://localhost:${PORT}\n`)
  getPool()
    .then((p) => console.log(`  Stockfish pool ready (${p.size} processes)\n`))
    .catch((e) => console.error(`  Stockfish unavailable: ${e.message}\n`))
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use -- another server is still running.`)
    console.error(`  Stop it with:  lsof -ti:${PORT} | xargs kill\n`)
  } else {
    console.error(err)
  }
  process.exit(1)
})
