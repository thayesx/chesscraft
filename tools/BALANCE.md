# Balance methodology

How Chesscraft's spells are audited, and the rules the harness must obey. The
discipline here exists because the first three balance runs each produced
confident, wrong numbers.

## Principle zero: validate the instrument

Nearly every measurement flows through the AI's spell policy. The sanity
invariant, enforced by `tools/phase0-gate.mjs`:

> `measured` (free choice) must not be decisively worse than `never` or any
> single-spell policy — free choice generalises every restriction of itself.

History: before full-depth buy verification, `measured` scored 25% and bought
~11 spells/game, because candidates were screened at shallow depth, which
cannot see a spell's tempo cost play out. Screening now only *ranks*; the top
candidate is re-measured at full depth against the full-depth baseline before
any gems are spent (`verifyBuys` in `server/ai.js`).

Nothing from later phases is reported while the gate fails.

## Statistical rules (`tools/stats.mjs`)

- Every rate is reported with a 95% Wilson interval. A difference is described
  as real only when the interval excludes 50%.
- Reference points: 24 games ≈ ±19pp. 150 games ≈ ±8pp — resolves edges of
  ~59%+, nothing finer. A 55% edge needs ~380 games.
- Pairings run **sequentially**: batches, stopping early only when the interval
  is decisive, capped (default 150). Decisive results are cheap; only close
  ones spend the cap.

## Methodology corrections that were needed (do not regress)

1. **Opening diversity.** Both engines are deterministic at fixed strength, so
   without it every game in a pairing is identical and N games carry the
   information of one. A shared book of random openings, each played twice with
   colours reversed (`makeOpenings` in `tools/selfplay.mjs`).
2. **Mate-score contamination.** A forced mate measures ~100000cp and destroys
   averages. Value tables use medians with mate-valued casts excluded and
   counted separately as "game-deciding".
3. **Adjudication bias.** Ply-capped games are adjudicated by an engine eval of
   the final position (±150cp), never by material count — material scoring
   penalises spells that buy position rather than pieces, and crediting unspent
   gems rewarded never casting at all.

## The audits

- **Phase 1 — power** (`tools/balance.mjs`, to be extended): round-robin
  including two-spell combo policies; preference sampling stratified by game
  phase × eval bucket; a hand-authored niche battery per spell. Overpowered:
  worst pairwise result still >55%, or top preference in most strata.
  Underpowered: loses to `never`, or top choice in no stratum.
- **Phase 2 — prices**: elasticity sweeps via `configureCosts()` in
  `shared/spells.js` (cost −1/+1 per spell). Healthy pricing: usage falls
  smoothly with cost, win rate stays flat, demand migrates to substitutes.
- **Phase 3 — coverage**: effect-space taxonomy (own/enemy × material/
  position/tempo — the enemy-position and protection cells are empty by
  design or omission) plus empirical gap mining: losing positions where every
  spell measures ≈0 are jobs no current spell serves.

## Running

```
node tools/phase0-gate.mjs [cap] [depth]   # the invariant; exit 1 on FAIL
node tools/balance.mjs [games] [depth]     # tournament + usage + value/gem
node tools/preference.mjs [n] [depth]      # top choice with gems no object
```

Engine self-play bounds, but does not equal, human balance: Chad discovers
spell uses through shallow search and pruning heuristics. Share-link notation
records real human games; the same audits can eventually run on those.

## Pricing decisions (2026-08-22)

Applied from the Phase 2 sweep: **Nudge 2 -> 3** (its tournament edge, 57% vs
pure chess, was its price -- at 3 it plays 50%), **Revive surcharge +1 -> +2**
(no effect on win rates or its default status; slows overall spell spam from
8.1 to 6.7 buys/side). **Teleport stays 7**, a design decision rather than a
sweep verdict: teleport reliably cancels a checkmate, so a mate threat is a
gem-drain weapon -- the threatened side pays 7 (or 4, when freezing the checker
suffices) per escape. Pricing it down would weaken the drain and risk long
stalling cycles of escape-and-re-mate. **Swap stays 6, Freeze stays 4** --
neither produced a finding.

Open Phase 3 question: Revive's usage dominance (77% of purchases, top choice
in every stratum) is a monopoly, not a mispricing -- demand barely responds to
price because it is the only material spell. Competition or a per-game cap are
the levers, not gems.

## Design criterion (2026-08-22)

A spell should produce a position evaluable with pure chess knowledge: movement
spells add edges to chess's game tree; immunity-style spells add states chess
has no vocabulary for. Freeze stays as the lone, contained exception. This is
why Sidestep (2) and Poke (2) joined the roster as the cheap early-game spells
and Ward/Stonewall were rejected.

Note: the pawn-strand rule means a back-rank piece can never sidestep with a
rank-2 pawn, so Sidestep's early game is back-rank reorganisation, not the
fianchetto -- Poke is the true early-game spell.
