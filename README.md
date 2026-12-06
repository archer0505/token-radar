# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/archer0505/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/archer0505/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

LAUNCH RADAR: 196 pre-token protocols ranked by odds-weighted expected launch
value. The model prices each protocol from the sealed snapshot's own figures —
TVL × size-curve mcap/TVL multiple (ridge regression on TVL size, chain
count, nonlinear age, Ethereum/Solana presence and protocol-family size,
fitted on the snapshot's live tokens; leave-one-out median error ×2.63 vs
×4.76 flat) × 7-day growth ×
logistic token odds (category base rate, TVL, age, growth, family size;
leave-one-out Brier 0.137) — and shows both validation scores on the board itself.
Every row carries a costed farm plan and
a FARM / FARM SMALL / WATCH / SKIP verdict; the dashboard is sortable,
filterable, exports CSV, pins up to three protocols for side-by-side
compare, and gives every protocol a detail view with what-if sliders.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
