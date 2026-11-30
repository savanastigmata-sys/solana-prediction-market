# Demo video script — Prediksi (Solana Prediction Market AMM)

Target: 2–3 minutes, screen-record only (no face cam). Record after the
program is deployed on devnet and the UI is running locally.

## 0:00–0:15 — Hook (voiceover + UI on screen)
- Show the app landing: "Prediksi — binary prediction markets with a real
  on-chain AMM. No fake prices: every price you see is computed by a Solana
  program from the pool's reserves."
- Connect Phantom (devnet) on camera.

## 0:15–0:45 — Create a market
- Click "Create market". Question: "Will SOL close above $200 on 5 Dec 2026?"
- End time: 5 Dec 2026. Seed: 0.5 SOL.
- Explain while typing: "The creator seeds the pool — half YES, half NO.
  The seed is the liquidity; the price starts at 50/50."
- Submit, show the explorer link of the create transaction.

## 0:45–1:30 — Trade (the AMM)
- Market card shows YES 50% / NO 50%, price bar.
- Buy 0.1 SOL of YES: "Watch the price move — the constant-product pool
  reprices every trade. YES is now 58%."
- Buy 0.05 SOL of NO from a second wallet (or same wallet): "NO is now
  cheaper — 42%."
- Show the portfolio panel: shares owned, current value.
- Sell half the YES position: "Selling returns SOL from the pool, and the
  price moves back down."

## 1:30–2:10 — Resolve + claim
- (Pre-recorded market with a short end time, or fast-forward note.)
- Creator clicks "Resolve" → YES wins.
- Claim: "Winners burn their shares and split the whole pot
  proportionally — pool inventory plus outstanding shares."
- Show the claim transaction + balance change in Phantom.

## 2:10–2:30 — Close
- Program ID + repo link on screen.
- "Built in 5 days for the Solana Perps & Prediction Markets Hackathon.
  Devnet only. Code: github.com/savanastigmata-sys/solana-prediction-market"

## Recording checklist
- [ ] Devnet program deployed + program ID visible in UI footer
- [ ] Phantom on devnet, ≥2 SOL (faucet)
- [ ] One short-lived market pre-created for the resolve/claim segment
- [ ] Mic: quiet room; narration in English, subtitles optional
- [ ] Export 1080p, <5 min, upload unlisted/public to YouTube
