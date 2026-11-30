# Solana Perps & Prediction Markets Hackathon — Konsep Build

**Event:** 1–5 Des 2026, $101.000, 2 track (Perps + Prediction Markets), hackathons.solana.com.
**Track kita:** Prediction Markets (kekuatan kita: Evidence Mining + FirstPrint + Polymarket — riset peristiwa + pasar prediksi).
**Pendaftaran:** masih menunggu kartu sign-in Google REXT (browser task berjalan). Build jalan paralel — registrasi TIDAK memblokir build.

## Produk: Pasar Prediksi AMM biner di devnet

Yang paling sederhana yang end-to-end JALAN (bukan mock):

**On-chain (Anchor, devnet):**
- Buat market: pertanyaan + waktu berakhir.
- AMM constant-product untuk share YES/NO (harga bergerak dari trading, bukan angka hardcode).
- Beli/jual share pakai devnet SOL.
- Resolve oleh pembuat market/admin; pemenang klaim hasil.

**Web UI:**
- Connect wallet (Phantom).
- Daftar market + harga YES/NO live dari AMM.
- Buat market, trading (beli YES/NO), portfolio + riwayat.

**Kenapa bisa menang:** produk jalan beneran on-chain + UI bersih + demo video. Bukan slide, bukan mock.

## Stack
- Anchor + Solana CLI (install dulu — VM belum punya: solana CLI / anchor / cargo TIDAK ada, dicek 1 Des 03:32 WIB).
- TypeScript, Vite/Next.js + @solana/wallet-adapter.
- Devnet SAJA. Zero-cost: RPC devnet gratis (OrbitFlare bila perlu — klaim setelah registrasi).

## Rencana 5 hari
- H1 (1 Des): toolchain + scaffold + program (create market + AMM).
- H2 (2 Des): buy/sell + resolve + test di devnet (transaksi beneran, airdrop devnet SOL).
- H3 (3 Des): UI (list, trade, create, portfolio).
- H4 (4 Des): polish + demo video + README.
- H5 (5 Des): submit + buffer.

## Juri
- Bandingkan dengan pemenang hackathon Solana sebelumnya (mis. Stocklana) — produk jalan + UI + video, bukan lawan baseline.
- Verdict binary: BISA #1 atau TIDAK BISA #1.

## Batasan keras
- JANGAN mainnet. JANGAN dana beneran. JANGAN submit tanpa kata parent.
- Repo publik GitHub savanastigmata-sys.
- Builder lapor progres ke Ruang Builder Live (post tiap langkah via ~/workspace/ruang-builder/post.py).
