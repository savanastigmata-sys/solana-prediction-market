/**
 * Devnet end-to-end test — REAL transactions on devnet (no mocks).
 *
 * Prereq: deployer wallet (~/.config/solana/id.json, ANCHOR_WALLET) funded
 * with >= 0.6 devnet SOL, program deployed to devnet.
 * Run:  ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
 *       ANCHOR_WALLET=~/.config/solana/id.json \
 *       npx ts-mocha -p ./tsconfig.json -t 1000000 --exit tests/devnet.ts
 *
 * Flow: fund traders (0.01 SOL each, top-up only) -> create market (seed
 * 0.02 SOL) -> trader A buys YES 0.005 -> trader B buys NO 0.005 -> trader A
 * sells half YES -> wait for end -> creator resolves YES -> trader A
 * claims -> PYTH test: create_pyth_market (seed 0.02) -> A buys YES 0.005,
 * B buys NO 0.005 -> wait for end -> trader B (non-creator) resolves via
 * the live SOL/USD feed -> A claims -> print signatures + balances.
 * Exits non-zero on any failed assertion.
 *
 * WEDGE NOTE (4 Des 2026): seed dropped 0.1 -> 0.02 and buys 0.05/0.03 ->
 * 0.005 because the wedge redeploy leaves the deployer with only ~0.053
 * SOL (see DEPLOY-STATUS.md funding math). The price assertions are
 * unchanged in kind (69.2% after the YES buy, 42.4% after the NO buy —
 * same proportions, smaller amounts) and every assertion still executes
 * on-chain. Trader A holds 0.01632 SOL and trader B 0.02217 SOL (verified
 * on-chain 4 Des ~11:52 WIB); the flow costs each trader at most their
 * two buys (0.005 + 0.005) + 2x position rent (~0.0006 each) = ~0.0112
 * SOL, and the suite claim pays A back before the Pyth buy — so the
 * 0.01 target still guarantees affordability. Fund step keeps its
 * existing fund-only-deficit logic (both traders are above target, so
 * it will skip with 0 SOL spent).
 *
 * WHY the custom transport (2 Dec 2026, verified by two failed runs):
 * this VM's shared egress proxy BREAKS wss:// (TLS EPROTO 'wrong version
 * number'), so web3.js websocket confirmation never works, and Node's
 * fetch intermittently fails ('fetch failed' on getLatestBlockhash) while
 * curl to the same RPC works every time. Run 2 Dec 19:0x proved it:
 * funding tx 2Kf47dHi… DID finalize on-chain, but sendAndConfirm timed
 * out after 30s because confirmation could not be observed; tests 2-4
 * then died on getLatestBlockhash fetch failures. The program itself is
 * fine (smoke test 1 Dec: createMarket finalized, state exact).
 * So this harness:
 *  - uses Node's default fetch (undici), which honors NODE_USE_ENV_PROXY=1
 *    and routes through the egress proxy like curl (a direct https.request
 *    bypasses the proxy and fails 100% with EPROTO — tried + reverted
 *    2 Dec, run 2);
 *  - sends via sendRawTransaction and confirms by polling
 *    getSignatureStatuses over plain HTTPS (zero websocket use);
 *  - retries reads with backoff; on an ambiguous send it polls and
 *    rebroadcasts the SAME signed bytes and NEVER rebuilds the tx;
 *  - persists trader keypairs to tests/devnet-traders-keypair.json
 *    (git-ignored via *-keypair.json) BEFORE funding, and funds only the
 *    deficit — a failed run must never strand funded keys again
 *    (the 2 Dec run burned 0.5 SOL into a lost random trader keypair).
 */
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PredictionMarket } from "../target/types/prediction_market";
import { assert } from "chai";
import * as fs from "fs";
import * as path from "path";

