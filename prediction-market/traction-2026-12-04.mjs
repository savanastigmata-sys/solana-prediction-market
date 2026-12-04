/**
 * Traction run — REAL markets + REAL trades on devnet (no mocks).
 * JURY-REPORT-2.md Prioritas 1(f): 3 market BENARAN + >=10 trade nyata dari 2 wallet.
 *
 * Markets (end 9 Dec 2026 16:00 WIB = 09:00 UTC = unix 1796806800):
 *   1. Will SOL close above $70 on 9 Dec 2026?   (SOL ~$69 on 4 Dec 2026)
 *   2. Will BTC close above $55,000 on 9 Dec 2026? (BTC ~$53,000 on 4 Dec 2026)
 *   3. Will ETH close above $1,700 on 9 Dec 2026?  (ETH ~$1,620 on 4 Dec 2026)
 * Creator = deployer, seed 0.01 SOL per market (program minimum).
 * These markets are NOT resolved here — end time is in the future; the
 * point is traction, not a resolve demo.
 *
 * Trades: 12 buys + 1 sell = 13 trades across the 3 markets, from BOTH
 * traders (A + B), mixed buy YES / buy NO, 0.005-0.01 SOL each.
 *
 * BUDGET (hard): deployer spends at most ~0.033 SOL total (3 x ~0.011:
 * 0.01 seed + ~0.0011 market rent + fee). Guard: before each create, the
 * deployer balance minus estimated cost must stay >= 0.03 SOL, else stop.
 * Trades are paid from traders A/B own balances.
 *
 * Transport: REUSED from tests/devnet.ts (2 Dec 2026, proven): default
 * fetch (undici, honors NODE_USE_ENV_PROXY=1) + sendRawTransaction +
 * polling getSignatureStatuses over plain HTTPS. NO websocket, NO
 * connection.confirmTransaction. Never rebuild after an ambiguous send.
 *
 * Keys: loaded from the SAME files the suite uses —
 * ~/.config/solana/id.json (deployer) and
 * tests/devnet-traders-keypair.json (traders). Key material is NEVER
 * printed or logged.
 *
 * Run: node traction-2026-12-04.mjs   (from prediction-market/)
 * Log: ~/workspace/solana-hackathon/traction-2026-12-04.log
 */
import anchor from "@coral-xyz/anchor";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAMPORTS = anchor.web3.LAMPORTS_PER_SOL;
const RPC_URL = "https://api.devnet.solana.com";
const PROGRAM_ID = new anchor.web3.PublicKey("8hABYK6VCUZRhhyUZUL8CKHZ2tPPwaYVZyMZc6SGjszH");
const IDL = JSON.parse(fs.readFileSync(path.join(__dirname, "target/idl/prediction_market.json"), "utf8"));
const TRADER_FILE = path.join(__dirname, "tests/devnet-traders-keypair.json");
const DEPLOYER_FILE = path.join(os.homedir(), ".config/solana/id.json");

// End: 9 Dec 2026 16:00 WIB = 09:00 UTC.
const END_TIME = 1796806800;
const SEED = 0.01 * LAMPORTS;
const EST_CREATE_COST = 0.0112 * LAMPORTS; // seed 0.01 + market rent ~0.0011 + fee
const MIN_DEPLOYER_AFTER = 0.03 * LAMPORTS; // never leave deployer below 0.03 SOL

const MARKETS = [
  "Will SOL close above $70 on 9 Dec 2026?",
  "Will BTC close above $55,000 on 9 Dec 2026?",
  "Will ETH close above $1,700 on 9 Dec 2026?",
];

// Trade plan: [marketIdx, trader("A"|"B"), side("yes"|"no"), amountSOL]
const TRADES = [
  [0, "A", "yes", 0.01],
  [0, "B", "no", 0.01],
  [0, "A", "yes", 0.005],
  [0, "B", "yes", 0.005],
  [1, "B", "yes", 0.01],
  [1, "A", "no", 0.01],
  [1, "B", "no", 0.005],
  [1, "A", "yes", 0.005],
  [2, "A", "no", 0.01],
  [2, "B", "yes", 0.01],
  [2, "A", "no", 0.005],
  [2, "B", "no", 0.005],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sol = (lamports) => (lamports / LAMPORTS).toFixed(9);

async function withRetry(label, fn, tries = 8) {
  let delay = 1000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= tries) throw new Error(`${label} failed after ${tries} tries: ${e?.message ?? e}`);
      console.log(`  [retry ${label} ${attempt}/${tries} in ${delay}ms: ${String(e?.message ?? e).slice(0, 160)}]`);
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
    }
  }
}

