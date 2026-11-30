/**
 * Devnet end-to-end test — REAL transactions on devnet (no mocks).
 *
 * Prereq: deployer wallet (~/.config/solana/id.json, ANCHOR_WALLET) funded
 * with >= 2 devnet SOL (airdrop), program deployed to devnet.
 * Run:  ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
 *       ANCHOR_WALLET=~/.config/solana/id.json \
 *       npx ts-mocha -p ./tsconfig.json -t 1000000 tests/devnet.ts
 *
 * Flow: create market (seed 0.1 SOL) -> trader A buys YES 0.05 -> trader B
 * buys NO 0.03 -> trader A sells half YES -> wait for end -> creator resolves
 * YES -> trader A claims -> print signatures + balances. Exits non-zero on
 * any failed assertion.
 */
import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PredictionMarket } from "../target/types/prediction_market";
import { assert } from "chai";

const LAMPORTS = anchor.web3.LAMPORTS_PER_SOL;
const program = anchor.workspace.PredictionMarket as Program<PredictionMarket>;

function marketPda(creator: anchor.web3.PublicKey, marketId: anchor.BN) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("market"), creator.toBuffer(), marketId.toArrayLike(Buffer, "le", 8)],
    program.programId
  );
}
function positionPda(market: anchor.web3.PublicKey, owner: anchor.web3.PublicKey) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    program.programId
  );
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("devnet e2e (real transactions)", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;
  const creator = (provider.wallet as anchor.Wallet).payer;

  const traderA = anchor.web3.Keypair.generate();
  const traderB = anchor.web3.Keypair.generate();
  const marketId = new anchor.BN(Date.now());
  const [marketPk] = marketPda(creator.publicKey, marketId);

  it("funds traders from the deployer wallet", async () => {
    for (const t of [traderA, traderB]) {
      const tx = new anchor.web3.Transaction().add(
        anchor.web3.SystemProgram.transfer({
          fromPubkey: creator.publicKey,
          toPubkey: t.publicKey,
          lamports: 0.5 * LAMPORTS,
        })
      );
      const sig = await provider.sendAndConfirm(tx);
      console.log(`  funded ${t.publicKey.toBase58().slice(0, 8)}…: ${sig}`);
    }
  });

  it("creates a market on devnet", async () => {
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 90);
    const sig = await program.methods
      .createMarket("DEVNET TEST: Will the demo work?", endTime, marketId, new anchor.BN(0.1 * LAMPORTS))
      .accountsPartial({ creator: creator.publicKey, market: marketPk })
      .signers([creator])
      .rpc();
    console.log(`  create_market: ${sig}`);
    console.log(`  market: ${marketPk.toBase58()}`);
    const m = await program.account.market.fetch(marketPk);
    assert.equal(m.collateral.toNumber(), 0.1 * LAMPORTS);
    assert.equal(m.yesReserve.toNumber(), 0.05 * LAMPORTS);
  });

  it("trader A buys YES, trader B buys NO, A sells half", async () => {
    const [posA] = positionPda(marketPk, traderA.publicKey);
    const sig1 = await program.methods
      .buyYes(new anchor.BN(0.05 * LAMPORTS))
      .accountsPartial({ trader: traderA.publicKey, market: marketPk, position: posA })
      .signers([traderA])
      .rpc();
    console.log(`  buy_yes A (0.05 SOL): ${sig1}`);

    const [posB] = positionPda(marketPk, traderB.publicKey);
    const sig2 = await program.methods
      .buyNo(new anchor.BN(0.03 * LAMPORTS))
      .accountsPartial({ trader: traderB.publicKey, market: marketPk, position: posB })
      .signers([traderB])
      .rpc();
    console.log(`  buy_no B (0.03 SOL): ${sig2}`);

    const m = await program.account.market.fetch(marketPk);
    const priceYes = m.noReserve.toNumber() / (m.yesReserve.toNumber() + m.noReserve.toNumber());
    console.log(`  YES price now: ${(priceYes * 100).toFixed(1)}% (was 50.0%)`);
    assert.isAbove(priceYes, 0.5, "YES price must rise after YES buys");

    const posABefore = await program.account.position.fetch(posA);
    const sellShares = Math.floor(posABefore.yesShares.toNumber() / 2);
    const sig3 = await program.methods
      .sellYes(new anchor.BN(sellShares))
      .accountsPartial({ trader: traderA.publicKey, market: marketPk, position: posA })
      .signers([traderA])
      .rpc();
    console.log(`  sell_yes A (${sellShares} shares): ${sig3}`);
    const posAAfter = await program.account.position.fetch(posA);
    assert.equal(posAAfter.yesShares.toNumber(), posABefore.yesShares.toNumber() - sellShares);
  });

  it("resolves YES and trader A claims winnings", async () => {
    console.log("  waiting ~95s for market end…");
    await sleep(95_000);
    const sigR = await program.methods
      .resolveMarket(true)
      .accountsPartial({ creator: creator.publicKey, market: marketPk })
      .signers([creator])
      .rpc();
    console.log(`  resolve YES: ${sigR}`);

    const [posA] = positionPda(marketPk, traderA.publicKey);
    const balBefore = await connection.getBalance(traderA.publicKey);
    const sigC = await program.methods
      .claimWinnings()
      .accountsPartial({ claimer: traderA.publicKey, market: marketPk, position: posA })
      .signers([traderA])
      .rpc();
    const balAfter = await connection.getBalance(traderA.publicKey);
    console.log(`  claim A: ${sigC}`);
    console.log(`  A balance: ${balBefore / LAMPORTS} -> ${balAfter / LAMPORTS} SOL`);
    assert.isAbove(balAfter, balBefore, "winner must be paid");
  });

  it("prints the explorer links", async () => {
    console.log(`  Explorer: https://explorer.solana.com/address/${marketPk.toBase58()}?cluster=devnet`);
    console.log(`  Program:  https://explorer.solana.com/address/${program.programId.toBase58()}?cluster=devnet`);
  });
});