const LAMPORTS = anchor.web3.LAMPORTS_PER_SOL;
const RPC_URL = "https://api.devnet.solana.com";
// 0.01 SOL each (was 0.12; lowered 4 Des 2026 for the Pyth wedge — see the
// header note: traders already hold A 0.01632 / B 0.02217 SOL and the flow
// costs each at most ~0.0112 SOL, repaid to A by the suite claim before
// the Pyth buy).
const TRADER_TARGET = 0.01 * LAMPORTS;
// Pyth sponsored SOL/USD PriceUpdateV2 account (devnet) + feed id.
// Layout (PYTH-WEDGE-DESIGN.md §2.1): price i64 @ offset 73, exponent i32
// @ offset 89, publish_time i64 @ offset 93. Read directly here (test
// only); the PROGRAM reads it through the SDK, never by hand.
const PYTH_FEED_PK = new anchor.web3.PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
const SOL_USD_FEED_ID_HEX = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const SUITE_SEED_SOL = 0.02;
const SUITE_BUY_SOL = 0.005;
const TRADER_FILE = path.join(__dirname, "devnet-traders-keypair.json");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retry a read/RPC call with exponential backoff (1s..8s). */
async function withRetry<T>(label: string, fn: () => Promise<T>, tries = 8): Promise<T> {
  let delay = 1000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      if (attempt >= tries) throw new Error(`${label} failed after ${tries} tries: ${e?.message ?? e}`);
      console.log(`  [retry ${label} ${attempt}/${tries} in ${delay}ms: ${String(e?.message ?? e).slice(0, 160)}]`);
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
    }
  }
}

// Custom transport: HTTP-only Connection (fresh-connection fetch, no ws).
// Reuse the wallet Anchor built internally from ANCHOR_WALLET — the
// keypair file itself is never read by this test.
const envProvider = anchor.AnchorProvider.env();
// Default fetch (undici): honors NODE_USE_ENV_PROXY=1, routes through
// the egress proxy exactly like curl. Do NOT inject https.request here —
// it bypasses the proxy and fails 100% with EPROTO (run 2, 2 Dec).
const connection = new anchor.web3.Connection(RPC_URL, { commitment: "confirmed" });
const provider = new anchor.AnchorProvider(connection, envProvider.wallet, {
  commitment: "confirmed",
  preflightCommitment: "confirmed",
});
anchor.setProvider(provider);
const program = anchor.workspace.PredictionMarket as Program<PredictionMarket>;
const creator = (provider.wallet as anchor.Wallet).payer;

function marketPda(creator: anchor.web3.PublicKey, marketId: anchor.BN) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("market"), creator.toBuffer(), marketId.toArrayLike(Buffer, "le", 8)],
    program.programId,
  );
}
function positionPda(market: anchor.web3.PublicKey, owner: anchor.web3.PublicKey) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    program.programId,
  );
}

/** Load persisted traders, or generate + persist them BEFORE any funding. */
function loadOrCreateTraders(): { traderA: anchor.web3.Keypair; traderB: anchor.web3.Keypair } {
  if (fs.existsSync(TRADER_FILE)) {
    const j = JSON.parse(fs.readFileSync(TRADER_FILE, "utf8"));
    console.log(`  reusing persisted traders from ${path.basename(TRADER_FILE)}`);
    return {
      traderA: anchor.web3.Keypair.fromSecretKey(Uint8Array.from(j.traderA as number[])),
      traderB: anchor.web3.Keypair.fromSecretKey(Uint8Array.from(j.traderB as number[])),
    };
  }
  const traderA = anchor.web3.Keypair.generate();
  const traderB = anchor.web3.Keypair.generate();
  fs.writeFileSync(
    TRADER_FILE,
    JSON.stringify({ traderA: Array.from(traderA.secretKey), traderB: Array.from(traderB.secretKey) }),
    { mode: 0o600 },
  );
  fs.chmodSync(TRADER_FILE, 0o600);
  console.log(`  persisted new traders to ${path.basename(TRADER_FILE)} (mode 600)`);
  return { traderA, traderB };
}

