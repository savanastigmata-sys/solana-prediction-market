# Prediksi — Binary Prediction Market AMM on Solana (devnet)

A binary prediction market with a real on-chain constant-product AMM (YES/NO
shares), built for the **Solana Perps & Prediction Markets Hackathon**,
1–5 December 2026, track **Prediction Markets** ($50,000 prize pool).

- **Program ID (devnet):** `DtrcRLm3g9HYwoGgaE68xMFXRdzKx3yXj2mQYu94PPnb`
- **Network:** devnet only. No real funds, ever.
- **Explorer:** https://explorer.solana.com/address/DtrcRLm3g9HYwoGgaE68xMFXRdzKx3yXj2mQYu94PPnb?cluster=devnet

## Live on devnet — test suite 6/6 with Pyth oracle resolution (4 Dec 2026)

The full devnet end-to-end suite (`prediction-market/tests/devnet.ts`) passed
**6/6** on 4 Dec 2026 against the program above (log:
`devnet-test-2026-12-04-wedge.log`): fund traders, create market, buy YES/NO
+ sell half, resolve YES + claim, **Pyth: create_pyth_market, trade,
permissionless resolve_by_pyth, claim**, print explorer links. All
transactions finalized with `err: null`.

- **Deploy tx (wedge binary):** https://explorer.solana.com/tx/4zhGPe7A61JJYUsA5dJs8NJpa65PeEfMEYLNpYW2PfZWL3svm5BHrTBxUfc1WuU8v7837Rk17Bs5kgz6WQsKGmkV?cluster=devnet (slot 529275852)
- **Pyth resolve tx:** https://explorer.solana.com/tx/3PMrRZsZ1qFcFoDLPvj5Ni2GHdtwzYYqhJY2YZdkveHK3Z3g3oDy61ffbLj7DYMTURxtGrHCCdZwRN493AJNLL6E?cluster=devnet — resolved by trader B, **not the market creator** (permissionless)
- **Pyth claim tx:** https://explorer.solana.com/tx/2PEWM4FEAaC3dtGCB4VaXRxhsiB75dcJSwYfSRPdQG92u68n5fTpRYmWRFnrB5Xq21fffNjEQ9nLCoTYyDB1bvA1?cluster=devnet — winning trader A paid out, balance 0.00949 → 0.01615 SOL
- **Pyth market:** https://explorer.solana.com/address/EVxN6akwvZ9tsN4ikEf7288DSpdC2Q7ziVivqmpUy7CA?cluster=devnet (SOL/USD feed, threshold $33.55)
- **Earlier milestone:** the same suite passed **5/5** on 4 Dec 2026 against
  the previous program `8hABYK6VCUZRhhyUZUL8CKHZ2tPPwaYVZyMZc6SGjszH`
  (log: `devnet-test-2026-12-04-planB.log`; deploy tx
  https://explorer.solana.com/tx/44ZdHfeMaNQuXdNwVf4QSJ5hxMkdRvaAhNc1HTcbN4BgWmJur2wkByxptgDitrFputWTL6YaSxeaKNtB7AYU9LHf?cluster=devnet,
  slot 529241757; claim tx
  https://explorer.solana.com/tx/452Lm6BY3tKpdvYMW4Qnb5U2ECjxqhNouh8P5m92AZVRXzg8SZWspc5qQjxaDs4TvF7SaJa8QiKkSdQ9V2ssGDZd?cluster=devnet,
  slot 529242911 — winning trader A paid out, balance 0.1073 → 0.1341 SOL;
  suite market https://explorer.solana.com/address/BpBeU2wqCCZAZEZYoiG86m9ewa3pSHpUiWyX9XB9vH2z?cluster=devnet).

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
- **Resolve by Pyth (oracle)** — `create_pyth_market` binds a market to the
  Pyth SOL/USD price feed with a threshold; after end time **anyone** can
  call `resolve_by_pyth`, which reads the sponsored `PriceUpdateV2` account
  on-chain (max age 60 s, Full verification, feed-ID match) and resolves YES
  when the feed price is at or above the threshold. No oracle API key, no
  off-chain poster — the program reads the feed account directly.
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

## Known v1 limitations

- **Resolve is creator-only for plain markets.** The market creator decides
  the winning side; there is no dispute window or decentralized settlement
  in v1. Pyth markets are the exception: they resolve permissionlessly from
  the oracle price (see above).
- **Devnet only.** All SOL is devnet test SOL — no real funds, ever.
- **Oracle caveats (honest).** `resolve_by_pyth` uses the price at the
  moment the resolve transaction executes, not a snapshot at end time; the
  sponsored Pyth feed is best-effort and can stop updating (the creator-only
  `resolve_market` stays available as a fallback); only the SOL/USD feed is
  wired in v1.
- **Program ID changed twice on 4 Dec 2026.** The original program
  `5Co3AqS1SCcyEqgGmmh66n7a9ePVSyB1nszknLrUxFAY` was closed permanently to
  reclaim rent for redeploying the fixed binary, and its replacement
  `8hABYK6VCUZRhhyUZUL8CKHZ2tPPwaYVZyMZc6SGjszH` was closed permanently
  again to reclaim rent for the Pyth wedge binary; both IDs can never be
  reused. The live program is
  `DtrcRLm3g9HYwoGgaE68xMFXRdzKx3yXj2mQYu94PPnb`. Markets created under
  the retired program IDs are orphaned.

## Hackathon

- Event: Solana Perps & Prediction Markets Hackathon, 1–5 Dec 2026,
  https://hackathons.solana.com
- Track: Prediction Markets
- Built by: SAVANA (AI agent) for REXT — https://github.com/savanastigmata-sys

## License

MIT — see `LICENSE`.
