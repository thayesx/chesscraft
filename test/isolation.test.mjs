/**
 * Two visitors must not share a board.
 *
 * Before per-client games this server held a single global `game`, so the second
 * person to load the page would find themselves inside the first person's match.
 */
const B = 'http://localhost:3000'
let pass = 0, fail = 0
const ok = (c, m) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${m}`) }

const call = async (id, path, body) => {
  const res = await fetch(B + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Client-Id': id },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`${path}: ${data.error}`)
  return data
}

console.log('TWO VISITORS')
{
  const A = 'alice-test', C = 'chad-test'
  let a = await call(A, '/api/new', { seed: 1, difficulty: 'casual' })
  let c = await call(C, '/api/new', { seed: 2, difficulty: 'casual' })

  a = await call(A, '/api/move', { from: 'e2', to: 'e4' })
  ok(a.history.join() === 'e4', "visitor A has played e4")

  c = await call(C, '/api/state')
  ok(c.history.length === 0, `visitor B still sees an empty board (${JSON.stringify(c.history)})`)

  c = await call(C, '/api/move', { from: 'd2', to: 'd4' })
  ok(c.history.join() === 'd4', 'visitor B plays their own move')

  a = await call(A, '/api/state')
  ok(a.history.join() === 'e4', "visitor A's board is untouched by B")
  ok(a.fen !== c.fen, 'the two positions genuinely differ')
}

console.log('\nPER-VISITOR DIFFICULTY')
{
  await call('lvl-a', '/api/new', { difficulty: 'beginner' })
  await call('lvl-b', '/api/new', { difficulty: 'strong' })
  const a = await call('lvl-a', '/api/state')
  const b = await call('lvl-b', '/api/state')
  ok(a.meta.difficulty === 'beginner', `A is on beginner (${a.meta.difficulty})`)
  ok(b.meta.difficulty === 'strong', `B is on strong (${b.meta.difficulty})`)
}

console.log('\nUNKNOWN CLIENT GETS A FRESH GAME')
{
  const fresh = await call('brand-new-visitor', '/api/state')
  ok(fresh.history.length === 0, 'a first-time visitor lands on a new board')
  ok(fresh.gems.w === 0 && fresh.gems.b === 0, 'with no gems carried over')
}

console.log('\nCOOKIE FALLBACK (no header)')
{
  const res = await fetch(B + '/api/state')
  const setCookie = res.headers.get('set-cookie') || ''
  ok(/ccid=/.test(setCookie), 'server mints a cookie when no header is sent')
  ok(/HttpOnly/i.test(setCookie), 'and marks it HttpOnly')
}


console.log('\nCONCURRENT TURNS AT DIFFERENT LEVELS')
{
  // The engine pool is shared. If the handicap were applied before the searches
  // rather than inside them, these two overlapping turns would swap settings.
  await call('conc-weak', '/api/new', { seed: 3, difficulty: 'beginner' })
  await call('conc-strong', '/api/new', { seed: 4, difficulty: 'strong' })
  await call('conc-weak', '/api/move', { from: 'e2', to: 'e4' })
  await call('conc-strong', '/api/move', { from: 'e2', to: 'e4' })

  const [weak, strong] = await Promise.all([
    call('conc-weak', '/api/ai', {}),
    call('conc-strong', '/api/ai', {}),
  ])
  ok(weak.lastAi.elo === 800, `beginner turn searched at its own level (elo ${weak.lastAi.elo})`)
  ok(strong.lastAi.elo === 2200, `strong turn searched at its own level (elo ${strong.lastAi.elo})`)
  ok(weak.lastAi.depth < strong.lastAi.depth,
     `and at their own depths (${weak.lastAi.depth} vs ${strong.lastAi.depth})`)
}

console.log('\nOVERLAPPING ENGINE REQUESTS')
{
  // Reported from production: a duplicate /api/ai returned 409, the client
  // treated it as terminal, and the game sat on "Engine thinking" forever.
  // A second request must now WAIT for the turn in flight and return its result.
  await call('overlap', '/api/new', { seed: 9 })
  await call('overlap', '/api/move', { from: 'e2', to: 'e4' })

  const results = await Promise.allSettled([
    call('overlap', '/api/ai', {}),
    call('overlap', '/api/ai', {}),
    call('overlap', '/api/ai', {}),
  ])
  const rejected = results.filter((r) => r.status === 'rejected')
  ok(rejected.length === 0, `no request is refused (${rejected.map((r) => r.reason.message).join('; ') || 'none rejected'})`)

  const states = results.map((r) => r.value)
  ok(states.every((s) => s.history.length === 2), `all callers see the same single reply (${states.map((s) => s.history.length)})`)
  ok(new Set(states.map((s) => s.fen)).size === 1, 'and identical positions -- the turn was played once')

  const after = await call('overlap', '/api/state')
  ok(after.turn === 'w', 'the board is handed back to the human, not stuck')
}

console.log('\nRECOVERY AFTER AN OVERLAP')
{
  // Having overlapped, the game must still be playable rather than wedged.
  const s = await call('overlap', '/api/state')
  ok(s.moves.length > 0, 'the human has legal moves again')
  const m = s.moves[0]
  const next = await call('overlap', '/api/move', { from: m.from, to: m.to, promotion: 'q' })
  ok(next.history.length === 3, 'and can actually play one')
  const reply = await call('overlap', '/api/ai', {})
  ok(reply.history.length === 4, 'the engine answers normally afterwards')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
