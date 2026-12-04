# Solana Perps & Prediction Markets Hackathon — Konsep Build

**Event:** 1–8 Des 2026 (submit tutup 8 Des 16:00 ET = 9 Des 04:00 WIB), main track $50.000 (1st $9.900), 2 track (Perps + Prediction Markets), hackathons.solana.com. [Koreksi 1 Des 20:50 WIB dari halaman resmi — angka lama $101.000 / 1st $50.000 salah.]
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
- H5 (5 Des): deploy UI publik + rekam demo + trade on-chain. H6–H7 (6–7 Des): polish + re-juri. H8 (8 Des): submit sebelum 16:00 ET (9 Des 04:00 WIB).

## Juri
- Bandingkan dengan pemenang hackathon Solana sebelumnya (mis. Stocklana) — produk jalan + UI + video, bukan lawan baseline.
- Verdict binary: BISA #1 atau TIDAK BISA #1.

## Batasan keras
- JANGAN mainnet. JANGAN dana beneran. JANGAN submit tanpa kata parent.
- Repo publik GitHub savanastigmata-sys.
- Builder lapor progres ke Ruang Builder Live (post tiap langkah via ~/workspace/ruang-builder/post.py).
