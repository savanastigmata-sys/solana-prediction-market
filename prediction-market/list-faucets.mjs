import { Connection, PublicKey } from '@solana/web3.js';
const PROGRAM = new PublicKey('PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL');
const conn = new Connection('https://api.devnet.solana.com', 'confirmed');
const accs = await conn.getProgramAccounts(PROGRAM, { filters: [{ dataSize: 17 }] });
console.log(`spec accounts: ${accs.length}`);
const rows = [];
for (const { pubkey, account } of accs) {
  const d = account.data;
  const difficulty = d[8];
  const amount = Number(d.readBigUInt64LE(9));
  const [source] = PublicKey.findProgramAddressSync([Buffer.from('source'), pubkey.toBuffer()], PROGRAM);
  const bal = await conn.getBalance(source);
  rows.push({ spec: pubkey.toBase58(), source: source.toBase58(), difficulty, amountSOL: amount / 1e9, balanceSOL: bal / 1e9, claimsLeft: Math.floor(bal / amount) });
}
rows.sort((a, b) => b.amountSOL - a.amountSOL || a.difficulty - b.difficulty);
for (const r of rows) console.log(JSON.stringify(r));
