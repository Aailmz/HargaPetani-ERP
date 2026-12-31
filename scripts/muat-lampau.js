// Memuat data lampau (riwayat grup PO dan Payment) ke database bot.
//   node scripts/muat-lampau.js data/exports/lampau.json
// Aman dijalankan ulang dan saat bot menyala: isinya diganti seluruhnya, tabel lain tidak disentuh.

const fs = require('fs');
const path = require('path');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error(file ? `File tidak ada: ${path.resolve(file)}` : 'Pakai: node scripts/muat-lampau.js <file.json>');
  process.exit(1);
}
const { db, DATA_DIR } = require('../db');
const { muat, rentang } = require('../erp/lampau');

try {
  const n = muat(db, JSON.parse(fs.readFileSync(file, 'utf8')));
  const r = rentang(db);
  console.log(`Data lampau masuk ke ${path.join(DATA_DIR, 'dump.db')}`);
  console.log(`${n.po} PO (${n.barang} baris barang), ${n.pembayaran} pembayaran, ${n.pasangan} baris pasangan PO dan pembayaran, ${n.chat} chat, ${n.dilewati} dilewati, ${r.dari} sampai ${r.sampai}.`);
} catch (e) {
  console.error(`Gagal, data lama tidak berubah: ${e.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
