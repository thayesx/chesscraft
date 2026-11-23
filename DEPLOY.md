# Deploying Chesscraft

## Railway

```bash
git init && git add -A && git commit -m "Chesscraft"
railway login
railway init
railway up
```

Then **Settings → Networking → Generate Domain**.

No environment variables are required — `PORT` is injected and honoured.

## The engine

Stockfish comes from the `stockfish` npm package (a WebAssembly build of
Stockfish 16), so `npm install` is the whole setup and no system package is
needed. To use a native binary instead, set `STOCKFISH_PATH` to it. The engine
reads its `UCI_Elo` range from its own `uci` output and clamps to it, and
`GET /healthz` reports which build is running.

This has not been deployed since the engine moved to npm: `railway.json` only
sets the health check now, and the build is left to Railway's defaults.

## Tuning

| Variable | Default | Notes |
|---|---|---|
| `PORT` | 3000 | injected by Railway |
| `ENGINE_POOL` | 3 | Stockfish processes; the main throughput limit |
| `ENGINE_THREADS` | 1 | threads per engine |
| `ENGINE_HASH_MB` | 64 | hash per engine — the memory driver |
| `GAME_IDLE_MS` | 2700000 | 45 min before an idle game is dropped |
| `MAX_GAMES` | 500 | hard cap on concurrent games |
| `STOCKFISH_PATH` | unset | path to a native Stockfish; unset uses the npm build |

Measured at rest with the old native engine: ~430MB with a pool of 3; not re-measured for the npm build. Drop `ENGINE_POOL=2`
on a small instance.

## Scaling notes

Games live in memory, keyed by client id, and are **not persisted** — a redeploy
starts everyone fresh. That also means you cannot run more than one replica
unless you move game state into Redis or similar, since a visitor's requests
would land on different instances.

The engine pool is the throughput ceiling: one AI turn issues up to ~25 searches,
and the pool serialises them. A handful of simultaneous players is fine; dozens
will queue.
