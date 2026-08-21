/**
 * Stockfish UCI wrapper.
 *
 * Exposes the two UCI features the spell layer is built on:
 *   - MultiPV      -> top-N moves WITH scores, so we can re-rank them ourselves
 *   - searchmoves  -> restrict the root move list, which is exactly how we model FREEZE
 *
 * Searches are serialised through a queue; one engine process handles one search
 * at a time, which is all the UCI protocol supports.
 */

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'

const DEFAULT_BIN = process.env.STOCKFISH_PATH || 'stockfish'

export class Engine extends EventEmitter {
  constructor({ bin = DEFAULT_BIN, threads = 2, hashMb = 128 } = {}) {
    super()
    this.bin = bin
    this.threads = threads
    this.hashMb = hashMb
    this.proc = null
    this.ready = null
    this.queue = Promise.resolve()
    this.currentMultiPv = 1
    this.strengthKey = null
    this.eloRange = null // filled in from the engine's own `uci` output
    this.idName = null
    this.buffer = ''
  }

  async start() {
    if (this.ready) return this.ready
    this.ready = new Promise((resolve, reject) => {
      try {
        this.proc = spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
      } catch (err) {
        reject(new Error(`Could not spawn Stockfish at "${this.bin}": ${err.message}`))
        return
      }

      this.proc.on('error', (err) => {
        reject(new Error(`Could not spawn Stockfish at "${this.bin}": ${err.message}`))
      })

      this.proc.stdout.setEncoding('utf8')
      this.proc.stdout.on('data', (chunk) => this.#onData(chunk))
      this.proc.stderr.setEncoding('utf8')
      this.proc.stderr.on('data', (d) => this.emit('stderr', d))
      this.proc.on('exit', (code) => this.emit('exit', code))

      const onLine = (line) => {
        // Option ranges vary by build: Stockfish 15.1 caps UCI_Elo at 1350..2850,
        // 18 widens it to 1320..3190. Read it rather than assuming.
        if (line.startsWith('option name UCI_Elo')) {
          const min = /min (-?\d+)/.exec(line)
          const max = /max (-?\d+)/.exec(line)
          if (min && max) this.eloRange = { min: Number(min[1]), max: Number(max[1]) }
        }
        if (line.startsWith('id name ')) this.idName = line.slice(8).trim()
        if (line === 'uciok') {
          this.off('line', onLine)
          this.#send(`setoption name Threads value ${this.threads}`)
          this.#send(`setoption name Hash value ${this.hashMb}`)
          this.#waitFor('readyok', () => resolve(this)).catch(reject)
          this.#send('isready')
        }
      }
      this.on('line', onLine)
      this.#send('uci')
    })
    return this.ready
  }

  #onData(chunk) {
    this.buffer += chunk
    let idx
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '')
      this.buffer = this.buffer.slice(idx + 1)
      if (line.length) this.emit('line', line)
    }
  }

  #send(cmd) {
    if (!this.proc || this.proc.killed) throw new Error('Engine is not running')
    this.proc.stdin.write(cmd + '\n')
  }

  #waitFor(token, cb) {
    return new Promise((resolve) => {
      const onLine = (line) => {
        if (line === token || line.startsWith(token)) {
          this.off('line', onLine)
          cb?.()
          resolve(line)
        }
      }
      this.on('line', onLine)
    })
  }

  /**
   * Apply a strength handicap.
   *
   * `UCI_LimitStrength` + `UCI_Elo` is Stockfish's own limiter but stops at 1320.
   * Below that we turn it off and drive `Skill Level` instead, which reaches far
   * weaker play. Setting both is pointless -- with LimitStrength on, Stockfish
   * derives its skill from the Elo and ignores Skill Level entirely.
   */
  async setStrength({ limitStrength = false, uciElo = null, skillLevel = 20 } = {}) {
    const key = `${limitStrength}|${uciElo}|${skillLevel}`
    if (key === this.strengthKey) return
    await this.start()
    this.#send(`setoption name Skill Level value ${skillLevel}`)
    this.#send(`setoption name UCI_LimitStrength value ${limitStrength ? 'true' : 'false'}`)
    if (limitStrength && uciElo) {
      // Clamp into whatever this build actually supports, so an out-of-range
      // request degrades predictably instead of being silently ignored.
      const r = this.eloRange
      const value = r ? Math.max(r.min, Math.min(r.max, uciElo)) : uciElo
      this.#send(`setoption name UCI_Elo value ${value}`)
      this.appliedElo = value
    }
    const wait = this.#waitFor('readyok')
    this.#send('isready')
    await wait
    this.strengthKey = key
  }

  async setMultiPv(n) {
    if (n === this.currentMultiPv) return
    this.#send(`setoption name MultiPV value ${n}`)
    const wait = this.#waitFor('readyok')
    this.#send('isready')
    await wait
    this.currentMultiPv = n
  }

  /**
   * Run one search and return its scored principal variations.
   *
   * @param {object}   opts
   * @param {string}   opts.fen
   * @param {number}   [opts.depth]        fixed-depth search
   * @param {number}   [opts.movetimeMs]   time-limited search (overrides depth)
   * @param {number}   [opts.multiPv]      how many ranked moves to return
   * @param {string[]} [opts.searchMoves]  restrict the ROOT move list (this is FREEZE)
   *
   * Scores are returned from the perspective of the side to move in `fen`.
   */
  search({ fen, depth = 12, movetimeMs = null, multiPv = 1, searchMoves = null, strength = null }) {
    const task = async () => {
      await this.start()
      // Inside the queue: with a shared pool serving several games at different
      // levels, setting strength outside would let one client's handicap leak
      // into another client's search.
      if (strength) await this.setStrength(strength)

      // An empty searchMoves array means "this side has no legal moves at all".
      // Stockfish treats `searchmoves` with no arguments as unrestricted, so we
      // must handle it here rather than letting the engine pick a move anyway.
      if (Array.isArray(searchMoves) && searchMoves.length === 0) {
        return { lines: [], bestmove: null, mated: true }
      }

      await this.setMultiPv(multiPv)

      const lines = new Map()
      let bestmove = null

      const done = new Promise((resolve) => {
        const onLine = (line) => {
          if (line.startsWith('info ') && line.includes(' pv ')) {
            const parsed = parseInfoLine(line)
            if (parsed) lines.set(parsed.multipv, parsed)
          } else if (line.startsWith('bestmove')) {
            const parts = line.split(/\s+/)
            bestmove = parts[1] === '(none)' ? null : parts[1]
            this.off('line', onLine)
            resolve()
          }
        }
        this.on('line', onLine)
      })

      this.#send('ucinewgame')
      const readyWait = this.#waitFor('readyok')
      this.#send('isready')
      await readyWait

      this.#send(`position fen ${fen}`)

      let go = movetimeMs ? `go movetime ${movetimeMs}` : `go depth ${depth}`
      if (searchMoves && searchMoves.length) go += ` searchmoves ${searchMoves.join(' ')}`
      this.#send(go)

      await done

      const ordered = [...lines.values()].sort((a, b) => a.multipv - b.multipv)
      return { lines: ordered, bestmove, mated: ordered.length === 0 && bestmove === null }
    }

    // Chain onto the queue so searches never interleave.
    const run = this.queue.then(task, task)
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * Convenience: score a position in centipawns from `perspective`'s point of view.
   * Positive means good for `perspective`.
   */
  async evaluate({ fen, depth = 12, movetimeMs = null, searchMoves = null, perspective = null, strength = null }) {
    const sideToMove = fen.split(' ')[1]
    const res = await this.search({ fen, depth, movetimeMs, multiPv: 1, searchMoves, strength })

    if (!res.lines.length) {
      // No legal moves under the given restriction: checkmate or stalemate.
      const terminal = res.mated ? -MATE_SCORE : 0
      return { cp: orient(terminal, sideToMove, perspective), mate: null, bestmove: null, terminal: true }
    }

    const top = res.lines[0]
    const cp = top.mate !== null ? mateToCp(top.mate) : top.cp
    return {
      cp: orient(cp, sideToMove, perspective),
      mate: top.mate,
      bestmove: res.bestmove,
      pv: top.pv,
      depth: top.depth,
      terminal: false,
    }
  }

  async quit() {
    if (!this.proc) return
    try {
      this.#send('quit')
    } catch {
      /* already gone */
    }
    this.proc.kill()
    this.proc = null
    this.ready = null
  }
}

