// Tahap 4: kwitansi per invoice. Biasanya dibawa sales saat tukar faktur (memuat instruksi transfer),
// jadi dibuat sesuai permintaan, tidak menunggu pembayaran. Satu invoice satu kwitansi aktif; minta lagi = kwitansi yang sama.
// Nomor {NNN}/{DDMM}/{SUFIKS}: NNN urut per tahun, DDMM dari tanggal kwitansi, SUFIKS = KWITANSI_SUFIKS atau kode toko.

const fs = require('fs');
const { getTokoById, logPerubahan } = require('./master');
const { catatEvent } = require('./pesanan');
const { getInvoice } = require('./invoice');
const { buatPdfKwitansi } = require('./dokumen');
const { normalNomor, punyaPeran } = require('./pengguna');
const { rupiah, tglDMY, hariIniWIB, parseTanggalIndo, ddmm } = require('../utils');

function buatNomorKwitansi(db, tanggalIso, sufiks) {
  const tahun = tanggalIso.slice(0, 4);
  const naik = db.prepare(`
    INSERT INTO nomor_urut (jenis, periode, terakhir) VALUES ('KW', ?, 1)
    ON CONFLICT(jenis, periode) DO UPDATE SET terakhir = terakhir + 1
  `);
  const ambil = db.prepare("SELECT terakhir FROM nomor_urut WHERE jenis = 'KW' AND periode = ?");
  const ada = db.prepare('SELECT 1 FROM kwitansi WHERE no_kwitansi = ?');
  for (let i = 0; i < 1000; i++) {
    naik.run(tahun);
    const n = ambil.get(tahun).terakhir;
    const no = `${String(n).padStart(3, '0')}/${ddmm(tanggalIso)}/${sufiks}`;
    if (!ada.get(no)) return no;
  }
  throw new Error('Gagal membuat nomor kwitansi unik.');
}

function kwitansiAktif(db, invoiceId) {
  return db.prepare("SELECT * FROM kwitansi WHERE invoice_id = ? AND status = 'AKTIF' ORDER BY id DESC LIMIT 1").get(invoiceId) || null;
}

/**
 * Buat (atau ambil yang sudah ada) kwitansi untuk satu atau beberapa invoice.
 * Sales hanya untuk invoice dari PO miliknya.
 */
async function buatKwitansi(db, nomorList, args = {}, ctx = {}, opts = {}) {
  const list = [...new Set((Array.isArray(nomorList) ? nomorList : [nomorList]).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!list.length) return { ok: false, pesan: 'Sebutkan nomor invoice yang dibuatkan kwitansi.' };
  const peran = ctx.peran || [];
  const resmi = punyaPeran(peran, 'KEUANGAN', 'OPERATOR') || !!ctx.semuaInvoice;
  const nomorPengirim = normalNomor(ctx.pengirimJid);
  const ref = ctx.refDate || new Date();
  const tanggal = args.tanggal ? parseTanggalIndo(args.tanggal, ref) : hariIniWIB(ref);
  if (!tanggal) return { ok: false, pesan: `Tanggal "${args.tanggal}" tidak terbaca.` };
  const oleh = ctx.pengirimNama || nomorPengirim || 'user';

  const hasil = [];
  const gagal = [];
  for (const no of list) {
    const iv = getInvoice(db, no);
    if (!iv) {
      gagal.push({ no, alasan: 'tidak ditemukan' });
      continue;
    }
    if (iv.ambigu) {
      gagal.push({ no, alasan: `PO ${iv.no_po} punya beberapa invoice: ${iv.kandidat.join(', ')}` });
      continue;
    }
    if (iv.status !== 'TERBIT') {
      gagal.push({ no: iv.no_inv, alasan: 'invoice dibatalkan' });
      continue;
    }
    if (!resmi && iv.sales_nomor !== nomorPengirim) {
      gagal.push({ no: iv.no_inv, alasan: 'bukan invoice dari PO milikmu' });
      continue;
    }
    const toko = getTokoById(db, iv.toko_id);
    let kw = kwitansiAktif(db, iv.id);
    let baru = false;
    if (!kw) {
      const sufiks = String(process.env.KWITANSI_SUFIKS || toko.kode || 'KW').toUpperCase();
      db.transaction(() => {
        const noKw = buatNomorKwitansi(db, tanggal, sufiks);
        const r = db
          .prepare('INSERT INTO kwitansi (no_kwitansi, invoice_id, tanggal, jumlah, dibuat_oleh_nama) VALUES (?, ?, ?, ?, ?)')
          .run(noKw, iv.id, tanggal, iv.tagihan ?? iv.subtotal, oleh);
        kw = db.prepare('SELECT * FROM kwitansi WHERE id = ?').get(r.lastInsertRowid);
        if (iv.pesanan_id) catatEvent(db, iv.pesanan_id, { aksi: 'KWITANSI_DIBUAT', ctx, catatan: `${noKw} untuk ${iv.no_inv}` });
        logPerubahan(db, { oleh, aksi: 'BUAT_KWITANSI', tabel: 'kwitansi', rec_id: kw.id, sesudah: kw });
      })();
      baru = true;
    }
    if (!opts.skipPdf && !(kw.pdf && fs.existsSync(kw.pdf))) {
      const pdf = await buatPdfKwitansi(
        { no_kwitansi: kw.no_kwitansi, tanggal: kw.tanggal, nama_dokumen: toko.nama_dokumen || toko.nama, toko_nama: toko.nama, jumlah: kw.jumlah, no_inv: iv.no_inv },
        opts.dirDokumen
      );
      db.prepare('UPDATE kwitansi SET pdf = ? WHERE id = ?').run(pdf, kw.id);
      kw = { ...kw, pdf };
    }
    hasil.push({ kwitansi: kw, invoice: iv, baru });
  }
  if (!hasil.length) return { ok: false, gagal, pesan: `Kwitansi belum bisa dibuat: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}.` };
  const kartu = [
    `🧾 *KWITANSI* · ${hasil.length} invoice`,
    ...hasil.map((h, i) => `${i + 1}. ${h.kwitansi.no_kwitansi} · ${h.invoice.no_inv} · ${h.invoice.toko_nama} · ${rupiah(h.kwitansi.jumlah)}${h.baru ? '' : ` (sudah ada sejak ${tglDMY(h.kwitansi.tanggal)})`}`),
    ...(gagal.length ? [`Tidak diproses: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}`] : []),
  ].join('\n');
  return { ok: true, kwitansi: hasil, gagal, pdf: hasil.map((h) => h.kwitansi.pdf).filter(Boolean), kartu };
}

module.exports = { buatNomorKwitansi, kwitansiAktif, buatKwitansi };
