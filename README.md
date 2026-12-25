# Pump.fun 6H Paper Sprint — cheap tickets + completion push

[![make.fun · u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/hanaich/makefun-pumpfun-6h-paper-dec25/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/hanaich/makefun-pumpfun-6h-paper-dec25/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

Entry for the [make.fun bounty](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
(pumpfun-replay/v2, paper trading only — no real funds).

## Strategy

Measured on the dev window, 2-slot latency plus ~2.5% round-trip fees make
momentum chasing strongly negative: fills land after the pump, and tight
slippage caps only add adverse selection. The least-negative entries were
very early small ones (huge multiple to completion) and late ones on curves
already pushing toward completion. So the bot runs two arms:

- **Cheap tickets** — at most 3 concurrent, at most 40 per window, 0.03 SOL
  each on fresh curves (real reserves 1.6–14 SOL, broad early buying, creator
  has not sold). Exits: −20% stop, trailing take-profit once up 80%, 3.2x lock,
  flow-reversal and time stops.
- **Completion push** — 0.18 SOL on curves with 48–80 SOL real reserves, where
  a finish pays roughly +30%. Exits: +28% take-profit, −14% stop, time stops.

Most capital stays in cash: bleed is bounded, drawdown stays small, the
20-coin guardrail is met by the ticket arm, and one runner can flip the book
positive. Deterministic: no clock, randomness, network, or environment reads;
every buy respects the 1%-of-real-reserve cap.

## Run

The grader runs `node /bot/main.ts` (Node 22+). `vendor/makefun-bot.ts` is the
kit's SDK shim, vendored byte for byte. Locally, grade with the kit's
`grade-local` command as described in the kit's RULES.txt.

## License

MIT — see LICENSE.