export const MATE_SCORE = 100000

export function mateToCp(mate) {
  // Preserve mate distance ordering: mate in 1 beats mate in 5.
  const sign = mate >= 0 ? 1 : -1
  return sign * (MATE_SCORE - Math.abs(mate) * 100)
}

/** Flip a side-to-move-relative score into `perspective`'s frame. */
function orient(cp, sideToMove, perspective) {
  if (!perspective || perspective === sideToMove) return cp
  return -cp
}

export function parseInfoLine(line) {
  const t = line.split(/\s+/)
  const out = { multipv: 1, depth: 0, cp: 0, mate: null, pv: [] }
  for (let i = 0; i < t.length; i++) {
    switch (t[i]) {
      case 'depth':
        out.depth = parseInt(t[++i], 10)
        break
      case 'multipv':
        out.multipv = parseInt(t[++i], 10)
        break
      case 'score':
        if (t[i + 1] === 'cp') {
          out.cp = parseInt(t[i + 2], 10)
          out.mate = null
          i += 2
        } else if (t[i + 1] === 'mate') {
          out.mate = parseInt(t[i + 2], 10)
          out.cp = mateToCp(out.mate)
          i += 2
        }
        break
      case 'pv':
        out.pv = t.slice(i + 1)
        i = t.length
        break
      default:
        break
    }
  }
  if (!out.pv.length) return null
  return out
}

