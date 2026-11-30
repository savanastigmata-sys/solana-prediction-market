import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PredictionMarket } from "../target/types/prediction_market";
import { assert } from "chai";

const LAMPORTS = anchor.web3.LAMPORTS_PER_SOL;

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

const program = anchor.workspace.PredictionMarket as Program<PredictionMarket>;

describe("prediction-market", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const connection = provider.connection;

  const creator = anchor.web3.Keypair.generate();
  const trader = anchor.web3.Keypair.generate();
  const trader2 = anchor.web3.Keypair.generate();

  const marketId = new anchor.BN(1);
  const [marketPk] = marketPda(creator.publicKey, marketId);
  const [traderPosPk] = positionPda(marketPk, trader.publicKey);

  const SEED = 1 * LAMPORTS; // 1 SOL seed

  before(async () => {
    for (const kp of [creator, trader, trader2]) {
      const sig = await connection.requestAirdrop(kp.publicKey, 10 * LAMPORTS);
      await connection.confirmTransaction(sig);
    }
  });

  it("creates a market with equal YES/NO reserves", async () => {
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 3600);
    await program.methods
      .createMarket("Will SOL hit $300 by Friday?", endTime, marketId, new anchor.BN(SEED))
      .accountsPartial({ creator: creator.publicKey, market: marketPk })
      .signers([creator])
      .rpc();

    const m = await program.account.market.fetch(marketPk);
    assert.equal(m.creator.toBase58(), creator.publicKey.toBase58());
    assert.equal(m.question, "Will SOL hit $300 by Friday?");
    assert.equal(m.yesReserve.toNumber(), SEED / 2);
    assert.equal(m.noReserve.toNumber(), SEED / 2);
    assert.equal(m.collateral.toNumber(), SEED);
    assert.isFalse(m.resolved);
  });

  it("rejects empty question and tiny seed", async () => {
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 3600);
    const badId = new anchor.BN(99);
    const [badPk] = marketPda(creator.publicKey, badId);
    try {
      await program.methods
        .createMarket("", endTime, badId, new anchor.BN(SEED))
        .accountsPartial({ creator: creator.publicKey, market: badPk })
        .signers([creator])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "InvalidQuestion");
    }
    const badId2 = new anchor.BN(98);
    const [badPk2] = marketPda(creator.publicKey, badId2);
    try {
      await program.methods
        .createMarket("ok?", endTime, badId2, new anchor.BN(1_000))
        .accountsPartial({ creator: creator.publicKey, market: badPk2 })
        .signers([creator])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "SeedTooSmall");
    }
  });

  it("buys YES shares at the CPMM price", async () => {
    // shares = yes * amount / (no + amount) = 500M * 50M / 550M = 45,454,545
    const amount = 50_000_000;
    await program.methods
      .buyYes(new anchor.BN(amount))
      .accountsPartial({ trader: trader.publicKey, market: marketPk, position: traderPosPk })
      .signers([trader])
      .rpc();

    const m = await program.account.market.fetch(marketPk);
    const p = await program.account.position.fetch(traderPosPk);
    assert.equal(p.yesShares.toNumber(), 45_454_545);
    assert.equal(m.yesReserve.toNumber(), 500_000_000 - 45_454_545);
    assert.equal(m.noReserve.toNumber(), 550_000_000);
    assert.equal(m.collateral.toNumber(), SEED + amount);
    assert.equal(m.totalYesShares.toNumber(), 45_454_545);
  });

  it("price of YES rises after a YES buy", async () => {
    const before = await program.account.market.fetch(marketPk);
    const priceBefore = before.noReserve.toNumber() / (before.yesReserve.toNumber() + before.noReserve.toNumber());
    await program.methods
      .buyYes(new anchor.BN(50_000_000))
      .accountsPartial({ trader: trader2.publicKey, market: marketPk, position: positionPda(marketPk, trader2.publicKey)[0] })
      .signers([trader2])
      .rpc();
    const after = await program.account.market.fetch(marketPk);
    const priceAfter = after.noReserve.toNumber() / (after.yesReserve.toNumber() + after.noReserve.toNumber());
    assert.isAbove(priceAfter, priceBefore, "YES price should rise after buying YES");
    assert.isAbove(priceAfter, 0.5);
  });

  it("buys NO shares", async () => {
    const [pos2] = positionPda(marketPk, trader2.publicKey);
    await program.methods
      .buyNo(new anchor.BN(20_000_000))
      .accountsPartial({ trader: trader2.publicKey, market: marketPk, position: pos2 })
      .signers([trader2])
      .rpc();
    const p = await program.account.position.fetch(pos2);
    assert.isAbove(p.noShares.toNumber(), 0);
  });

  it("sells YES shares back for lamports", async () => {
    const pBefore = await program.account.position.fetch(traderPosPk);
    const balBefore = await connection.getBalance(trader.publicKey);
    const sharesToSell = Math.floor(pBefore.yesShares.toNumber() / 2);
    await program.methods
      .sellYes(new anchor.BN(sharesToSell))
      .accountsPartial({ trader: trader.publicKey, market: marketPk, position: traderPosPk })
      .signers([trader])
      .rpc();
    const pAfter = await program.account.position.fetch(traderPosPk);
    const balAfter = await connection.getBalance(trader.publicKey);
    assert.equal(pAfter.yesShares.toNumber(), pBefore.yesShares.toNumber() - sharesToSell);
    assert.isAbove(balAfter, balBefore, "seller should receive lamports (minus tx fee)");
  });

  it("rejects selling more shares than held", async () => {
    try {
      await program.methods
        .sellYes(new anchor.BN(1_000_000_000_000))
        .accountsPartial({ trader: trader.publicKey, market: marketPk, position: traderPosPk })
        .signers([trader])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "InsufficientShares");
    }
  });

  it("rejects resolve before end time", async () => {
    try {
      await program.methods
        .resolveMarket(true)
        .accountsPartial({ creator: creator.publicKey, market: marketPk })
        .signers([creator])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "MarketNotEnded");
    }
  });

  it("resolves and pays out winners (short-lived market)", async () => {
    // Separate market that ends in ~3 seconds.
    const shortId = new anchor.BN(2);
    const [shortPk] = marketPda(creator.publicKey, shortId);
    const endTime = new anchor.BN(Math.floor(Date.now() / 1000) + 3);
    await program.methods
      .createMarket("Short test market?", endTime, shortId, new anchor.BN(SEED))
      .accountsPartial({ creator: creator.publicKey, market: shortPk })
      .signers([creator])
      .rpc();

    const [posPk] = positionPda(shortPk, trader.publicKey);
    await program.methods
      .buyYes(new anchor.BN(100_000_000))
      .accountsPartial({ trader: trader.publicKey, market: shortPk, position: posPk })
      .signers([trader])
      .rpc();

    // Wait for the market to end.
    await new Promise((r) => setTimeout(r, 4000));

    await program.methods
      .resolveMarket(true)
      .accountsPartial({ creator: creator.publicKey, market: shortPk })
      .signers([creator])
      .rpc();

    const balBefore = await connection.getBalance(trader.publicKey);
    await program.methods
      .claimWinnings()
      .accountsPartial({ claimer: trader.publicKey, market: shortPk, position: posPk })
      .signers([trader])
      .rpc();
    const balAfter = await connection.getBalance(trader.publicKey);
    assert.isAbove(balAfter, balBefore, "winner should be paid");

    const p = await program.account.position.fetch(posPk);
    assert.equal(p.yesShares.toNumber(), 0, "winning shares burned on claim");

    // Second claim must fail (no shares left).
    try {
      await program.methods
        .claimWinnings()
        .accountsPartial({ claimer: trader.publicKey, market: shortPk, position: posPk })
        .signers([trader])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "NoWinningShares");
    }
  });

  it("rejects close before the 7-day grace period", async () => {
    const shortId = new anchor.BN(2);
    const [shortPk] = marketPda(creator.publicKey, shortId);
    try {
      await program.methods
        .closeMarket()
        .accountsPartial({ creator: creator.publicKey, market: shortPk })
        .signers([creator])
        .rpc();
      assert.fail("should have thrown");
    } catch (e) {
      assert.include(e.toString(), "CloseTooEarly");
    }
  });
});
