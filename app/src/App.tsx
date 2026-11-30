import { useCallback, useEffect, useMemo, useState } from "react";
import { AnchorProvider, BN } from "@coral-xyz/anchor";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { WalletModalProvider, WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { PublicKey } from "@solana/web3.js";
import "@solana/wallet-adapter-react-ui/styles.css";
import {
  RPC_URL,
  fetchMarkets,
  fetchPosition,
  getProgram,
  lamportsToSol,
  marketPda,
  positionPda,
  priceNo,
  priceYes,
  solToLamports,
  type MarketAccount,
  type PositionAccount,
} from "./lib/program";

const wallets = [new PhantomWalletAdapter()];

const card: React.CSSProperties = {
  border: "1px solid #26304a",
  borderRadius: 12,
  padding: 16,
  marginBottom: 16,
  background: "#121829",
};
const btn: React.CSSProperties = {
  padding: "8px 14px",
  borderRadius: 8,
  border: "none",
  cursor: "pointer",
  fontWeight: 600,
  marginRight: 8,
  marginTop: 8,
};
const input: React.CSSProperties = {
  width: "100%",
  padding: 10,
  borderRadius: 8,
  border: "1px solid #26304a",
  background: "#0b0f1a",
  color: "#e6e9f0",
  marginBottom: 8,
  boxSizing: "border-box",
};

function PriceBar({ yes }: { yes: number }) {
  return (
    <div style={{ display: "flex", height: 22, borderRadius: 6, overflow: "hidden", margin: "10px 0" }}>
      <div style={{ width: `${yes * 100}%`, background: "#22c55e", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: "#04120a" }}>
        YES {(yes * 100).toFixed(1)}%
      </div>
      <div style={{ flex: 1, background: "#ef4444", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, color: "#1f0505" }}>
        NO {((1 - yes) * 100).toFixed(1)}%
      </div>
    </div>
  );
}

function MarketCard({ m, refresh }: { m: MarketAccount; refresh: () => void }) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [amount, setAmount] = useState("0.05");
  const [sellShares, setSellShares] = useState("");
  const [pos, setPos] = useState<PositionAccount | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");

  const a = m.account;
  const yes = priceYes(a);
  const no = priceNo(a);
  const ended = Date.now() / 1000 >= a.endTime.toNumber();
  const isCreator = publicKey?.equals(a.creator) ?? false;

  const loadPos = useCallback(async () => {
    if (!publicKey) return;
    const provider = new AnchorProvider(connection, { publicKey } as never, {});
    const program = getProgram(provider);
    setPos(await fetchPosition(program, m.publicKey, publicKey));
  }, [connection, m.publicKey, publicKey]);

  useEffect(() => {
    loadPos();
  }, [loadPos]);

  async function run(label: string, fn: (program: ReturnType<typeof getProgram>) => Promise<import("@solana/web3.js").Transaction>) {
    if (!publicKey) return;
    setBusy(label);
    setMsg("");
    try {
      const provider = new AnchorProvider(connection, { publicKey, signTransaction: async (tx) => tx, signAllTransactions: async (txs) => txs } as never, {});
      const program = getProgram(provider);
      const tx = await fn(program);
      const sig = await sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");
      setMsg(`OK — ${sig.slice(0, 12)}…`);
      await loadPos();
      refresh();
    } catch (e) {
      setMsg(`Gagal: ${e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200)}`);
    } finally {
      setBusy("");
    }
  }

  const buy = (isYes: boolean) => () =>
    run(isYes ? "buyYes" : "buyNo", async (program) => {
      const [posPda] = positionPda(m.publicKey, publicKey!);
      const ix = await (isYes ? program.methods.buyYes(new BN(solToLamports(parseFloat(amount)))) : program.methods.buyNo(new BN(solToLamports(parseFloat(amount)))))
        .accountsPartial({ trader: publicKey!, market: m.publicKey, position: posPda })
        .instruction();
      return new (await import("@solana/web3.js")).Transaction().add(ix);
    });

  const sell = (isYes: boolean) => () =>
    run(isYes ? "sellYes" : "sellNo", async (program) => {
      const [posPda] = positionPda(m.publicKey, publicKey!);
      const ix = await (isYes ? program.methods.sellYes(new BN(parseInt(sellShares))) : program.methods.sellNo(new BN(parseInt(sellShares))))
        .accountsPartial({ trader: publicKey!, market: m.publicKey, position: posPda })
        .instruction();
      return new (await import("@solana/web3.js")).Transaction().add(ix);
    });

  const resolve = (outcome: boolean) => () =>
    run("resolve", async (program) => {
      const ix = await program.methods
        .resolveMarket(outcome)
        .accountsPartial({ creator: publicKey!, market: m.publicKey })
        .instruction();
      return new (await import("@solana/web3.js")).Transaction().add(ix);
    });

  const claim = () =>
    run("claim", async (program) => {
      const [posPda] = positionPda(m.publicKey, publicKey!);
      const ix = await program.methods
        .claimWinnings()
        .accountsPartial({ claimer: publicKey!, market: m.publicKey, position: posPda })
        .instruction();
      return new (await import("@solana/web3.js")).Transaction().add(ix);
    });

  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
        <h3 style={{ margin: 0 }}>{a.question}</h3>
        <span style={{ fontSize: 12, color: a.resolved ? "#fbbf24" : ended ? "#f87171" : "#4ade80", whiteSpace: "nowrap" }}>
          {a.resolved ? `RESOLVED → ${a.outcome ? "YES" : "NO"}` : ended ? "ENDED — menunggu resolve" : `buka s/d ${new Date(a.endTime.toNumber() * 1000).toLocaleString("id-ID")}`}
        </span>
      </div>
      <PriceBar yes={yes} />
      <div style={{ fontSize: 13, color: "#9aa5bd" }}>
        Pool: {lamportsToSol(a.collateral).toFixed(4)} SOL · YES reserve {lamportsToSol(a.yesReserve).toFixed(2)} · NO reserve {lamportsToSol(a.noReserve).toFixed(2)} ·
        Creator {a.creator.toBase58().slice(0, 6)}…{a.creator.toBase58().slice(-4)}
      </div>

      {publicKey && !a.resolved && !ended && (
        <div style={{ marginTop: 12 }}>
          <input style={{ ...input, width: 160 }} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Jumlah (SOL)" />
          <button style={{ ...btn, background: "#22c55e", color: "#04120a" }} disabled={!!busy} onClick={buy(true)}>
            {busy === "buyYes" ? "…" : `Beli YES @ ${(yes * 100).toFixed(1)}%`}
          </button>
          <button style={{ ...btn, background: "#ef4444", color: "#fff" }} disabled={!!busy} onClick={buy(false)}>
            {busy === "buyNo" ? "…" : `Beli NO @ ${(no * 100).toFixed(1)}%`}
          </button>
        </div>
      )}

      {publicKey && pos && (pos.yesShares.toNumber() > 0 || pos.noShares.toNumber() > 0) && (
        <div style={{ marginTop: 12, fontSize: 14 }}>
          <b>Posisi saya:</b> {pos.yesShares.toNumber().toLocaleString()} YES · {pos.noShares.toNumber().toLocaleString()} NO
          {!a.resolved && !ended && (
            <div style={{ marginTop: 8 }}>
              <input style={{ ...input, width: 160 }} value={sellShares} onChange={(e) => setSellShares(e.target.value)} placeholder="Jual berapa share" />
              <button style={{ ...btn, background: "#334155", color: "#fff" }} disabled={!!busy} onClick={sell(true)}>Jual YES</button>
              <button style={{ ...btn, background: "#334155", color: "#fff" }} disabled={!!busy} onClick={sell(false)}>Jual NO</button>
            </div>
          )}
          {a.resolved && (
            <div style={{ marginTop: 8 }}>
              <button style={{ ...btn, background: "#fbbf24", color: "#1a1200" }} disabled={!!busy} onClick={claim}>
                {busy === "claim" ? "…" : "Klaim kemenangan"}
              </button>
            </div>
          )}
        </div>
      )}

      {publicKey && isCreator && !a.resolved && ended && (
        <div style={{ marginTop: 12 }}>
          <span style={{ fontSize: 13, marginRight: 8 }}>Resolve sebagai creator:</span>
          <button style={{ ...btn, background: "#22c55e", color: "#04120a" }} disabled={!!busy} onClick={resolve(true)}>YES menang</button>
          <button style={{ ...btn, background: "#ef4444", color: "#fff" }} disabled={!!busy} onClick={resolve(false)}>NO menang</button>
        </div>
      )}
      {msg && <div style={{ marginTop: 8, fontSize: 13, color: msg.startsWith("OK") ? "#4ade80" : "#f87171" }}>{msg}</div>}
    </div>
  );
}

