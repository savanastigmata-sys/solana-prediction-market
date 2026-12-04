/**
 * Recover honest demo funds to the deployer (READ the funding math in
 * DEPLOY-STATUS.md before running — this is step 3 of the Pyth wedge).
 *
 * Demo markets run 2 + run 3 (creator = demo wallet, question "Will SOL
 * close above $200 on 9 Dec 2026?", end_time long past, SOL ~$67):
 * the HONEST outcome is NO. The demo wallet holds only NO shares that
 * pay (run2: 5,311,475 NO -> ~0.010623 SOL; run3: 5,311,475 NO ->
 * ~0.010948 SOL). Run 1 is left alone: the demo wallet holds only YES
 * shares there, and resolving YES would be dishonest ($67 < $200).
 * Traction markets (end 9 Dec 16:00 WIB) are NEVER touched here.
 * Suite market is already resolved + claimed; its remainder is locked
 * until close_market after end+7d — not touched.
 *
 * Then: transfer demo wallet balance (minus 0.0001 dust) -> deployer,
 * and trader B -> deployer 0.07 SOL (B keeps ~0.022, needs ~0.0113 for
 * the wedge suite: 2x buy 0.005 + 2x position rent + fees).
 *
 * Transport: REUSED from tests/devnet.ts / traction-2026-12-04.mjs
 * (HTTP polling only, no websocket). Key material is NEVER printed.
 *
 * Run: node recover-funds-2026-12-04.mjs   (from prediction-market/)
 * Log: ~/workspace/solana-hackathon/recover-funds-2026-12-04.log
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
const DEMO_FILE = path.join(os.homedir(), "workspace/solana-hackathon/demo-video/demo-wallet-keypair.json");
const DEPLOYER_PK = new anchor.web3.PublicKey("ifyNCJvaptPoVJ8REVrQu4DqPy16yHs6SpbPVTMLger");

// Demo markets run 2 + run 3 (ended, unresolved, creator = demo wallet).
const RECOVER_MARKETS = [
  { name: "demo_run2", addr: "62FvdCt5JJcJxjse6LMC9sY7cPXNxUjwi83NfQQLudzJ", expectedClaimSol: 0.010623 },
  { name: "demo_run3", addr: "GcV6KD5MtLxdFFndBCDeYfAoy5sCxGHgD5UorTtWCX9C", expectedClaimSol: 0.010948 },
];
const B_TO_DEPLOYER_SOL = 0.07;
// Keep only the tx fee (0.000005 SOL) back: the transfer empties the demo
// wallet to exactly 0 (account reaped). Keeping any dust below the
// rent-exempt minimum (0.00089088 SOL) makes the System Program reject the
// transfer with "insufficient funds for rent".
const DEMO_DUST_SOL = 0.000005;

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
        throw new Error(`tx simulation failed (execution error, NOT a transport failure, not retried): ${emsg.slice(0, 600)}`);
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

function positionPda(market, owner) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    PROGRAM_ID,
  );
}

async function main() {
  const connection = new anchor.web3.Connection(RPC_URL, { commitment: "confirmed" });
  const demo = anchor.web3.Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(DEMO_FILE, "utf8"))),
  );
  const tj = JSON.parse(fs.readFileSync(TRADER_FILE, "utf8"));
  const traderB = anchor.web3.Keypair.fromSecretKey(Uint8Array.from(tj.traderB));
  const traderA = anchor.web3.Keypair.fromSecretKey(Uint8Array.from(tj.traderA));
  console.log(`demo wallet:  ${demo.publicKey.toBase58()}`);
  console.log(`trader B:     ${traderB.publicKey.toBase58()}`);
  console.log(`deployer:     ${DEPLOYER_PK.toBase58()}`);
  if (demo.publicKey.toBase58() !== "6z6NdY9CnZgVPTo3FzQLH31R41L57ky2qeodUPWALPmy")
    throw new Error("demo keypair file is NOT the expected demo wallet — STOP");
  if (traderB.publicKey.toBase58() !== "DzTsWMrrpGNw1p8B2fx2pQzisbMUAw7fxC1BbKo5qp1v")
    throw new Error("traderB mismatch — STOP");

  const provider = new anchor.AnchorProvider(connection, new anchor.Wallet(demo), {
    commitment: "confirmed",
    preflightCommitment: "confirmed",
  });
  const program = new anchor.Program(IDL, provider);
  if (!program.programId.equals(PROGRAM_ID)) throw new Error("IDL program ID mismatch — STOP");

  const balD0 = await withRetry("bal deployer", () => connection.getBalance(DEPLOYER_PK));
  const balDemo0 = await withRetry("bal demo", () => connection.getBalance(demo.publicKey));
  const balB0 = await withRetry("bal B", () => connection.getBalance(traderB.publicKey));
  const balA0 = await withRetry("bal A", () => connection.getBalance(traderA.publicKey));
  console.log(`balances BEFORE: deployer ${sol(balD0)} | demo ${sol(balDemo0)} | A ${sol(balA0)} | B ${sol(balB0)}`);

  const results = { resolves: [], claims: [], transfers: [] };

  // --- 1. Resolve NO + claim on demo run 2 + run 3 ---
  for (const m of RECOVER_MARKETS) {
    const marketPk = new anchor.web3.PublicKey(m.addr);
    const state = await withRetry(`fetch market ${m.name}`, () => program.account.market.fetch(marketPk));
    console.log(`${m.name}: creator=${state.creator.toBase58().slice(0, 8)}… resolved=${state.resolved} end=${state.endTime.toNumber()} now=${Math.floor(Date.now() / 1000)} q="${state.question}"`);
    if (state.resolved) {
      // Idempotent resume: if this market was already resolved NO + claimed
      // in a previous run, the demo's WINNING (NO) shares must be 0 — skip
      // it. (Losing YES shares stay in the position forever; claim only
      // burns the winning side. So check noShares, not both sides.)
      const [posPk0] = positionPda(marketPk, demo.publicKey);
      const pos0 = await withRetry(`fetch position ${m.name}`, () => program.account.position.fetch(posPk0));
      if (state.outcome === false && pos0.noShares.toNumber() === 0) {
        console.log(`  ${m.name} already resolved NO + claimed in a previous run (yesShares ${pos0.yesShares.toNumber()} losing, left) — skipping`);
        continue;
      }
      throw new Error(`${m.name} already resolved but demo still holds winning shares — STOP (unexpected state)`);
    }
    if (!state.creator.equals(demo.publicKey)) throw new Error(`${m.name} creator is NOT the demo wallet — STOP`);
    if (state.endTime.toNumber() > Math.floor(Date.now() / 1000)) throw new Error(`${m.name} has not ended yet — STOP`);
    const [posPk] = positionPda(marketPk, demo.publicKey);
    const pos = await withRetry(`fetch position ${m.name}`, () => program.account.position.fetch(posPk));
    console.log(`  demo position: yesShares=${pos.yesShares.toNumber()} noShares=${pos.noShares.toNumber()} (expected claim if NO ~${m.expectedClaimSol} SOL)`);

    const txR = await program.methods
      .resolveMarket(false)
      .accountsPartial({ creator: demo.publicKey, market: marketPk })
      .transaction();
    const sigR = await sendAndConfirmHttp(connection, txR, [demo], demo.publicKey);
    console.log(`  resolve NO ${m.name}: ${sigR}`);
    results.resolves.push({ market: m.name, tx: sigR });

    const balBefore = await withRetry("bal demo before claim", () => connection.getBalance(demo.publicKey));
    const txC = await program.methods
      .claimWinnings()
      .accountsPartial({ claimer: demo.publicKey, market: marketPk, position: posPk })
      .transaction();
    const sigC = await sendAndConfirmHttp(connection, txC, [demo], demo.publicKey);
    const balAfter = await withRetry("bal demo after claim", () => connection.getBalance(demo.publicKey));
    const got = (balAfter - balBefore) / LAMPORTS;
    console.log(`  claim ${m.name}: ${sigC} | demo ${sol(balBefore)} -> ${sol(balAfter)} (got ${got.toFixed(6)} SOL, expected ~${m.expectedClaimSol})`);
    if (Math.abs(got - m.expectedClaimSol) > 0.001) throw new Error(`${m.name} claim ${got} differs from expected ${m.expectedClaimSol} by >0.001 — STOP and investigate`);
    results.claims.push({ market: m.name, tx: sigC, gotSol: got });
  }

  // --- 2. Demo wallet -> deployer (all minus dust) ---
  {
    const balDemo = await withRetry("bal demo pre-transfer", () => connection.getBalance(demo.publicKey));
    const amount = balDemo - Math.floor(DEMO_DUST_SOL * LAMPORTS);
    if (amount <= 0) throw new Error("demo balance too low to transfer — STOP");
    const tx = new anchor.web3.Transaction().add(
      anchor.web3.SystemProgram.transfer({ fromPubkey: demo.publicKey, toPubkey: DEPLOYER_PK, lamports: amount }),
    );
    const sig = await sendAndConfirmHttp(connection, tx, [demo], demo.publicKey);
    console.log(`transfer demo -> deployer ${(amount / LAMPORTS).toFixed(6)} SOL: ${sig}`);
    results.transfers.push({ kind: "demo->deployer", amountSol: amount / LAMPORTS, tx: sig });
  }

  // --- 3. Trader B -> deployer 0.07 SOL ---
  {
    const balB = await withRetry("bal B pre-transfer", () => connection.getBalance(traderB.publicKey));
    const amount = Math.floor(B_TO_DEPLOYER_SOL * LAMPORTS);
    if (balB - amount < 0.02 * LAMPORTS) throw new Error(`B would fall below 0.02 SOL (${sol(balB)} - 0.07) — STOP`);
    const tx = new anchor.web3.Transaction().add(
      anchor.web3.SystemProgram.transfer({ fromPubkey: traderB.publicKey, toPubkey: DEPLOYER_PK, lamports: amount }),
    );
    const sig = await sendAndConfirmHttp(connection, tx, [traderB], traderB.publicKey);
    console.log(`transfer B -> deployer 0.07 SOL: ${sig}`);
    results.transfers.push({ kind: "B->deployer", amountSol: 0.07, tx: sig });
  }

  // --- Final verification ---
  const allSigs = [...results.resolves.map((r) => r.tx), ...results.claims.map((c) => c.tx), ...results.transfers.map((t) => t.tx)];
  console.log("--- final verification (getSignatureStatuses, search history) ---");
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
    console.log(`  ${sig.slice(0, 16)}… ${st ? `${st.confirmationStatus} err=${JSON.stringify(st.err)} slot=${st.slot}` : "NOT FOUND"}`);
    if (st && !st.err && (st.confirmationStatus === "finalized" || st.confirmationStatus === "confirmed")) ok++;
  }
  console.log(`verified OK: ${ok}/${allSigs.length}`);

  const balD1 = await withRetry("bal deployer", () => connection.getBalance(DEPLOYER_PK));
  const balDemo1 = await withRetry("bal demo", () => connection.getBalance(demo.publicKey));
  const balB1 = await withRetry("bal B", () => connection.getBalance(traderB.publicKey));
  const balA1 = await withRetry("bal A", () => connection.getBalance(traderA.publicKey));
  console.log(`balances AFTER: deployer ${sol(balD1)} SOL | demo ${sol(balDemo1)} | A ${sol(balA1)} | B ${sol(balB1)}`);
  console.log(`deployer gained: ${sol(balD1 - balD0)} SOL`);
  console.log(JSON.stringify(results, null, 2));
  if (ok !== allSigs.length) {
    console.log("NOT ALL TX VERIFIED — see above.");
    process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});