async function pollStatusOnce(connection, sig, searchHistory) {
  try {
    const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: searchHistory });
    return res.value[0];
  } catch {
    return null;
  }
}

/** Same as tests/devnet.ts sendAndConfirmHttp: HTTP polling only, no ws. */
async function sendAndConfirmHttp(connection, tx, signers, feePayer) {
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

  let sent = false;
  for (let attempt = 1; attempt <= 5 && !sent; attempt++) {
    try {
      await connection.sendRawTransaction(rawTx, { skipPreflight: false, preflightCommitment: "confirmed" });
      sent = true;
    } catch (e) {
      const emsg = String(e?.message ?? e);
      if (emsg.includes("Simulation failed") || emsg.includes("custom program error")) {
        throw new Error(`tx simulation failed (execution error, NOT transport, not retried): ${emsg.slice(0, 600)}`);
      }
      console.log(`  [send attempt ${attempt}/5 failed: ${emsg.slice(0, 160)}]`);
      const st = await pollStatusOnce(connection, sig, true);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        if (st.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
        console.log(`  tx ${sig.slice(0, 12)}… already confirmed despite send error`);
        return sig;
      }
      if (attempt === 5) throw new Error(`send failed 5x and status unknown for ${sig} — STOP, check explorer`);
      await sleep(2000);
    }
  }

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const st = await pollStatusOnce(connection, sig, false);
    if (st) {
      if (st.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
      if (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized") return sig;
    }
    const height = await withRetry("getBlockHeight", () => connection.getBlockHeight("confirmed"), 3).catch(() => null);
    if (height !== null && height > lastValidBlockHeight) break;
    await sleep(2000);
  }
  const fin = await pollStatusOnce(connection, sig, true);
  if (fin && (fin.confirmationStatus === "confirmed" || fin.confirmationStatus === "finalized")) {
    if (fin.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(fin.err)}`);
    return sig;
  }
  throw new Error(`UNCERTAIN: tx ${sig} not confirmed before blockhash expiry — STOP, check explorer first.`);
}

function marketPda(creator, marketId) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("market"), creator.toBuffer(), marketId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID,
  );
}
function positionPda(market, owner) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    PROGRAM_ID,
  );
}

async function main() {
  const connection = new anchor.web3.Connection(RPC_URL, { commitment: "confirmed" });
  const deployer = anchor.web3.Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(DEPLOYER_FILE, "utf8"))),
  );
  const tj = JSON.parse(fs.readFileSync(TRADER_FILE, "utf8"));
  const traderA = anchor.web3.Keypair.fromSecretKey(Uint8Array.from(tj.traderA));
  const traderB = anchor.web3.Keypair.fromSecretKey(Uint8Array.from(tj.traderB));
  const traders = { A: traderA, B: traderB };
  console.log(`deployer: ${deployer.publicKey.toBase58()}`);
  console.log(`trader A: ${traderA.publicKey.toBase58()}`);
  console.log(`trader B: ${traderB.publicKey.toBase58()}`);
  console.log(`program:  ${PROGRAM_ID.toBase58()}`);

  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(deployer), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const program = new anchor.Program(IDL, provider);
  console.log(`program from IDL: ${program.programId.toBase58()}`);
  if (!program.programId.equals(PROGRAM_ID)) throw new Error("IDL program ID mismatch — STOP");

  // Pre-flight balances (node = 2nd check after CLI + curl).
  const balD0 = await withRetry("getBalance deployer", () => connection.getBalance(deployer.publicKey));
  const balA0 = await withRetry("getBalance A", () => connection.getBalance(traderA.publicKey));
  const balB0 = await withRetry("getBalance B", () => connection.getBalance(traderB.publicKey));
  console.log(`balances BEFORE: deployer ${sol(balD0)} SOL | A ${sol(balA0)} | B ${sol(balB0)}`);
  if (balD0 < 0.045 * LAMPORTS) {
    console.log("Deployer < 0.045 SOL — dropping to 2 markets per task instruction.");
  }

  const results = { markets: [], trades: [] };
  const baseId = Date.now();
  const nMarkets = balD0 >= 0.045 * LAMPORTS ? 3 : 2;

  // --- Create markets ---
  const marketPks = [];
  for (let i = 0; i < nMarkets; i++) {
    const balD = await withRetry("getBalance deployer", () => connection.getBalance(deployer.publicKey));
    if (balD - EST_CREATE_COST < MIN_DEPLOYER_AFTER) {
      console.log(`STOP creates: deployer ${sol(balD)} - est cost would go below 0.03 SOL. Created ${i} markets.`);
      break;
    }
    const marketId = new anchor.BN(baseId + i * 1000);
    const [marketPk] = marketPda(deployer.publicKey, marketId);
    const tx = await program.methods
      .createMarket(MARKETS[i], new anchor.BN(END_TIME), marketId, new anchor.BN(SEED))
      .accountsPartial({ creator: deployer.publicKey, market: marketPk })
      .transaction();
    const sig = await sendAndConfirmHttp(connection, tx, [deployer], deployer.publicKey);
    console.log(`MARKET ${i + 1} created: ${marketPk.toBase58()} | tx ${sig}`);
    console.log(`  explorer: https://explorer.solana.com/address/${marketPk.toBase58()}?cluster=devnet`);
    marketPks.push(marketPk);
    results.markets.push({ question: MARKETS[i], market: marketPk.toBase58(), tx: sig, marketId: marketId.toString() });
  }

  // --- Trades ---
  for (const [mi, who, side, amountSol] of TRADES) {
    if (mi >= marketPks.length) continue;
    const trader = traders[who];
    const marketPk = marketPks[mi];
    const [pos] = positionPda(marketPk, trader.publicKey);
    const method = side === "yes" ? program.methods.buyYes : program.methods.buyNo;
    const tx = await method(new anchor.BN(amountSol * LAMPORTS))
      .accountsPartial({ trader: trader.publicKey, market: marketPk, position: pos })
      .transaction();
    const sig = await sendAndConfirmHttp(connection, tx, [trader], trader.publicKey);
    console.log(`TRADE buy_${side.toUpperCase()} market ${mi + 1} trader ${who} ${amountSol} SOL: ${sig}`);
    results.trades.push({ kind: `buy_${side}`, market: mi + 1, trader: who, amountSol, tx: sig });
  }

  // --- At least 1 sell: trader A sells half of YES shares on market 1 ---
  {
    const marketPk = marketPks[0];
    const [posA] = positionPda(marketPk, traderA.publicKey);
    const posBefore = await withRetry("fetch position A m1", () => program.account.position.fetch(posA));
    const sellShares = Math.floor(posBefore.yesShares.toNumber() / 2);
    if (sellShares <= 0) throw new Error("A has no YES shares on market 1 to sell — STOP");
    const tx = await program.methods
      .sellYes(new anchor.BN(sellShares))
      .accountsPartial({ trader: traderA.publicKey, market: marketPk, position: posA })
      .transaction();
    const sig = await sendAndConfirmHttp(connection, tx, [traderA], traderA.publicKey);
    console.log(`TRADE sell_yes market 1 trader A ${sellShares} shares: ${sig}`);
    results.trades.push({ kind: "sell_yes", market: 1, trader: "A", shares: sellShares, tx: sig });
  }

  // --- Final verification: every tx finalized + err null ---
  console.log("--- final verification (getSignatureStatuses, search history) ---");
  const allSigs = [...results.markets.map((m) => m.tx), ...results.trades.map((t) => t.tx)];
  let ok = 0;
  for (const sig of allSigs) {
    let st = null;
    for (let attempt = 1; attempt <= 6 && !st; attempt++) {
      st = await pollStatusOnce(connection, sig, true);
      if (!st || st.confirmationStatus !== "finalized") {
        if (attempt < 6) await sleep(5000);
        else if (st && st.confirmationStatus === "confirmed" && !st.err) break;
        else if (!st) continue;
      }
    }
    const status = st ? `${st.confirmationStatus} err=${JSON.stringify(st.err)} slot=${st.slot}` : "NOT FOUND";
    console.log(`  ${sig.slice(0, 16)}… ${status}`);
    if (st && !st.err && (st.confirmationStatus === "finalized" || st.confirmationStatus === "confirmed")) ok++;
  }
  console.log(`verified OK: ${ok}/${allSigs.length}`);

  const balD1 = await withRetry("getBalance deployer", () => connection.getBalance(deployer.publicKey));
  const balA1 = await withRetry("getBalance A", () => connection.getBalance(traderA.publicKey));
  const balB1 = await withRetry("getBalance B", () => connection.getBalance(traderB.publicKey));
  console.log(`balances AFTER: deployer ${sol(balD1)} SOL | A ${sol(balA1)} | B ${sol(balB1)}`);
  console.log(`deployer spent: ${sol(balD0 - balD1)} SOL (markets: ${results.markets.length}, trades: ${results.trades.length})`);
  console.log(`SUMMARY markets=${results.markets.length} trades=${results.trades.length} verified=${ok}/${allSigs.length}`);
  console.log(JSON.stringify(results, null, 2));
  if (results.markets.length < 3 || results.trades.length < 10 || ok !== allSigs.length) {
    console.log("TARGET NOT FULLY MET — see counts above.");
    process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});