/**
 * A pool of engine processes.
 *
 * The two-level search fires many independent screening searches per turn
 * (one per candidate spell action). UCI only allows one search at a time per
 * process, so we run several processes and hand out whichever is idle.
 */
export class EnginePool {
  constructor({ size = 3, threads = 1, hashMb = 64 } = {}) {
    this.size = size
    this.engines = Array.from({ length: size }, () => new Engine({ threads, hashMb }))
    this.idle = [...this.engines]
    this.waiters = []
    this.started = false
  }

  async start() {
    if (this.started) return this
    await Promise.all(this.engines.map((e) => e.start()))
    // Read the build's identity and option ranges as soon as it handshakes, so a
    // health check answers truthfully before any game has been played.
    this.idName = this.engines[0]?.idName ?? null
    this.eloRange = this.engines[0]?.eloRange ?? null
    this.started = true
    return this
  }

  #acquire() {
    if (this.idle.length) return Promise.resolve(this.idle.pop())
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  #release(engine) {
    const waiter = this.waiters.shift()
    if (waiter) waiter(engine)
    else this.idle.push(engine)
  }

  async run(fn) {
    await this.start()
    const engine = await this.#acquire()
    try {
      return await fn(engine)
    } finally {
      this.#release(engine)
    }
  }

  /** Apply the same handicap to every process in the pool. */
  async setStrength(strength) {
    await this.start()
    await Promise.all(this.engines.map((e) => e.setStrength(strength)))
    this.strength = strength
    this.appliedElo = this.engines[0]?.appliedElo ?? null
    this.eloRange = this.engines[0]?.eloRange ?? null
    this.idName = this.engines[0]?.idName ?? null
  }

  evaluate(opts) {
    return this.run((e) => e.evaluate(opts))
  }

  search(opts) {
    return this.run((e) => e.search(opts))
  }

  async quit() {
    await Promise.all(this.engines.map((e) => e.quit()))
    this.started = false
  }
}

/** Shared singleton so we pay engine startup once. Holds a promise, not a pool. */
let shared = null
export function getPool() {
  // Memoise the PROMISE, not the pool. Assigning the object first and awaiting
  // start() afterwards lets a concurrent caller receive a pool that has not
  // finished its UCI handshake -- its identity and option ranges read as null.
  if (!shared) {
    const pool = new EnginePool({
      size: Number(process.env.ENGINE_POOL || 3),
      threads: Number(process.env.ENGINE_THREADS || 1),
      hashMb: Number(process.env.ENGINE_HASH_MB || 64),
    })
    shared = pool.start().then(() => pool)
  }
  return shared
}
