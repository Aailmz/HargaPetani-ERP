// Tahap 3: invoice (terbit saat barang diterima toko) dan tukar faktur.
// Tukar faktur dideklarasikan sales/BMA ke bot, lalu dikonfirmasi keuangan. Jatuh tempo (nomor.js) cuma
// tercetak di invoicenya; pengingat tagihan tetap mingguan untuk semua yang belum lunas (tahap 4).

const { getTokoById, logPerubahan } = require('./master');
const { catatEvent, LABEL_TUKAR_FAKTUR } = require('./pesanan');
const { normalNomor, punyaPeran } = require('./pengguna');
const { rupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

const TF = { BELUM: 'BELUM', DIAJUKAN: 'DIAJUKAN', DIKONFIRMASI: 'DIKONFIRMASI' };

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

/** "2026-11" -> "November 2026" */
function labelPeriode(periode) {
  const m = String(periode || '').match(/^(\d{4})-(\d{2})$/);
  return m ? `${BULAN[Number(m[2]) - 1]} ${m[1]}` : periode || '-';
}

function normalNoInv(input) {
  return String(input || '').trim().toUpperCase().replace(/^(NO\.?|NOMOR|INVOICE|INV)\s+/, '').replace(/\s+/g, '');
}

function lengkapiInvoice(db, row) {
  if (!row) return null;
  const toko = getTokoById(db, row.toko_id);
  const p = row.pesanan_id ? db.prepare('SELECT no_po, sales_nomor, sales_nama FROM pesanan WHERE id = ?').get(row.pesanan_id) : null;
  const pg = row.pengiriman_id ? db.prepare('SELECT no_sj, tanggal FROM pengiriman WHERE id = ?').get(row.pengiriman_id) : null;
  return {
    ...row,
    toko_nama: toko?.nama || '?',
    toko_jenis: toko?.jenis || null,
    no_po: p?.no_po || null,
    sales_nomor: row.sales_nomor || p?.sales_nomor || null,
    sales_nama: row.sales_nama || p?.sales_nama || null,
    no_sj: pg?.no_sj || null,
    tanggal_kirim: pg?.tanggal || null,
    retur: row.retur || 0,
    tagihan: row.subtotal - (row.retur || 0),
    // konsinyasi: sisa titipan dari DO invoice ini (tukar faktur setelah habis)
    titipan_sisa: row.jenis === 'KONSINYASI' && row.pengiriman_id ? require('./konsinyasi').sisaTitipanDo(db, row.pengiriman_id) : null,
  };
}

/** Cari invoice dari nomor invoice, nomor DO, atau nomor PO (kalau PO itu hanya punya satu invoice). */
function getInvoice(db, input) {
  if (input == null || input === '') return null;
  if (typeof input === 'number') return lengkapiInvoice(db, db.prepare('SELECT * FROM invoice WHERE id = ?').get(input));
  const no = normalNoInv(input);
  let row = db.prepare("SELECT * FROM invoice WHERE no_inv = ? ORDER BY (status = 'TERBIT') DESC, id DESC LIMIT 1").get(no);
  if (!row) {
    row = db
      .prepare("SELECT iv.* FROM invoice iv JOIN pengiriman pg ON pg.id = iv.pengiriman_id WHERE pg.no_sj = ? AND iv.status = 'TERBIT' ORDER BY iv.id DESC LIMIT 1")
      .get(no);
  }
  if (!row) {
    const { getPesanan } = require('./pesanan');
    const p = getPesanan(db, input);
    if (p) {
      const semua = db.prepare("SELECT * FROM invoice WHERE pesanan_id = ? AND status = 'TERBIT' ORDER BY id").all(p.id);
      if (semua.length === 1) row = semua[0];
      else if (semua.length > 1) return { ambigu: true, no_po: p.no_po, kandidat: semua.map((x) => x.no_inv) };
    }
  }
  return lengkapiInvoice(db, row);
}

function formatKartuInvoice(iv, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  lines.push(`🧾 *${iv.no_inv}* · ${iv.status === 'DIBATALKAN' ? 'Dibatalkan' : LABEL_TUKAR_FAKTUR[iv.tukar_faktur]}`);
  lines.push(`Toko: *${iv.toko_nama}*${iv.no_po ? ` · PO ${iv.no_po}` : ''}${iv.sales_nama ? ` · Sales: ${iv.sales_nama}` : ''}`);
  lines.push(`Tanggal: ${tglDMY(iv.tanggal)}${iv.jatuh_tempo ? ` · Jatuh tempo: ${tglDMY(iv.jatuh_tempo)}` : ''}${iv.no_sj ? ` · ${iv.no_sj}` : ''} · Total: *${rupiah(iv.subtotal)}*`);
  if (iv.retur) lines.push(`Dipotong retur ${rupiah(iv.retur)} → tagihan *${rupiah(iv.tagihan)}*`);
  if (iv.jenis === 'KONSINYASI' && iv.titipan_sisa != null) {
    lines.push(iv.titipan_sisa > 0 ? `Konsinyasi · titipan sisa ${iv.titipan_sisa} botol (tukar faktur setelah habis)` : 'Konsinyasi · titipan sudah habis, siap tukar faktur');
  }
  if (iv.tukar_faktur !== TF.BELUM && iv.tf_tanggal) {
    lines.push(`Tukar faktur ${tglDMY(iv.tf_tanggal)}${iv.tf_diajukan_nama ? ` oleh ${iv.tf_diajukan_nama}` : ''}${iv.tf_dikonfirmasi_nama ? ` · dikonfirmasi ${iv.tf_dikonfirmasi_nama}` : ''}`);
  }
  if (iv.tf_catatan) lines.push(`Catatan: ${iv.tf_catatan}`);
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

const PETUNJUK_KEUANGAN = 'Balas pesan ini: *ok* untuk konfirmasi tukar faktur, atau *tolak* + alasannya.';

function daftarNomor(input) {
  const arr = Array.isArray(input) ? input : input ? [input] : [];
  return [...new Set(arr.map((x) => String(x).trim()).filter(Boolean))];
}

/**
 * Sales/BMA mendeklarasikan invoice sudah ditukar faktur (bisa beberapa sekaligus).
 * Sales hanya untuk invoice dari PO miliknya; operator untuk semua.
 */
function ajukanTukarFaktur(db, nomorList, args = {}, ctx = {}) {
  const list = daftarNomor(nomorList);
  if (!list.length) return { ok: false, pesan: 'Sebutkan nomor invoice yang sudah tukar faktur.' };
  const operator = punyaPeran(ctx.peran || [], 'OPERATOR');
  const nomorPengirim = normalNomor(ctx.pengirimJid);
  const nama = ctx.pengirimNama || nomorPengirim || 'user';
  const catatan = [];
  let tanggal = hariIniWIB(ctx.refDate || new Date());
  if (args.tanggal) {
    tanggal = parseTanggalIndo(args.tanggal, ctx.refDate || new Date());
    if (!tanggal) return { ok: false, pesan: `Tanggal "${args.tanggal}" tidak terbaca.` };
  }

  const berhasil = [];
  const gagal = [];
  const upd = db.prepare(`
    UPDATE invoice SET tukar_faktur = 'DIAJUKAN', tf_tanggal = ?, tf_diajukan_nomor = ?, tf_diajukan_nama = ?, tf_diajukan_at = CURRENT_TIMESTAMP,
      tf_catatan = ?, tf_foto = COALESCE(?, tf_foto), tf_dikonfirmasi_nama = NULL, tf_dikonfirmasi_at = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'TERBIT' AND tukar_faktur = 'BELUM'
  `);
  db.transaction(() => {
    for (const no of list) {
      const iv = getInvoice(db, no);
      if (!iv) gagal.push({ no, alasan: 'tidak ditemukan' });
      else if (iv.ambigu) gagal.push({ no, alasan: `PO ${iv.no_po} punya beberapa invoice: ${iv.kandidat.join(', ')}` });
      else if (iv.status !== 'TERBIT') gagal.push({ no: iv.no_inv, alasan: 'invoice sudah dibatalkan' });
      else if (!operator && !ctx.semuaInvoice && iv.sales_nomor !== nomorPengirim) gagal.push({ no: iv.no_inv, alasan: 'bukan invoice dari PO milikmu' });
      else if (iv.tukar_faktur !== TF.BELUM) gagal.push({ no: iv.no_inv, alasan: LABEL_TUKAR_FAKTUR[iv.tukar_faktur] });
      // konsinyasi: tukar faktur setelah titipan DO-nya habis; operator boleh memaksa
      else if (iv.titipan_sisa > 0 && !operator) gagal.push({ no: iv.no_inv, alasan: `konsinyasi, titipan ${iv.no_sj} masih ${iv.titipan_sisa} botol. Laporkan dulu penjualan/rusaknya sampai habis` });
      else {
        if (iv.titipan_sisa > 0) catatan.push(`${iv.no_inv}: titipan masih ${iv.titipan_sisa} botol`);
        upd.run(tanggal, nomorPengirim, nama, args.catatan || null, (args.foto || []).join('\n') || null, iv.id);
        if (iv.pesanan_id) catatEvent(db, iv.pesanan_id, { aksi: 'TUKAR_FAKTUR_DIAJUKAN', ctx, catatan: `${iv.no_inv}, tanggal ${tglDMY(tanggal)}` });
        logPerubahan(db, { oleh: nama, aksi: 'AJUKAN_TUKAR_FAKTUR', tabel: 'invoice', rec_id: iv.id, sebelum: { tukar_faktur: iv.tukar_faktur }, sesudah: { tukar_faktur: TF.DIAJUKAN, tf_tanggal: tanggal } });
        berhasil.push(getInvoice(db, iv.id));
      }
    }
  })();
  if (!berhasil.length) return { ok: false, gagal, pesan: `Tukar faktur belum bisa dicatat: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}.` };
  const total = berhasil.reduce((a, iv) => a + iv.tagihan, 0);
  const kartu = [
    `📨 *TUKAR FAKTUR DIAJUKAN* · ${berhasil.length} invoice · ${rupiah(total)}`,
    ...berhasil.map((iv, i) => `${i + 1}. ${iv.no_inv} · ${iv.toko_nama} · ${rupiah(iv.tagihan)}${iv.retur ? ` (setelah retur ${rupiah(iv.retur)})` : ''}`),
    `Tanggal tukar faktur: ${tglDMY(tanggal)} · menunggu konfirmasi keuangan`,
    ...(catatan.length ? [`⚠️ Diajukan operator walau titipan belum habis: ${catatan.join('; ')}`] : []),
    ...(gagal.length ? [`Tidak diproses: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}`] : []),
  ].join('\n');
  return { ok: true, invoice: berhasil, gagal, tanggal, total, kartu };
}

/** Keuangan mengonfirmasi (atau mengembalikan) tukar faktur yang diajukan. */
function konfirmasiTukarFaktur(db, nomorList, args = {}, ctx = {}) {
  const list = daftarNomor(nomorList);
  if (!list.length) return { ok: false, pesan: 'Sebutkan nomor invoice yang dikonfirmasi.' };
  const setuju = args.setuju !== false;
  const nama = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user';
  const berhasil = [];
  const gagal = [];
  db.transaction(() => {
    for (const no of list) {
      const iv = getInvoice(db, no);
      if (!iv) gagal.push({ no, alasan: 'tidak ditemukan' });
      else if (iv.ambigu) gagal.push({ no, alasan: `PO ${iv.no_po} punya beberapa invoice: ${iv.kandidat.join(', ')}` });
      else if (iv.tukar_faktur !== TF.DIAJUKAN || iv.status !== 'TERBIT') gagal.push({ no: iv.no_inv, alasan: iv.status !== 'TERBIT' ? 'invoice dibatalkan' : LABEL_TUKAR_FAKTUR[iv.tukar_faktur] });
      else {
        const r = setuju
          ? db.prepare("UPDATE invoice SET tukar_faktur = 'DIKONFIRMASI', tf_dikonfirmasi_nama = ?, tf_dikonfirmasi_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tukar_faktur = 'DIAJUKAN'").run(nama, iv.id)
          : db.prepare("UPDATE invoice SET tukar_faktur = 'BELUM', tf_catatan = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND tukar_faktur = 'DIAJUKAN'").run(args.alasan ? `Dikembalikan keuangan: ${args.alasan}` : 'Dikembalikan keuangan', iv.id);
        if (!r.changes) {
          gagal.push({ no: iv.no_inv, alasan: 'barusan sudah diproses' });
          continue;
        }
        if (iv.pesanan_id) {
          catatEvent(db, iv.pesanan_id, { aksi: setuju ? 'TUKAR_FAKTUR_DIKONFIRMASI' : 'TUKAR_FAKTUR_DITOLAK', ctx, catatan: [iv.no_inv, args.alasan].filter(Boolean).join(': ') });
        }
        logPerubahan(db, { oleh: nama, aksi: setuju ? 'KONFIRMASI_TUKAR_FAKTUR' : 'TOLAK_TUKAR_FAKTUR', tabel: 'invoice', rec_id: iv.id, sebelum: { tukar_faktur: TF.DIAJUKAN }, sesudah: { tukar_faktur: setuju ? TF.DIKONFIRMASI : TF.BELUM, alasan: args.alasan || null } });
        berhasil.push(getInvoice(db, iv.id));
      }
    }
  })();
  if (!berhasil.length) return { ok: false, gagal, pesan: `Tidak ada yang diproses: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}.` };
  const judul = setuju ? '✅ *TUKAR FAKTUR DIKONFIRMASI*' : `↩️ *TUKAR FAKTUR DIKEMBALIKAN*${args.alasan ? `: ${args.alasan}` : ''}`;
  const kartu = [
    `${judul} · ${berhasil.length} invoice`,
    ...berhasil.map((iv, i) => `${i + 1}. ${iv.no_inv} · ${iv.toko_nama} · ${rupiah(iv.tagihan)}`),
    ...(gagal.length ? [`Tidak diproses: ${gagal.map((g) => `${g.no} (${g.alasan})`).join('; ')}`] : []),
  ].join('\n');
  return { ok: true, setuju, alasan: args.alasan || null, invoice: berhasil, gagal, kartu };
}

function daftarInvoice(db, filter = {}) {
  const where = ["iv.status = 'TERBIT'"];
  const val = [];
  if (filter.tukar_faktur) {
    where.push('iv.tukar_faktur = ?');
    val.push(filter.tukar_faktur);
  }
  if (filter.toko_id) {
    where.push('iv.toko_id = ?');
    val.push(filter.toko_id);
  }
  if (filter.sales_nomor) {
    where.push('COALESCE(iv.sales_nomor, p.sales_nomor) = ?');
    val.push(filter.sales_nomor);
  }
  const limit = Math.min(Number(filter.limit) || 30, 100);
  return db
    .prepare(`SELECT iv.id FROM invoice iv LEFT JOIN pesanan p ON p.id = iv.pesanan_id WHERE ${where.join(' AND ')} ORDER BY iv.tanggal, iv.id LIMIT ?`)
    .all(...val, limit)
    .map((r) => getInvoice(db, r.id));
}

function barisInvoice(iv) {
  const kons = iv.jenis === 'KONSINYASI' && iv.titipan_sisa != null ? ` · konsinyasi, ${iv.titipan_sisa > 0 ? `titipan sisa ${iv.titipan_sisa}` : 'titipan habis'}` : '';
  return `${iv.no_inv} · ${iv.toko_nama} · ${tglDMY(iv.tanggal)} · ${rupiah(iv.tagihan)}${iv.retur ? ` (retur ${rupiah(iv.retur)})` : ''} · ${LABEL_TUKAR_FAKTUR[iv.tukar_faktur]}${kons}${iv.sales_nama ? ` · ${iv.sales_nama}` : ''}`;
}

module.exports = {
  BULAN,
  labelPeriode,
  TF,
  PETUNJUK_KEUANGAN,
  normalNoInv,
  getInvoice,
  formatKartuInvoice,
  ajukanTukarFaktur,
  konfirmasiTukarFaktur,
  daftarInvoice,
  barisInvoice,
};
