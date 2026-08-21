# Deploying Chesscraft

## Railway

```bash
git init && git add -A && git commit -m "Chesscraft"
railway login
railway init
railway up
```

Then **Settings → Networking → Generate Domain**.

Railway picks up `Dockerfile` automatically (see `railway.json`). No environment
variables are required — `PORT` is injected and honoured.

## Why a Dockerfile rather than Nixpacks

The app shells out to a real Stockfish binary, which no Node base image ships.
Debian packages one, so the image installs it via `apt` and points
`STOCKFISH_PATH` at `/usr/games/stockfish` — apt's location is not on `PATH` for
non-login shells.

Note Debian ships **Stockfish 15.1**, whose `UCI_Elo` floor is **1350**, while a
current local install is 18 with a floor of 1320. The engine reads the range from
its own `uci` output and clamps to it, so the Casual preset lands on 1350 in
production and 1320 locally. `GET /healthz` reports which build is running.

## Tuning

| Variable | Default | Notes |
|---|---|---|
| `PORT` | 3000 | injected by Railway |
| `ENGINE_POOL` | 3 | Stockfish processes; the main throughput limit |
| `ENGINE_THREADS` | 1 | threads per engine |
| `ENGINE_HASH_MB` | 64 | hash per engine — the memory driver |
| `GAME_IDLE_MS` | 2700000 | 45 min before an idle game is dropped |
| `MAX_GAMES` | 500 | hard cap on concurrent games |
| `STOCKFISH_PATH` | `stockfish` | set to `/usr/games/stockfish` in the image |

Measured at rest in the container: ~430MB with a pool of 3. Drop `ENGINE_POOL=2`
on a small instance.

## Scaling notes

Games live in memory, keyed by client id, and are **not persisted** — a redeploy
starts everyone fresh. That also means you cannot run more than one replica
unless you move game state into Redis or similar, since a visitor's requests
would land on different instances.

The engine pool is the throughput ceiling: one AI turn issues up to ~25 searches,
and the pool serialises them. A handful of simultaneous players is fine; dozens
will queue.