function MarketApp() {
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();
  const [markets, setMarkets] = useState<MarketAccount[]>([]);
  const [q, setQ] = useState("");
  const [end, setEnd] = useState("");
  const [seed, setSeed] = useState("0.1");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  const refresh = useCallback(async () => {
    const provider = new AnchorProvider(connection, { publicKey: PublicKey.default } as never, {});
    const program = getProgram(provider);
    setMarkets(await fetchMarkets(program));
  }, [connection]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15000);
    return () => clearInterval(t);
  }, [refresh]);

  async function createMarket() {
    if (!publicKey || !q.trim() || !end) return;
    setBusy(true);
    setMsg("");
    try {
      const provider = new AnchorProvider(connection, { publicKey, signTransaction: async (tx) => tx, signAllTransactions: async (txs) => txs } as never, {});
      const program = getProgram(provider);
      const marketId = new BN(Date.now());
      const [marketPk] = marketPda(publicKey, marketId);
      const endTime = new BN(Math.floor(new Date(end).getTime() / 1000));
      const ix = await program.methods
        .createMarket(q.trim(), endTime, marketId, new BN(solToLamports(parseFloat(seed))))
        .accountsPartial({ creator: publicKey, market: marketPk })
        .instruction();
      const tx = new (await import("@solana/web3.js")).Transaction().add(ix);
      const sig = await sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");
      setMsg(`Market dibuat — ${sig.slice(0, 12)}…`);
      setQ("");
      await refresh();
    } catch (e) {
      setMsg(`Gagal: ${e instanceof Error ? e.message.slice(0, 200) : String(e).slice(0, 200)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: 20 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <h1 style={{ margin: 0, fontSize: 26 }}>Prediksi <span style={{ color: "#4ade80" }}>· devnet</span></h1>
        <WalletMultiButton />
      </header>
      <p style={{ color: "#9aa5bd", fontSize: 14, marginTop: 0 }}>
        Pasar prediksi AMM biner di Solana devnet — harga YES/NO bergerak dari trading (constant-product).
        Program: <code>5Co3AqS1…UxFAY</code> · Hanya devnet SOL, bukan uang beneran.
      </p>

      <div style={card}>
        <h3 style={{ marginTop: 0 }}>Buat market baru</h3>
        <input style={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pertanyaan, mis. Apakah BTC tembus $150k sebelum 31 Des?" maxLength={200} />
        <div style={{ display: "flex", gap: 8 }}>
          <input style={input} type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
          <input style={{ ...input, width: 130 }} value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="Seed (SOL)" />
        </div>
        <button style={{ ...btn, background: "#4ade80", color: "#04120a" }} disabled={!publicKey || busy} onClick={createMarket}>
          {publicKey ? (busy ? "…" : "Buat market (seed jadi likuiditas)") : "Connect wallet dulu"}
        </button>
        {msg && <div style={{ marginTop: 8, fontSize: 13, color: msg.startsWith("Market dibuat") || msg.startsWith("OK") ? "#4ade80" : "#f87171" }}>{msg}</div>}
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ margin: "8px 0" }}>Market ({markets.length})</h2>
        <button style={{ ...btn, background: "#1e293b", color: "#fff" }} onClick={refresh}>Refresh</button>
      </div>
      {markets.length === 0 && <p style={{ color: "#9aa5bd" }}>Belum ada market. Buat yang pertama di atas.</p>}
      {markets.map((m) => (
        <MarketCard key={m.publicKey.toBase58()} m={m} refresh={refresh} />
      ))}
      <footer style={{ color: "#64748b", fontSize: 12, marginTop: 24 }}>
        Solana Perps &amp; Prediction Markets Hackathon 2026 · Track Prediction Markets · Devnet only · Klaim kemenangan dalam 7 hari setelah resolve.
      </footer>
    </div>
  );
}

export default function App() {
  const endpoint = useMemo(() => RPC_URL, []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <MarketApp />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