async function pollStatusOnce(
  connection: anchor.web3.Connection,
  sig: string,
  searchHistory: boolean,
): Promise<any | null> {
  try {
    const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: searchHistory });
    return res.value[0];
  } catch {
    return null; // transient fetch failure: caller keeps polling
  }
}

/**
 * Send a signed transaction and confirm it over plain HTTPS polling only.
 * NEVER rebuilds after an ambiguous send: on transport failure it polls
 * the pre-derived signature and rebroadcasts the IDENTICAL bytes while
 * the blockhash is still valid. Throws UNCERTAIN (stop, do not retry the
 * business step) if the tx is neither confirmed nor found after expiry.
 */
async function sendAndConfirmHttp(
  connection: anchor.web3.Connection,
  tx: anchor.web3.Transaction,
  signers: anchor.web3.Keypair[],
  feePayer: anchor.web3.PublicKey,
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await withRetry("getLatestBlockhash", () =>
    connection.getLatestBlockhash("confirmed"),
  );
  tx.recentBlockhash = blockhash;
  tx.feePayer = feePayer;
  tx.sign(...signers);
  const rawTx = tx.serialize();
  const sigBytes = tx.signatures[0]?.signature;
  if (!sigBytes) throw new Error("sendAndConfirmHttp: transaction has no signature after signing");
  const sig = anchor.utils.bytes.bs58.encode(sigBytes);
  console.log(`  sending ${sig.slice(0, 12)}… (valid until block ${lastValidBlockHeight})`);

  // Send; rebroadcast identical bytes on transport failure, while valid.
  let sent = false;
  for (let attempt = 1; attempt <= 5 && !sent; attempt++) {
    try {
      await connection.sendRawTransaction(rawTx, { skipPreflight: false, preflightCommitment: "confirmed" });
      sent = true;
    } catch (e: any) {
      const emsg = String(e?.message ?? e);
      if (emsg.includes("Simulation failed") || emsg.includes("custom program error")) {
        throw new Error(`tx simulation failed (execution error, NOT a transport failure, not retried): ${emsg.slice(0, 600)}`);
      }
      console.log(`  [send attempt ${attempt}/5 failed: ${emsg.slice(0, 160)}]`);
      const st = await pollStatusOnce(connection, sig, true);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        if (st.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
        console.log(`  tx ${sig.slice(0, 12)}… already confirmed despite send error`);
        return sig;
      }
      if (attempt === 5) {
        throw new Error(`send failed 5x and status unknown for ${sig} — STOP, check explorer before any retry`);
      }
      await sleep(2000);
    }
  }

  // Poll until confirmed/finalized, or blockhash expiry (max 120s).
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const st = await pollStatusOnce(connection, sig, false);
    if (st) {
      if (st.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return sig;
    }
    const height = await withRetry("getBlockHeight", () => connection.getBlockHeight("confirmed"), 3).catch(
      () => null as number | null,
    );
    if (height !== null && height > lastValidBlockHeight) break;
    await sleep(2000);
  }
  // Reconcile after expiry: search full history once.
  const fin = await pollStatusOnce(connection, sig, true);
  if (fin && (fin.confirmationStatus === "confirmed" || fin.confirmationStatus === "finalized")) {
    if (fin.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(fin.err)}`);
    return sig;
  }
  throw new Error(
    `UNCERTAIN: tx ${sig} not confirmed before blockhash expiry and not found in history — STOP, do not rebuild or re-run the step blind. Check the explorer first.`,
  );
}

describe("devnet e2e (real transactions)", () => {
  const { traderA, traderB } = loadOrCreateTraders();
  const marketId = new anchor.BN(Date.now());
  const [marketPk] = marketPda(creator.publicKey, marketId);

  it("funds traders from the deployer wallet", async () => {
    for (const t of [traderA, traderB]) {
      const bal = await withRetry("getBalance", () => connection.getBalance(t.publicKey));
      const need = TRADER_TARGET - bal;
      if (need <= 0) {
        console.log(`  ${t.publicKey.toBase58().slice(0, 8)}… already funded: ${bal / LAMPORTS} SOL, skipping`);
        continue;
      }
      const tx = new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: creator.publicKey,
          toPubkey: t.publicKey,
          lamports: need,
        }),
      );
      const sig = await sendAndConfirmHttp(connection, tx, [creator], creator.publicKey);
      console.log(`  funded ${t.publicKey.toBase58().slice(0, 8)}… +${need / LAMPORTS} SOL: ${sig}`);
    }
  });

  it("creates a market on devnet", async () => {
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 90);
    const tx = await program.methods
      .createMarket("DEVNET TEST: Will the demo work?", endTime, marketId, new anchor.BN(SUITE_SEED_SOL * LAMPORTS))
      .accountsPartial({ creator: creator.publicKey, market: marketPk })
      .transaction();
    const sig = await sendAndConfirmHttp(connection, tx, [creator], creator.publicKey);
    console.log(`  create_market: ${sig}`);
    console.log(`  market: ${marketPk.toBase58()}`);
    const m = await withRetry("fetch market", () => program.account.market.fetch(marketPk));
    assert.equal(m.collateral.toNumber(), SUITE_SEED_SOL * LAMPORTS);
    assert.equal(m.yesReserve.toNumber(), (SUITE_SEED_SOL / 2) * LAMPORTS);
  });

  it("trader A buys YES, trader B buys NO, A sells half", async () => {
    const [posA] = positionPda(marketPk, traderA.publicKey);
    const tx1 = await program.methods
      .buyYes(new anchor.BN(SUITE_BUY_SOL * LAMPORTS))
      .accountsPartial({ trader: traderA.publicKey, market: marketPk, position: posA })
      .transaction();
    const sig1 = await sendAndConfirmHttp(connection, tx1, [creator, traderA], creator.publicKey);
    console.log(`  buy_yes A (${SUITE_BUY_SOL} SOL): ${sig1}`);

    // Price right after the YES buy only: must rise above 50%.
    // (Do NOT assert it stays >50% after B's NO buy: in a small CPMM the
    // second trade can move price more than the first — run 3: 80% -> 45.2%.)
    const mAfterYes = await withRetry("fetch market", () => program.account.market.fetch(marketPk));
    const priceAfterYes =
      mAfterYes.noReserve.toNumber() / (mAfterYes.yesReserve.toNumber() + mAfterYes.noReserve.toNumber());
    console.log(`  YES price after A buys YES: ${(priceAfterYes * 100).toFixed(1)}% (was 50.0%)`);
    assert.isAbove(priceAfterYes, 0.5, "YES price must rise after a YES buy");

    const [posB] = positionPda(marketPk, traderB.publicKey);
    const tx2 = await program.methods
      .buyNo(new anchor.BN(SUITE_BUY_SOL * LAMPORTS))
      .accountsPartial({ trader: traderB.publicKey, market: marketPk, position: posB })
      .transaction();
    const sig2 = await sendAndConfirmHttp(connection, tx2, [creator, traderB], creator.publicKey);
    console.log(`  buy_no B (${SUITE_BUY_SOL} SOL): ${sig2}`);

    const m = await withRetry("fetch market", () => program.account.market.fetch(marketPk));
    const priceYes = m.noReserve.toNumber() / (m.yesReserve.toNumber() + m.noReserve.toNumber());
    console.log(`  YES price after B buys NO: ${(priceYes * 100).toFixed(1)}% (was ${(priceAfterYes * 100).toFixed(1)}%)`);
    assert.isBelow(priceYes, priceAfterYes, "YES price must fall after a NO buy");

    const posABefore = await withRetry("fetch position A", () => program.account.position.fetch(posA));
    const sellShares = Math.floor(posABefore.yesShares.toNumber() / 2);
    const tx3 = await program.methods
      .sellYes(new anchor.BN(sellShares))
      .accountsPartial({ trader: traderA.publicKey, market: marketPk, position: posA })
      .transaction();
    const sig3 = await sendAndConfirmHttp(connection, tx3, [creator, traderA], creator.publicKey);
    console.log(`  sell_yes A (${sellShares} shares): ${sig3}`);
    const posAAfter = await withRetry("fetch position A", () => program.account.position.fetch(posA));
    assert.equal(posAAfter.yesShares.toNumber(), posABefore.yesShares.toNumber() - sellShares);
  });

  it("resolves YES and trader A claims winnings", async () => {
    console.log("  waiting ~95s for market end…");
    await sleep(95_000);
    const txR = await program.methods
      .resolveMarket(true)
      .accountsPartial({ creator: creator.publicKey, market: marketPk })
      .transaction();
    const sigR = await sendAndConfirmHttp(connection, txR, [creator], creator.publicKey);
    console.log(`  resolve YES: ${sigR}`);

    const [posA] = positionPda(marketPk, traderA.publicKey);
    const balBefore = await withRetry("getBalance A", () => connection.getBalance(traderA.publicKey));
    const txC = await program.methods
      .claimWinnings()
      .accountsPartial({ claimer: traderA.publicKey, market: marketPk, position: posA })
      .transaction();
    const sigC = await sendAndConfirmHttp(connection, txC, [creator, traderA], creator.publicKey);
    const balAfter = await withRetry("getBalance A", () => connection.getBalance(traderA.publicKey));
    console.log(`  claim A: ${sigC}`);
    console.log(`  A balance: ${balBefore / LAMPORTS} -> ${balAfter / LAMPORTS} SOL`);
    assert.isAbove(balAfter, balBefore, "winner must be paid");
  });

  it("pyth: create_pyth_market, trade, permissionless resolve_by_pyth, claim", async () => {
    // Read the live SOL/USD feed directly (test-side decode only; the
    // PROGRAM reads it through the Pyth SDK). Threshold = half the live
    // price, so YES is deterministic: SOL would have to fall >50% in
    // ~100s to flip the outcome.
    const feedAcc = await withRetry("fetch pyth feed", () => connection.getAccountInfo(PYTH_FEED_PK));
    if (!feedAcc) throw new Error("pyth feed account 7UVimff… missing on devnet — STOP");
    const feedData = feedAcc.data;
    const feedPrice = Number(feedData.readBigInt64LE(73));
    const feedExpo = feedData.readInt32LE(89);
    const feedPublish = Number(feedData.readBigInt64LE(93));
    const feedAge = Math.floor(Date.now() / 1000) - feedPublish;
    console.log(`  pyth feed: price=${feedPrice} expo=${feedExpo} usd=${(feedPrice * 10 ** feedExpo).toFixed(4)} age=${feedAge}s`);
    assert.equal(feedExpo, -8, "feed exponent must be -8");
    assert.isAbove(feedPrice, 0, "feed price must be positive");
    assert.isBelow(feedAge, 300, "feed must be fresh (<300s old)");
    const threshold = Math.floor(feedPrice / 2);
    const thresholdUsd = (threshold / 1e8).toFixed(2);
    console.log(`  threshold: ${threshold} (=$${thresholdUsd}, half the live price -> YES is deterministic)`);

    const pythMarketId = new anchor.BN(Date.now());
    const [pythMarketPk] = marketPda(creator.publicKey, pythMarketId);
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 90);
    const question = `Will SOL close above $${thresholdUsd}?`;
    const txC = await program.methods
      .createPythMarket(question, endTime, pythMarketId, new anchor.BN(SUITE_SEED_SOL * LAMPORTS), new anchor.BN(threshold))
      .accountsPartial({ creator: creator.publicKey, market: pythMarketPk })
      .transaction();
    const sigC = await sendAndConfirmHttp(connection, txC, [creator], creator.publicKey);
    console.log(`  create_pyth_market: ${sigC}`);
    console.log(`  pyth market: ${pythMarketPk.toBase58()}`);
    const pm = await withRetry("fetch pyth market", () => program.account.market.fetch(pythMarketPk));
    assert.equal(pm.thresholdPrice.toNumber(), threshold, "stored threshold must match");
    assert.equal(
      Buffer.from(pm.feedId as unknown as number[]).toString("hex"),
      SOL_USD_FEED_ID_HEX,
      "stored feed id must be SOL/USD",
    );

    // Trade both sides (same small amounts as the suite market).
    const [posA] = positionPda(pythMarketPk, traderA.publicKey);
    const tx1 = await program.methods
      .buyYes(new anchor.BN(SUITE_BUY_SOL * LAMPORTS))
      .accountsPartial({ trader: traderA.publicKey, market: pythMarketPk, position: posA })
      .transaction();
    const sig1 = await sendAndConfirmHttp(connection, tx1, [creator, traderA], creator.publicKey);
    console.log(`  pyth buy_yes A (${SUITE_BUY_SOL} SOL): ${sig1}`);
    const [posB] = positionPda(pythMarketPk, traderB.publicKey);
    const tx2 = await program.methods
      .buyNo(new anchor.BN(SUITE_BUY_SOL * LAMPORTS))
      .accountsPartial({ trader: traderB.publicKey, market: pythMarketPk, position: posB })
      .transaction();
    const sig2 = await sendAndConfirmHttp(connection, tx2, [creator, traderB], creator.publicKey);
    console.log(`  pyth buy_no B (${SUITE_BUY_SOL} SOL): ${sig2}`);

    // Wait for end, then resolve from trader B — a NON-creator. This is
    // the permissionless proof: resolve_by_pyth has no creator check.
    console.log("  waiting ~95s for pyth market end…");
    await sleep(95_000);
    const txR = await program.methods
      .resolveByPyth()
      .accountsPartial({ market: pythMarketPk, priceUpdate: PYTH_FEED_PK, resolver: traderB.publicKey })
      .transaction();
    const sigR = await sendAndConfirmHttp(connection, txR, [creator, traderB], creator.publicKey);
    console.log(`  resolve_by_pyth (resolver = trader B, non-creator): ${sigR}`);
    const pmAfter = await withRetry("fetch resolved pyth market", () => program.account.market.fetch(pythMarketPk));
    assert.isTrue(pmAfter.resolved, "pyth market must be resolved");
    assert.isTrue(pmAfter.outcome, "outcome must be YES (threshold was half the live price)");

    const balBefore = await withRetry("getBalance A (pyth)", () => connection.getBalance(traderA.publicKey));
    const txCl = await program.methods
      .claimWinnings()
      .accountsPartial({ claimer: traderA.publicKey, market: pythMarketPk, position: posA })
      .transaction();
    const sigCl = await sendAndConfirmHttp(connection, txCl, [creator, traderA], creator.publicKey);
    const balAfter = await withRetry("getBalance A after pyth claim", () => connection.getBalance(traderA.publicKey));
    console.log(`  pyth claim A: ${sigCl}`);
    console.log(`  A balance: ${balBefore / LAMPORTS} -> ${balAfter / LAMPORTS} SOL`);
    assert.isAbove(balAfter, balBefore, "pyth winner must be paid");
  });

  it("prints the explorer links", async () => {
    console.log(`  Explorer: https://explorer.solana.com/address/${marketPk.toBase58()}?cluster=devnet`);
    console.log(`  Program:  https://explorer.solana.com/address/${program.programId.toBase58()}?cluster=devnet`);
  });
});
