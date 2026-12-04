import { AnchorProvider, BN, Program } from "@coral-xyz/anchor";
import { Connection, PublicKey, clusterApiUrl } from "@solana/web3.js";
import idl from "../idl/prediction_market.json";
import type { PredictionMarket } from "../idl/prediction_market";

export const PROGRAM_ID = new PublicKey("DtrcRLm3g9HYwoGgaE68xMFXRdzKx3yXj2mQYu94PPnb");
export const RPC_URL = clusterApiUrl("devnet");
export const LAMPORTS_PER_SOL = 1_000_000_000;

export type MarketAccount = {
  publicKey: PublicKey;
  account: {
    creator: PublicKey;
    question: string;
    endTime: BN;
    resolved: boolean;
    outcome: boolean;
    yesReserve: BN;
    noReserve: BN;
    totalYesShares: BN;
    totalNoShares: BN;
    collateral: BN;
    marketId: BN;
    bump: number;
  };
};

export type PositionAccount = {
  yesShares: BN;
  noShares: BN;
};

export function getProgram(provider: AnchorProvider): Program<PredictionMarket> {
  return new Program<PredictionMarket>(idl as PredictionMarket, provider);
}

export function getConnection(): Connection {
  return new Connection(RPC_URL, "confirmed");
}

export function marketPda(creator: PublicKey, marketId: BN): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("market"), creator.toBuffer(), marketId.toArrayLike(Buffer, "le", 8)],
    PROGRAM_ID
  );
}

export function positionPda(market: PublicKey, owner: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("position"), market.toBuffer(), owner.toBuffer()],
    PROGRAM_ID
  );
}

/** Spot price of YES in [0,1]: no / (yes + no). */
export function priceYes(m: MarketAccount["account"]): number {
  const y = m.yesReserve.toNumber();
  const n = m.noReserve.toNumber();
  if (y + n === 0) return 0.5;
  return n / (y + n);
}

export function priceNo(m: MarketAccount["account"]): number {
  return 1 - priceYes(m);
}

export function lamportsToSol(n: number | BN): number {
  const v = typeof n === "number" ? n : n.toNumber();
  return v / LAMPORTS_PER_SOL;
}

export function solToLamports(sol: number): number {
  return Math.round(sol * LAMPORTS_PER_SOL);
}

export async function fetchMarkets(program: Program<PredictionMarket>): Promise<MarketAccount[]> {
  const all = await program.account.market.all();
  return (all as MarketAccount[]).sort(
    (a, b) => b.account.endTime.toNumber() - a.account.endTime.toNumber()
  );
}

export async function fetchPosition(
  program: Program<PredictionMarket>,
  market: PublicKey,
  owner: PublicKey
): Promise<PositionAccount | null> {
  const [pda] = positionPda(market, owner);
  try {
    const pos = await program.account.position.fetchNullable(pda);
    return pos as PositionAccount | null;
  } catch {
    return null;
  }
}
