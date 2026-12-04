/**
 * Write the .so into the existing upgrade buffer, one chunk at a time,
 * with the PROVEN transport from tests/devnet.ts (plain HTTPS +
 * sendRawTransaction + polling). The solana CLI's `program deploy`
 * write loop failed twice (4 Des 2026 ~12:0x WIB) with
 * "Data writes to account failed: Max retries exceeded" — it fires
 * writes too fast and the devnet RPC throttles the sends (attempt 2
 * spent 0 SOL: every send was rejected before landing). This script
 * sends ONE chunk per transaction, sequentially, with the same
 * retry/poll logic the suite uses — slow (~12 min for 265 chunks) but
 * reliable. It only writes chunks whose bytes differ from the .so
 * (resume-safe: re-running skips already-correct ranges).
 *
 * Buffer: AWouzWN4VH4DmqeanHQmNwdWYrinKrCh4aQwm9xvT96c
 * (target/deploy/upgrade-buffer-wedge.json), authority = deployer.
 * Program: DtrcRLm3g9HYwoGgaE68xMFXRdzKx3yXj2mQYu94PPnb (new id).
 * After this finishes, run `solana program deploy --buffer ...` — with
 * the buffer complete it skips the write loop and only finalizes.
 *
 * Keys: deployer from ~/.config/solana/id.json (same pattern as the
 * suite/traction/recovery scripts). Key material is NEVER printed.
 *
 * Run: node write-buffer-2026-12-04.mjs   (from prediction-market/)
 * Log: ~/workspace/solana-hackathon/write-buffer-2026-12-04.log
 */
import anchor from "@coral-xyz/anchor";
import { createHash } from "node:crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAMPORTS = anchor.web3.LAMPORTS_PER_SOL;
const RPC_URL = "https://api.devnet.solana.com";
const BPF_LOADER_UPGRADEABLE = new anchor.web3.PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const BUFFER_PK = new anchor.web3.PublicKey("AWouzWN4VH4DmqeanHQmNwdWYrinKrCh4aQwm9xvT96c");
const SO_PATH = path.join(__dirname, "target/deploy/prediction_market.so");
const DEPLOYER_FILE = path.join(os.homedir(), ".config/solana/id.json");
// Buffer account layout: 4-byte enum discriminant (Buffer=1) + 1-byte
// Option discriminant (Some=1) + 32-byte authority = 37-byte header,
// then the program data.
const BUFFER_HEADER_LEN = 37;
const CHUNK_SIZE = 900; // 900 + 16 header + tx overhead stays < 1232 bytes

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
      const st = await pollStatusOnce(connection, sig, true);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
        if (st.err) throw new Error(`tx ${sig} failed on-chain: ${JSON.stringify(st.err)}`);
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

async function main() {
  const connection = new anchor.web3.Connection(RPC_URL, { commitment: "confirmed" });
  const deployer = anchor.web3.Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(DEPLOYER_FILE, "utf8"))),
  );
  const so = fs.readFileSync(SO_PATH);
  console.log(`deployer: ${deployer.publicKey.toBase58()}`);
  console.log(`.so: ${so.length} bytes, sha256 ${createHash("sha256").update(so).digest("hex").slice(0, 16)}…`);

  // Verify buffer exists, is the right size, and its authority is us.
  const bufAcc = await withRetry("getAccountInfo buffer", () => connection.getAccountInfo(BUFFER_PK));
  if (!bufAcc) throw new Error("buffer account missing — STOP");
  if (bufAcc.data.length !== BUFFER_HEADER_LEN + so.length)
    throw new Error(`buffer length ${bufAcc.data.length} != ${BUFFER_HEADER_LEN + so.length} — STOP`);
  const authority = new anchor.web3.PublicKey(bufAcc.data.subarray(5, 37));
  console.log(`buffer authority: ${authority.toBase58()}`);
  if (!authority.equals(deployer.publicKey)) throw new Error("buffer authority is NOT the deployer — STOP");

  // Find chunks that differ (compare full buffer each pass; cheap: 265KB).
  const chunks = [];
  for (let off = 0; off < so.length; off += CHUNK_SIZE) {
    const end = Math.min(off + CHUNK_SIZE, so.length);
    let differs = false;
    for (let i = off; i < end; i++) {
      if (bufAcc.data[BUFFER_HEADER_LEN + i] !== so[i]) { differs = true; break; }
    }
    if (differs) chunks.push([off, end]);
  }
  console.log(`chunks to write: ${chunks.length} / ${Math.ceil(so.length / CHUNK_SIZE)} (the rest already match)`);
  if (chunks.length === 0) {
    console.log("BUFFER ALREADY COMPLETE — nothing to write.");
    return;
  }

  const bal0 = await withRetry("bal deployer", () => connection.getBalance(deployer.publicKey));
  console.log(`deployer balance before: ${sol(bal0)} SOL`);
  const t0 = Date.now();
  let written = 0;
  for (const [off, end] of chunks) {
    // Write data is BINCODE-serialized (not borsh): variant u32 LE (1) +
    // offset u32 LE + bytes as Vec<u8> (u64 LE length prefix + bytes).
    // The missing 8-byte length prefix was the previous failure.
    const chunk = so.subarray(off, end);
    const data = Buffer.alloc(16 + chunk.length);
    data.writeUInt32LE(1, 0); // Write variant
    data.writeUInt32LE(off, 4); // offset
    data.writeBigUInt64LE(BigInt(chunk.length), 8); // Vec<u8> length
    chunk.copy(data, 16);
    const ix = new anchor.web3.TransactionInstruction({
      keys: [
        { pubkey: BUFFER_PK, isSigner: false, isWritable: true },
        { pubkey: deployer.publicKey, isSigner: true, isWritable: false },
      ],
      programId: BPF_LOADER_UPGRADEABLE,
      data,
    });
    const tx = new anchor.web3.Transaction().add(ix);
    const sig = await sendAndConfirmHttp(connection, tx, [deployer], deployer.publicKey);
    written++;
    if (written % 25 === 0 || written === chunks.length) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`  ${written}/${chunks.length} chunks written (offset ${off}, ${elapsed}s elapsed, last ${sig.slice(0, 12)}…)`);
    }
  }

  // Final verification: re-fetch the buffer and compare byte-for-byte.
  const bufAfter = await withRetry("getAccountInfo buffer (verify)", () => connection.getAccountInfo(BUFFER_PK));
  let mismatches = 0;
  let firstMismatch = -1;
  for (let i = 0; i < so.length; i++) {
    if (bufAfter.data[BUFFER_HEADER_LEN + i] !== so[i]) {
      mismatches++;
      if (firstMismatch < 0) firstMismatch = i;
    }
  }
  const bal1 = await withRetry("bal deployer", () => connection.getBalance(deployer.publicKey));
  console.log(`wrote ${written} chunks in ${((Date.now() - t0) / 1000).toFixed(0)}s; deployer ${sol(bal0)} -> ${sol(bal1)} SOL (spent ${sol(bal0 - bal1)})`);
  console.log(`verification: mismatches=${mismatches} firstMismatch=${firstMismatch}`);
  if (mismatches !== 0) {
    console.log("BUFFER NOT COMPLETE — re-run this script (it resumes from the differing chunks).");
    process.exitCode = 2;
  } else {
    console.log("BUFFER COMPLETE — ready for `solana program deploy --buffer ...` (finalize only).");
  }
}

main().catch((e) => {
  console.error("FATAL:", e?.message ?? e);
  process.exit(1);
});
