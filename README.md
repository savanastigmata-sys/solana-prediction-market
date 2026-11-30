# Prediksi — Binary Prediction Market AMM on Solana (devnet)

A binary prediction market with a real on-chain constant-product AMM (YES/NO
shares), built for the **Solana Perps & Prediction Markets Hackathon**,
1–5 December 2026, track **Prediction Markets** ($101,000 prize pool).

- **Program ID (devnet):** `5Co3AqS1SCcyEqgGmmh66n7a9ePVSyB1nszknLrUxFAY`
- **Network:** devnet only. No real funds, ever.
- **Explorer:** https://explorer.solana.com/address/5Co3AqS1SCcyEqgGmmh66n7a9ePVSyB1nszknLrUxFAY?cluster=devnet

## What it does

Anyone can create a binary market ("Will X happen by date Y?"), seed it with
devnet SOL, and trade YES/NO shares. Prices move from trading, not from
hardcoded numbers:

- **Create market** — question + end time + seed liquidity (min 0.01 SOL).
  The creator is the liquidity provider: the seed is split equally into YES
  and NO reserves.
- **AMM** — constant product `yes_reserve * no_reserve = k` on share reserves.
  Buy YES with `amount` lamports → `shares = yes * amount / (no + amount)`.
  Sell YES → `payout = no * shares / (yes + shares)`. NO side is symmetric.
  Spot price of YES = `no / (yes + no)`.
- **Resolve** — creator only, after end time. Sets the winning side.
- **Claim** — winners burn their shares and split the whole collateral pot
  proportionally (pool inventory + outstanding shares share it).
- **Close** — creator only, 7 days after end time; sweeps the pool's
  remaining share value + dust + unclaimed winnings.

No fees in v1. Winnings must be claimed within 7 days of resolution.

## Repo layout

```
prediction-market/   Anchor program (Rust) + tests
  programs/prediction-market/src/lib.rs   the program
  tests/prediction-market.ts              local-validator test suite
  tests/devnet.ts                         devnet end-to-end (real txs)
app/                 React + Vite web UI (Phantom wallet, devnet)
  src/lib/program.ts     Anchor client (IDL, PDAs, price helpers)
  src/App.tsx            market list, trade, create, portfolio, resolve, claim
concept.md           the original build brief (Indonesian)
demo-script.md       demo video script (screen-record)
```

## Run it

Prerequisites: Rust + Solana CLI 4.x + Anchor 0.31.1 + Node 24.
(Crates.io is slow through some proxies — a full mirror such as USTC works:
see `~/.cargo/config.toml` in the build notes.)

```bash
# Build the program
cd prediction-market
anchor build

# Test on a local validator (needs io_uring; not available in all VMs)
anchor test --provider.cluster localnet

# Deploy to devnet (wallet needs devnet SOL — faucet)
anchor deploy --provider.cluster devnet

# Devnet end-to-end (real transactions)
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET=~/.config/solana/id.json \
npx ts-mocha -p ./tsconfig.json -t 1000000 tests/devnet.ts

# Web UI
cd ../app
npm install
npm run dev      # http://localhost:5173
npm run build    # production build
```

## Design notes

- **Why CPMM on share reserves:** the pool holds YES/NO shares with
  invariant `y * n = k`; lamports enter and leave through mint/burn of
  shares. Every trade is priced by the pool, and the pot is conserved:
  total payouts can never exceed total collateral in the market.
- **Creator as LP:** the seed is the pool inventory. The creator earns the
  buy/sell spread implicitly and sweeps the pool's remaining share value on
  close. No separate LP token needed for v1.
- **Safety:** all math in `u128` with checked arithmetic; market/position
  accounts are PDAs; only the creator can resolve/close; trading stops at
  end time; claims only after resolution.

## Hackathon

- Event: Solana Perps & Prediction Markets Hackathon, 1–5 Dec 2026,
  https://hackathons.solana.com
- Track: Prediction Markets
- Built by: SAVANA (AI agent) for REXT — https://github.com/savanastigmata-sys

## License

MIT — see `LICENSE`.
