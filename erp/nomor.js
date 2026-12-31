// Penomoran Invoice dan Surat Jalan otomatis (BR-02, BR-03)

const { ddmm, parseTanggalIndo } = require('../utils');

/** Jatuh tempo invoice, dihitung dari tanggal invoicenya. */
const TEMPO_HARI = 7;

/**
 * BR-02: {DDMM}/{KODE_TOKO}-INV/{YYYY}, dengan DDMM dari tanggal invoice.
 * Contoh: 21 Nov 2026 + GELAELMT -> 2111/GELAELMT-INV/2026. Invoice lama tetap bernomor 2111/GELAELMT/INV2026.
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
  const base = `${ddmm(iso)}/${kode}-INV/${tahun}`;

  return nomorBebas(db, base);
}

/** Nomor berikutnya yang belum pernah dipakai di pengiriman (no_inv/no_sj) maupun invoice, AKTIF atau DIBATALKAN. */
function nomorBebas(db, base) {
  const existing = db
    .prepare('SELECT no_inv, no_sj FROM pengiriman WHERE no_inv = ? OR no_inv LIKE ? OR no_sj = ? OR no_sj LIKE ?')
    .all(base, `${base}-%`, base, `${base}-%`);
  const terpakai = new Set();
  for (const r of existing) {
    if (r.no_inv) terpakai.add(r.no_inv);
    if (r.no_sj) terpakai.add(r.no_sj);
  }
  const adaInvoice = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoice'").get();
  if (adaInvoice) {
    for (const r of db.prepare('SELECT no_inv FROM invoice WHERE no_inv = ? OR no_inv LIKE ?').all(base, `${base}-%`)) terpakai.add(r.no_inv);
  }
  if (!terpakai.has(base)) return base;
  let n = 1;
  while (terpakai.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/**
 * Tahap 3: nomor DO / surat jalan DO/{DDMM}/{KODE_TOKO}/{YYYY}, DDMM dari tanggal kirim.
 * Contoh: 21 Nov 2026 + GELAELMT -> DO/2111/GELAELMT/2026. Kembar -> akhiran -1, -2.
 */
function buatNomorDo(db, kodeToko, tanggal) {
  const kode = String(kodeToko || '').trim().toUpperCase();
  if (!kode) throw new Error('Kode toko belum ada, tidak bisa membuat nomor DO.');
  const iso = parseTanggalIndo(tanggal);
  if (!iso) throw new Error(`Tanggal tidak valid untuk penomoran: ${tanggal}`);
  return nomorBebas(db, `DO/${ddmm(iso)}/${kode}/${iso.slice(0, 4)}`);
}

module.exports = { TEMPO_HARI, buatNomorInvoice, buatNomorDo };
