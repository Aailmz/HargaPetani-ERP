// Penomoran Invoice dan Surat Jalan otomatis (BR-02, BR-03)

const { ddmm, parseTanggalIndo } = require('../utils');

/**
 * BR-02: {DDMM}/{KODE_TOKO}/INV{YYYY}, dengan DDMM dari tanggal pengiriman.
 * Contoh: 21 Nov 2026 + GELAELMT -> 2111/GELAELMT/INV2026.
 * BR-03 (ASUMSI): nomor kembar pada toko dan tanggal sama memakai akhiran -1, -2, dst.
 * Nomor yang DIBATALKAN tidak dipakai ulang. Cek nomor dari sumber mana pun.
 */
function buatNomorInvoice(db, kodeToko, tanggal) {
  const kode = String(kodeToko || '').trim().toUpperCase();
  if (!kode) {
    throw new Error('Kode toko belum ada, tidak bisa membuat nomor invoice.');
  }
  const iso = parseTanggalIndo(tanggal);
  if (!iso) {
    throw new Error(`Tanggal tidak valid untuk penomoran: ${tanggal}`);
  }
  const tahun = iso.slice(0, 4);
  const base = `${ddmm(iso)}/${kode}/INV${tahun}`;

  // Ambil semua nomor yang sudah pernah dipakai (AKTIF maupun DIBATALKAN, BOT maupun IMPOR)
  const existing = db
    .prepare('SELECT no_inv, no_sj FROM pengiriman WHERE no_inv = ? OR no_inv LIKE ? OR no_sj = ? OR no_sj LIKE ?')
    .all(base, `${base}-%`, base, `${base}-%`);

  const terpakai = new Set();
  for (const r of existing) {
    if (r.no_inv) terpakai.add(r.no_inv);
    if (r.no_sj) terpakai.add(r.no_sj);
  }

  if (!terpakai.has(base)) return base;

  let n = 1;
  while (terpakai.has(`${base}-${n}`)) {
    n++;
  }
  return `${base}-${n}`;
}

module.exports = { buatNomorInvoice };
