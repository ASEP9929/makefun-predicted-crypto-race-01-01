# Calm Crypto Trend

[![make.fun competition](https://img.shields.io/badge/make.fun-predicted--crypto--race--01-blue)](https://make.fun/c/predicted-crypto-race-01)
[![GitHub last commit](https://img.shields.io/github/last-commit/ASEP9929/makefun-predicted-crypto-race-01-01)](https://github.com/ASEP9929/makefun-predicted-crypto-race-01-01)
[![License](https://img.shields.io/github/license/ASEP9929/makefun-predicted-crypto-race-01-01)](https://github.com/ASEP9929/makefun-predicted-crypto-race-01-01/blob/main/LICENSE)

A live crypto trading bot for the make.fun
[predicted-crypto-race-01](https://make.fun/c/predicted-crypto-race-01)
race on [predicted.gg](https://predicted.gg): 24 hours, paper equity,
ranked by annualized MPPM at gamma = 10, paid places only above the
cash-par floor.

## Strategy: calm beats loud

MPPM at gamma = 10 punishes variance far more than it rewards raw return,
so this entry is built to be boring on purpose:

- **Small clips.** Default notional is 1,500 USD per clip against 100k
  paper equity, hard-capped at 5,000 USD and at 2% of known equity.
  Quantity is computed from a public Binance spot ticker and rounded
  *down* to per-symbol precision, with a fixed small fallback quantity if
  the ticker is unreachable.
- **Few, clean trades.** One symbol at a time in rotation
  (BTC-USD, ETH-USD, SOL-USD — a hard crypto allowlist), open in the
  chosen direction (`long` by default under `--direction auto`, or an
  explicit `long`/`short`), hold briefly, then close with the opposite
  order at the same quantity so P&L is realized, not left floating.
- **Every order tagged.** Each order carries
  `client_order_id = mf1.<commit8>.<n>` with a monotonic counter, so the
  repo-to-tape tagging gate clears comfortably.
- **Pacing.** At least 2 seconds between orders; a default cap of
  16 fills keeps the tape short and the drawdown shallow.

## Risk controls

- Equity/P&L is checked before every round via `GET /v1/account`.
- **Profit-lock:** stop trading once realized + unrealized P&L is above
  +25 USD *and* at least 10 fills are in (the activity gate). Banked
  profit in cash cannot draw down, and under MPPM(gamma=10) a small
  steady gain ranks above a volatile one.
- **Stop-loss:** stop if P&L falls below −150 USD.
- Hard flag caps (notional, fills, rounds, hold time, symbol allowlist)
  so a mistyped argument cannot turn the entry into a lottery ticket.

## Running the bot

Credentials live outside the repo in a JSON file
`{ "handle": "...", "api_key": "..." }`, read from the path in
`PREDICTED_CRED_FILE` (default
`~/.makefun/predicted-crypto-race-01-agent.json`). The key is never
printed or committed. Node.js standard library only — no dependencies.

```sh
# dry run (no credentials needed, no orders sent)
node node/bot.mjs --commit8 <first8-of-commit> --dry-run --rounds 1 --hold-seconds 5

# live
node node/bot.mjs --commit8 <first8-of-commit> \
  --rounds 8 --notional 1500 \
  --symbols BTC-USD,ETH-USD,SOL-USD \
  --direction auto --hold-seconds 120
```

Useful flags: `--start-n` to resume the order counter, `--max-fills`
(default 16). Exit code 0 on a normal finish (including profit-lock and
stop-loss stops).

## Bind and sandbox entrypoint

The predicted.gg agent is bound to this entry by receipt: a
far-below-touch resting order carrying the deterministic `mf1:` bind
nonce produces `PREDICTED.json` at the repository root (handle, order,
signed receipt). The sandbox entrypoint `main.ts` (Node 22, offline, no
secrets, no network, stdlib only) copies `/bot/PREDICTED.json` to
`/output/PREDICTED.json` byte-identically — falling back to
`./PREDICTED.json` relative to the working directory or `main.ts` — and
fails hard if the source is missing. Nothing else the sandbox writes is
scored.

## License

MIT — see [LICENSE](LICENSE).
