// Tahap 5: ingat pesan WA (kartu) yang membahas dokumen apa pun, termasuk yang tidak punya PO
// (retur, laporan konsinyasi, invoice, pembayaran), supaya balasan ke kartu itu jelas targetnya.

const JENIS = { INVOICE: 'INVOICE', PEMBAYARAN: 'PEMBAYARAN', RETUR: 'RETUR', LAPORAN: 'LAPORAN_KONSINYASI' };

function catatKartu(db, chatJid, pesanId, refs = []) {
  if (!chatJid || !pesanId) return;
  const stmt = db.prepare('INSERT OR IGNORE INTO kartu_pesan (chat_jid, pesan_id, jenis, ref_id) VALUES (?, ?, ?, ?)');
  for (const r of refs) if (r && r.jenis && r.id) stmt.run(chatJid, pesanId, r.jenis, r.id);
}

/** Dokumen yang dibahas pesan-pesan ini: [{ jenis, id }]. */
function cariKartu(db, pesanIds = []) {
  const ids = pesanIds.filter(Boolean);
  if (!ids.length) return [];
  return db
    .prepare(`SELECT DISTINCT jenis, ref_id AS id FROM kartu_pesan WHERE pesan_id IN (${ids.map(() => '?').join(',')}) ORDER BY jenis, ref_id`)
    .all(...ids);
}

/** Satu baris per dokumen untuk blok KARTU YANG DIBALAS di prompt agent. `kecuali`: { INVOICE: Set, PEMBAYARAN: Set } yang sudah tampil. */
function ringkasKartu(db, refs = [], kecuali = {}) {
  const konsLib = require('./konsinyasi');
  const bayarLib = require('./pembayaran');
  const { getInvoice } = require('./invoice');
  const { LABEL_TUKAR_FAKTUR } = require('./pesanan');
  const { rupiah } = require('../utils');
  const out = [];
  for (const r of refs) {
    if (kecuali[r.jenis]?.has(r.id)) continue;
    let teks = null;
    if (r.jenis === JENIS.RETUR) teks = konsLib.ringkasRetur(db, r.id);
    else if (r.jenis === JENIS.LAPORAN) teks = konsLib.ringkasLaporan(db, r.id);
    else if (r.jenis === JENIS.PEMBAYARAN) {
      const b = bayarLib.ringkasPembayaran(db, r.id);
      teks = b ? `pembayaran ${b}` : null;
    } else if (r.jenis === JENIS.INVOICE) {
      const iv = getInvoice(db, r.id);
      if (iv) {
        const kons = iv.jenis === 'KONSINYASI' && iv.titipan_sisa != null ? `, konsinyasi ${iv.titipan_sisa > 0 ? `titipan sisa ${iv.titipan_sisa}` : 'titipan habis'}` : '';
        teks = `invoice ${iv.no_inv} (${iv.toko_nama}${iv.no_sj ? `, ${iv.no_sj}` : ''}${kons}, tagihan ${rupiah(iv.tagihan)}${iv.retur ? ` setelah retur ${rupiah(iv.retur)}` : ''}, ${iv.status === 'DIBATALKAN' ? 'dibatalkan' : LABEL_TUKAR_FAKTUR[iv.tukar_faktur]})`;
      }
    }
    if (teks) out.push(teks);
  }
  return out;
}

module.exports = { JENIS, catatKartu, cariKartu, ringkasKartu };
