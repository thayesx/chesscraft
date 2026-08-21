import { EnginePool } from '../server/engine.js'
import { chooseTurn, AI_CONFIG } from '../server/ai.js'
import { createInitialState } from '../shared/spells.js'

const pool = new EnginePool({ size: 3 }); await pool.start()
const mk = (pts, grave = { w: [], b: [] }, frozen = []) => {
  const s = createInitialState(1); s.gems.b = pts; s.graveyard = grave; s.frozen = frozen; return s
}

async function run(name, fen, state, ply = 10) {
  const d = await chooseTurn({ pool, fen, state, ply, color: 'b', cfg: AI_CONFIG })
  const t = d.telemetry
  console.log(`\n──── ${name}`)
  console.log(`   ${t.engineCalls} searches, ${t.ms}ms, ${t.gems}pt in hand`)
  if (t.considered.length) {
    for (const c of t.considered.slice(0, 4)) {
      const where = c.piece ? `${c.piece}→${c.square}` : c.from ? `${c.from}→${c.to}` : c.square
      console.log(`      ${c.type.padEnd(12)} ${String(where).padEnd(10)} ${String(c.cost).padStart(2)}pt  ${c.gain > 0 ? '+' : ''}${c.gain}cp`)
    }
  } else console.log('      (nothing affordable / no legal targets)')
  console.log(`   → ${d.spell ? `BUY ${d.spell.type}` : `MOVE ${d.move}`}`)
  if (t.engineBlind) console.log('   ! engine is blind here (frozen piece appears to check)')
  return d
}

// Broke: must move.
await run('NO GEMS — must play chess',
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1', mk(0))

// Down a queen, 9 gems banked, queen's home square d8 is free.
await run('RICH — down a queen with d8 free and 9pt banked',
  'r1b1kbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1',
  mk(9, { w: [], b: ['q'] }))

// Same, but only 4 gems -- the queen is unaffordable.
await run('POOR — same position, only 4pt (queen costs 9)',
  'r1b1kbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 1',
  mk(4, { w: [], b: ['q'] }))

// In check from the white rook -- freezing it is a legal escape.
await run('IN CHECK — freeze is a legal way out',
  '4k3/8/8/8/8/8/8/4R2K b - - 0 1', mk(10))

// Zugzwang: buying is effectively passing.
await run('ZUGZWANG — spending the turn is the point',
  '8/8/8/3k4/8/3K4/3P4/8 b - - 0 1', mk(10))

await pool.quit()
