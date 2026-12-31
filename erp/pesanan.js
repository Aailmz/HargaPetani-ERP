// Tahap 1: pesanan (PO) dengan status. Sales membuat PO, operator cukup mengonfirmasi (atau menolak, mengubah, membatalkan).
// Modul ini hanya menulis database dan menyusun kartu; notifikasi dikirim oleh erp/tools.js.

const { getDraft } = require('./po');
const { getTokoById, lengkapiToko, logPerubahan, cariHarga } = require('./master');
const { cocokkanProduk } = require('./match');
const { normalNomor, punyaPeran, kodeSales } = require('./pengguna');
const { rapikanSatuan, bulatQty, qtySah, tampilQty, tulisJumlah, hitungTotal, MAKS_QTY } = require('./satuan');
const { rupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

const STATUS = {
  MENUNGGU_APPROVAL: 'MENUNGGU_APPROVAL',
  DISETUJUI: 'DISETUJUI',
  DITOLAK: 'DITOLAK',
  DIBATALKAN: 'DIBATALKAN',
  DIKIRIM: 'DIKIRIM',
  SELESAI: 'SELESAI',
};

const LABEL_STATUS = {
  MENUNGGU_APPROVAL: 'Menunggu konfirmasi',
  DISETUJUI: 'Dikonfirmasi',
  DITOLAK: 'Ditolak',
  DIBATALKAN: 'Dibatalkan',
  DIKIRIM: 'Dalam pengiriman',
  SELESAI: 'Selesai, diterima toko',
};

const LABEL_AKSI = {
  DIBUAT: 'dibuat',
  DISETUJUI: 'dikonfirmasi',
  PERLU_KONFIRMASI_ULANG: 'perlu dikonfirmasi lagi karena isinya berubah',
  DITOLAK: 'ditolak',
  DIUBAH: 'diubah',
  DIBATALKAN: 'dibatalkan',
  DOKUMEN_DIBUAT: 'invoice & surat jalan dibuat',
  DOKUMEN_DIBATALKAN: 'invoice & surat jalan dibatalkan',
  PERLU_PRODUKSI: 'stok kurang, dikabari ke produksi',
  STOK_SIAP: 'stok dari produksi siap',
  PRODUKSI_DIBATALKAN: 'permintaan produksi dibatalkan',
  DO_DIBUAT: 'surat jalan (DO) dibuat',
  DO_DIBATALKAN: 'surat jalan (DO) dibatalkan',
  DITERIMA: 'barang diterima toko',
  INVOICE_TERBIT: 'invoice terbit',
  SELESAI: 'selesai',
  SISA_DITUTUP: 'sisa PO ditutup',
  TUKAR_FAKTUR_DIAJUKAN: 'tukar faktur diajukan',
  TUKAR_FAKTUR_DIKONFIRMASI: 'tukar faktur dikonfirmasi keuangan',
  TUKAR_FAKTUR_DITOLAK: 'tukar faktur dikembalikan keuangan',
  PEMBAYARAN_DICATAT: 'pembayaran dicatat',
  PEMBAYARAN_DITERIMA: 'pembayaran dikonfirmasi',
  PEMBAYARAN_DIBATALKAN: 'pembayaran dibatalkan',
  LUNAS: 'invoice lunas',
  KWITANSI_DIBUAT: 'kwitansi dibuat',
  JADI_TITIPAN: 'jadi titipan konsinyasi',
};

const LABEL_TUKAR_FAKTUR = { BELUM: 'belum tukar faktur', DIAJUKAN: 'tukar faktur menunggu konfirmasi keuangan', DIKONFIRMASI: 'sudah tukar faktur' };

// ========== NOMOR PO ==========

/** "PO FR001 - 261221", "po fr001-261221" -> "FR001-261221". */
function normalNoPo(input) {
  return String(input || '')
    .trim()
    .replace(/^PO[\s.:#-]*/i, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

function yymmdd(iso) {
  return `${iso.slice(2, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
}

/**
 * Nomor PO mengikuti standar sales: {KODE}{NNN}-{YYMMDD}, contoh FR001-261221.
 * Urutan per kode sales per hari, tidak pernah dipakai ulang (termasuk yang dibatalkan).
 */
function buatNomorPo(db, kode, tanggalIso) {
  const k = String(kode || 'PO').toUpperCase();
  const periode = yymmdd(tanggalIso);
  const naik = db.prepare(`
    INSERT INTO nomor_urut (jenis, periode, terakhir) VALUES (?, ?, 1)
    ON CONFLICT(jenis, periode) DO UPDATE SET terakhir = terakhir + 1
  `);
  const ambil = db.prepare('SELECT terakhir FROM nomor_urut WHERE jenis = ? AND periode = ?');
  const ada = db.prepare('SELECT 1 FROM pesanan WHERE no_po = ?');
  for (let i = 0; i < 1000; i++) {
    naik.run(`PO:${k}`, periode);
    const n = ambil.get(`PO:${k}`, periode).terakhir;
    const no = `${k}${String(n).padStart(3, '0')}-${periode}`;
    if (!ada.get(no)) return no;
  }
  throw new Error('Gagal membuat nomor PO unik.');
}

// ========== BACA ==========

function getItems(db, pesananId) {
  return db
    .prepare(`
      SELECT pi.*, pr.nama AS produk
      FROM pesanan_item pi JOIN produk pr ON pr.id = pi.produk_id
      WHERE pi.pesanan_id = ? ORDER BY pi.id
    `)
    .all(pesananId);
}

/** DO aktif milik PO beserta invoicenya (tahap 3). */
function getDokumen(db, pesananId) {
  return db
    .prepare(`
      SELECT pg.id, pg.no_sj, pg.tanggal, pg.status_kirim, pg.driver_nama, pg.driver_nomor, pg.tanggal_terima, pg.konsinyasi,
             iv.id AS invoice_id, iv.no_inv, iv.tukar_faktur, iv.subtotal AS invoice_total
      FROM pengiriman pg
      LEFT JOIN invoice iv ON iv.pengiriman_id = pg.id AND iv.status = 'TERBIT'
      WHERE pg.pesanan_id = ? AND pg.status = 'AKTIF'
      ORDER BY pg.id
    `)
    .all(pesananId);
}

function lengkapi(db, row) {
  if (!row) return null;
  const toko = getTokoById(db, row.toko_id);
  // terkirim = qty di DO aktif (setelah diterima: qty yang diterima toko); sisa = belum terkirim
  const stmtKirim = db.prepare(`
    SELECT COALESCE(SUM(gi.qty), 0) AS s FROM pengiriman_item gi JOIN pengiriman g ON g.id = gi.pengiriman_id
    WHERE g.pesanan_id = ? AND g.status = 'AKTIF' AND gi.produk_id = ?
  `);
  const terpakai = new Map();
  const items = getItems(db, row.id).map((it) => {
    const total = stmtKirim.get(row.id, it.produk_id).s;
    const sudah = terpakai.get(it.produk_id) || 0;
    const terkirim = Math.min(it.qty, Math.max(0, total - sudah));
    terpakai.set(it.produk_id, sudah + terkirim);
    return { ...it, terkirim, sisa: bulatQty(it.qty - terkirim) };
  });
  const dokumen = getDokumen(db, row.id);
  return {
    ...row,
    toko_nama: toko?.nama || '?',
    toko_kode: toko?.kode || null,
    toko_jenis: toko?.jenis || null,
    items,
    dokumen,
    ada_sisa: dokumen.length > 0 && items.some((it) => it.sisa > 0),
  };
}

/** Cari pesanan dari id, nomor PO lengkap, atau awalan seperti "FR001" (yang terbaru). */
function getPesanan(db, input) {
  if (input == null || input === '') return null;
  if (typeof input === 'number') return lengkapi(db, db.prepare('SELECT * FROM pesanan WHERE id = ?').get(input));
  const no = normalNoPo(input);
  let row = db.prepare('SELECT * FROM pesanan WHERE no_po = ?').get(no);
  if (!row && /^[A-Z]+\d+$/.test(no)) {
    row = db.prepare('SELECT * FROM pesanan WHERE no_po LIKE ? ORDER BY id DESC LIMIT 1').get(`${no}-%`);
  }
  return lengkapi(db, row);
}

function catatEvent(db, pesananId, { aksi, dari = null, ke = null, ctx = {}, catatan = null, data = null }) {
  db.prepare(`
    INSERT INTO pesanan_event (pesanan_id, aksi, status_dari, status_ke, oleh_nomor, oleh_nama, catatan, data_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    pesananId,
    aksi,
    dari,
    ke,
    normalNomor(ctx.pengirimJid),
    ctx.pengirimNama || null,
    catatan,
    data ? JSON.stringify(data) : null
  );
}

function waktuWib(utc) {
  if (!utc) return '';
  const d = new Date(`${String(utc).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return String(utc);
  const tgl = d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Jakarta' });
  const jam = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }).replace('.', ':');
  return `${tgl} ${jam}`;
}

function riwayatPesanan(db, pesananId) {
  return db
    .prepare('SELECT * FROM pesanan_event WHERE pesanan_id = ? ORDER BY id')
    .all(pesananId)
    .map((e) => {
      const oleh = e.oleh_nama || e.oleh_nomor || 'sistem';
      return `${waktuWib(e.waktu)} · ${LABEL_AKSI[e.aksi] || e.aksi.toLowerCase()} oleh ${oleh}${e.catatan ? ` (${e.catatan})` : ''}`;
    });
}

// ========== KARTU ==========

function formatKartuPesanan(p, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  lines.push(`📋 *PO ${p.no_po}* · ${LABEL_STATUS[p.status] || p.status}`);
  const kepala = [`Toko: *${p.toko_nama}*`];
  if (p.sales_nama || p.sales_nomor) kepala.push(`Sales: ${p.sales_nama || p.sales_nomor}`);
  lines.push(kepala.join(' · '));
  const meta = [`Kirim: ${tglDMY(p.tanggal_kirim)}`, `Gudang: ${p.gudang}`];
  if (p.no_po_toko) meta.push(`PO toko: ${p.no_po_toko}`);
  lines.push(meta.join(' · '));
  p.items.forEach((it, i) => {
    lines.push(`${i + 1}. ${it.produk} · ${tulisJumlah(it)} ${it.harga ? `× ${rupiah(it.harga)} = ${rupiah(it.total)}` : '· gratis'}`);
  });
  lines.push(`*Total: ${rupiah(p.subtotal)}*`);
  if (p.catatan) lines.push(`Catatan: ${p.catatan}`);
  for (const d of p.dokumen || []) lines.push(barisDokumen(d));
  if (p.ada_sisa && !p.sisa_ditutup) {
    lines.push(`Sisa belum terkirim: ${p.items.filter((it) => it.sisa > 0).map((it) => `${it.produk} ${tampilQty(it.sisa)}`).join(', ')}`);
  }
  if (opts.perubahan?.length) lines.push(`Perubahan: ${opts.perubahan.join('; ')}`);
  if (opts.riwayat?.length) {
    lines.push('Riwayat:');
    for (const r of opts.riwayat) lines.push(`• ${r}`);
  }
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

function barisDokumen(d) {
  if (d.status_kirim === 'DITERIMA') {
    const inv = d.no_inv ? ` · invoice ${d.no_inv} (${LABEL_TUKAR_FAKTUR[d.tukar_faktur] || d.tukar_faktur})` : ' · tanpa invoice';
    return `✅ ${d.no_sj} diterima ${tglDMY(d.tanggal_terima)}${inv}${d.konsinyasi ? ' · titipan konsinyasi' : ''}`;
  }
  if (d.status_kirim === 'DIKIRIM') return `🚚 ${d.no_sj} dalam perjalanan${d.driver_nama ? ` (driver ${d.driver_nama})` : ''}`;
  return `🧾 ${d.no_sj || d.no_inv}`;
}

const PETUNJUK_APPROVAL = 'Balas *ok* kalau sudah pas, *surat jalan* kalau mau langsung dibuatkan, atau tulis yang perlu dibetulkan. *Tolak* + alasannya kalau tidak jadi.';

// ========== AKSES ==========

function infoAkses(p, ctx = {}) {
  const operator = punyaPeran(ctx.peran, 'OPERATOR');
  const pemilik = !!p.sales_nomor && normalNomor(ctx.pengirimJid) === p.sales_nomor;
  return { operator, pemilik };
}

/** Sales biasa hanya melihat PO miliknya; peran lain (operator, produksi, driver, keuangan) melihat semua. */
function bolehLihat(p, ctx = {}) {
  const peran = ctx.peran || [];
  if (peran.some((x) => x !== 'SALES')) return true;
  return infoAkses(p, ctx).pemilik;
}

// ========== SIMPAN ==========

/**
 * Simpan PO baru dalam satu transaksi. Pelakunya (ctx) operator = langsung terkonfirmasi, selain itu menunggu konfirmasi.
 * d: { toko_id, tanggal, gudang, items: [{ produk_id, qty, satuan, harga, kemasan, isi_kemasan }], no_po_toko, catatan, sales_nomor, sales_nama }
 * sales_* bawaannya si pelaku. sebelum/sesudah ikut dalam transaksi yang sama.
 */
function simpanPesanan(db, d, ctx = {}, { sebelum, sesudah, afterInsertHook } = {}) {
  const otomatis = punyaPeran(ctx.peran, 'OPERATOR');
  const nomor = normalNomor(ctx.pengirimJid);
  const oleh = ctx.pengirimNama || nomor || 'user';
  const salesNomor = d.sales_nomor || nomor;
  const salesNama = d.sales_nomor ? d.sales_nama || null : ctx.pengirimNama || null;
  const tanggalPo = hariIniWIB(ctx.refDate || new Date());
  const status = otomatis ? STATUS.DISETUJUI : STATUS.MENUNGGU_APPROVAL;
  let pesananId = null;

  db.transaction(() => {
    sebelum?.();
    const noPo = buatNomorPo(db, kodeSales(db, salesNomor, salesNama), tanggalPo);
    const subtotal = d.items.reduce((acc, it) => acc + hitungTotal(it.qty, it.harga), 0);
    const r = db
      .prepare(`
        INSERT INTO pesanan (no_po, no_po_toko, tanggal_po, tanggal_kirim, toko_id, gudang, subtotal, status,
          sales_nomor, sales_nama, chat_asal, catatan, disetujui_oleh, disetujui_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        noPo,
        d.no_po_toko || null,
        tanggalPo,
        d.tanggal,
        d.toko_id,
        d.gudang,
        subtotal,
        status,
        salesNomor,
        salesNama,
        ctx.chatJid || null,
        d.catatan || null,
        otomatis ? oleh : null,
        otomatis ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null
      );
    pesananId = Number(r.lastInsertRowid);
    if (typeof afterInsertHook === 'function') afterInsertHook(pesananId);
    simpanItem(db, pesananId, d.items);

    catatEvent(db, pesananId, { aksi: 'DIBUAT', ke: STATUS.MENUNGGU_APPROVAL, ctx });
    if (otomatis) {
      catatEvent(db, pesananId, { aksi: 'DISETUJUI', dari: STATUS.MENUNGGU_APPROVAL, ke: STATUS.DISETUJUI, ctx, catatan: 'otomatis, dibuat operator' });
    }
    logPerubahan(db, { oleh, aksi: 'BUAT_PESANAN', tabel: 'pesanan', rec_id: pesananId, sebelum: null, sesudah: { no_po: noPo, status } });
    sesudah?.(pesananId);
  })();
  return { pesanan: getPesanan(db, pesananId), otomatis };
}

function simpanItem(db, pesananId, items) {
  const stmt = db.prepare('INSERT INTO pesanan_item (pesanan_id, produk_id, qty, satuan, harga, total, kemasan, isi_kemasan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const it of items) stmt.run(pesananId, it.produk_id, it.qty, it.satuan || 'Botol', it.harga, hitungTotal(it.qty, it.harga), it.kemasan || null, it.isi_kemasan || null);
}

// ========== BUAT DARI DRAFT ==========

/**
 * Simpan draft aktif sebagai pesanan. Dibuat oleh operator = langsung dikonfirmasi; selain itu menunggu konfirmasi.
 * Satu transaksi: kalau gagal di tengah, draft tetap ada dan tidak ada pesanan yang tersimpan.
 */
function buatPesananDariDraft(db, chatKey, ctx = {}, opts = {}) {
  const draft = getDraft(db, chatKey, opts);
  if (!draft) {
    return { ok: false, pesan: 'Tidak ada draft aktif atau draft sudah kedaluwarsa (30 menit). Kirim ulang PO-nya ya.' };
  }
  const tanpaHarga = draft.items.filter((it) => it.harga == null || it.harga <= 0);
  if (tanpaHarga.length) {
    return { ok: false, pesan: `Harga belum lengkap untuk: ${tanpaHarga.map((x) => x.produk_nama).join(', ')}. Sebutkan harganya dulu ya.` };
  }
  const toko = getTokoById(db, draft.toko_id);
  if (!toko) return { ok: false, pesan: 'Toko di draft tidak ditemukan di master.' };
  const kodeToko = toko.kode || draft.usul_kode;
  if (!kodeToko) return { ok: false, pesan: `Toko ${toko.nama} belum punya kode. Tentukan kodenya dulu ya.` };

  const oleh = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user';
  let hasil;
  try {
    hasil = simpanPesanan(
      db,
      { toko_id: toko.id, tanggal: draft.tanggal, gudang: draft.gudang, items: draft.items, no_po_toko: draft.no_po_toko, catatan: draft.catatan },
      ctx,
      {
        afterInsertHook: opts.afterInsertHook,
        sebelum() {
          if (!db.prepare('SELECT 1 FROM draft_pengiriman WHERE chat_key = ?').get(chatKey)) throw new Error('DRAFT_SUDAH_DIPROSES');
          const updateMaster = {};
          if (!toko.kode && draft.usul_kode) updateMaster.kode = draft.usul_kode;
          if (draft.alamat_baru && !toko.alamat) updateMaster.alamat = draft.alamat_baru;
          if (Object.keys(updateMaster).length) lengkapiToko(db, toko.id, updateMaster, { oleh });
        },
        sesudah: () => db.prepare('DELETE FROM draft_pengiriman WHERE chat_key = ?').run(chatKey),
      },
    );
  } catch (err) {
    if (err.message === 'DRAFT_SUDAH_DIPROSES') return { ok: false, pesan: 'Draft ini barusan sudah diproses.' };
    throw err;
  }

  const { pesanan, otomatis } = hasil;
  const kartu = formatKartuPesanan(pesanan, {
    judul: otomatis ? '✅ *PO TERSIMPAN*' : '📨 *PO TERKIRIM KE OPERATOR*',
    petunjuk: otomatis ? null : 'Kamu dapat kabar di sini begitu PO ini dikonfirmasi atau ditolak.',
  });
  return { ok: true, pesanan, kartu, otomatis };
}

// ========== KONFIRMASI / TOLAK / BATAL ==========

function ubahStatus(db, p, { dari, ke, aksi, ctx, catatan, setujui = false }) {
  let berhasil = false;
  const tx = db.transaction(() => {
    const daftarDari = Array.isArray(dari) ? dari : [dari];
    const r = db
      .prepare(`
        UPDATE pesanan SET status = ?, updated_at = CURRENT_TIMESTAMP
          ${setujui ? ', disetujui_oleh = ?, disetujui_at = CURRENT_TIMESTAMP' : ''}
        WHERE id = ? AND status IN (${daftarDari.map(() => '?').join(',')})
      `)
      .run(...[ke, ...(setujui ? [ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user'] : []), p.id, ...daftarDari]);
    if (!r.changes) return;
    catatEvent(db, p.id, { aksi, dari: p.status, ke, ctx, catatan });
    berhasil = true;
  });
  tx();
  return berhasil;
}

function tidakKetemu(input) {
  return { ok: false, pesan: `PO "${input}" tidak ditemukan. Cek lagi nomornya, contoh FR001-261221.` };
}

/** Isi PO yang sudah dikonfirmasi berubah oleh selain operator: minta dilihat operator lagi. */
function mintaKonfirmasiUlang(db, id, ctx = {}) {
  const p = getPesanan(db, id);
  ubahStatus(db, p, { dari: STATUS.DISETUJUI, ke: STATUS.MENUNGGU_APPROVAL, aksi: 'PERLU_KONFIRMASI_ULANG', ctx });
  return getPesanan(db, id);
}

function setujuiPesanan(db, input, ctx = {}) {
  const p = getPesanan(db, input);
  if (!p) return tidakKetemu(input);
  if (!infoAkses(p, ctx).operator) return { ok: false, ditolak: true, pesan: 'Yang bisa mengonfirmasi PO hanya operator.' };
  if (p.status === STATUS.DISETUJUI) {
    return { ok: false, sudah: true, pesanan: p, pesan: `PO ${p.no_po} sudah dikonfirmasi ${p.disetujui_oleh || 'operator lain'}.` };
  }
  if (p.status !== STATUS.MENUNGGU_APPROVAL) {
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}, tidak bisa dikonfirmasi.` };
  }
  if (!ubahStatus(db, p, { dari: STATUS.MENUNGGU_APPROVAL, ke: STATUS.DISETUJUI, aksi: 'DISETUJUI', ctx, setujui: true })) {
    const kini = getPesanan(db, p.id);
    return { ok: false, sudah: true, pesanan: kini, pesan: `PO ${p.no_po} barusan sudah diproses (${LABEL_STATUS[kini.status]}).` };
  }
  const pesanan = getPesanan(db, p.id);
  return { ok: true, pesanan, kartu: formatKartuPesanan(pesanan, { judul: '✅ *PO DIKONFIRMASI*' }) };
}

function tolakPesanan(db, input, alasan, ctx = {}) {
  const p = getPesanan(db, input);
  if (!p) return tidakKetemu(input);
  if (!infoAkses(p, ctx).operator) return { ok: false, ditolak: true, pesan: 'Yang bisa menolak PO hanya operator.' };
  if (p.status !== STATUS.MENUNGGU_APPROVAL) {
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}, tidak bisa ditolak. Kalau mau dihentikan, batalkan saja.` };
  }
  const catatan = alasan ? String(alasan).trim() : null;
  if (!ubahStatus(db, p, { dari: STATUS.MENUNGGU_APPROVAL, ke: STATUS.DITOLAK, aksi: 'DITOLAK', ctx, catatan })) {
    return { ok: false, pesan: `PO ${p.no_po} barusan sudah diproses.` };
  }
  const pesanan = getPesanan(db, p.id);
  return { ok: true, pesanan, alasan: catatan, kartu: formatKartuPesanan(pesanan, { judul: `❌ *PO DITOLAK*${catatan ? `: ${catatan}` : ''}` }) };
}

function batalkanPesanan(db, input, alasan, ctx = {}) {
  const p = getPesanan(db, input);
  if (!p) return tidakKetemu(input);
  const { operator, pemilik } = infoAkses(p, ctx);
  if (p.status === STATUS.DIKIRIM || p.status === STATUS.SELESAI) {
    const no = p.dokumen.map((d) => d.no_sj || d.no_inv).join(', ');
    const saran = p.status === STATUS.DIKIRIM ? ' Kalau sisanya tidak jadi dikirim, pakai tutup sisa PO.' : '';
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} sudah punya surat jalan ${no}. Batalkan pengirimannya dulu kalau memang batal.${saran}` };
  }
  const bolehDari = operator ? [STATUS.MENUNGGU_APPROVAL, STATUS.DISETUJUI] : pemilik ? [STATUS.MENUNGGU_APPROVAL] : [];
  if (!bolehDari.length) return { ok: false, ditolak: true, pesan: 'PO ini hanya bisa dibatalkan oleh operator atau sales yang membuatnya.' };
  if (!bolehDari.includes(p.status)) {
    const sebab = !operator && p.status === STATUS.DISETUJUI ? ' PO yang sudah dikonfirmasi hanya bisa dibatalkan operator.' : '';
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}, tidak bisa dibatalkan.${sebab}` };
  }
  const catatan = alasan ? String(alasan).trim() : null;
  if (!ubahStatus(db, p, { dari: bolehDari, ke: STATUS.DIBATALKAN, aksi: 'DIBATALKAN', ctx, catatan })) {
    return { ok: false, pesan: `PO ${p.no_po} barusan sudah diproses.` };
  }
  const pesanan = getPesanan(db, p.id);
  return { ok: true, pesanan, alasan: catatan, statusSebelum: p.status, kartu: formatKartuPesanan(pesanan, { judul: `🚫 *PO DIBATALKAN*${catatan ? `: ${catatan}` : ''}` }) };
}

// ========== UBAH ==========

function validasiItem(raw, satuan) {
  if (raw.qty != null && !qtySah(raw.qty, satuan)) {
    return `Qty untuk "${raw.produk}" tidak valid (${raw.qty}). Harus lebih dari 0, paling banyak ${MAKS_QTY}, dan bilangan bulat kecuali kg, gram, atau liter.`;
  }
  if (!raw.gratis && raw.harga != null && raw.harga !== '' && (!Number.isFinite(Number(raw.harga)) || Number(raw.harga) <= 0)) {
    return `Harga untuk "${raw.produk}" harus lebih dari 0.`;
  }
  return null;
}

function cocokkanAtauPesan(db, nama) {
  const m = cocokkanProduk(db, nama);
  if (m.status === 'COCOK') return { produk: m.hasil };
  if (m.status === 'AMBIGU') return { pesan: `Produk "${nama}" cocok ke beberapa pilihan: ${m.kandidat.map((k) => k.nama).join(', ')}. Yang mana?` };
  return { pesan: `Produk "${nama}" tidak dikenal di master.` };
}

/**
 * Ubah isi PO. Operator: selama belum ada dokumen. Sales pembuat: hanya selama menunggu konfirmasi.
 * Mengembalikan daftar perubahan yang mudah dibaca untuk dikabarkan ke pihak lain.
 */
function ubahPesanan(db, input, perubahan = {}, ctx = {}) {
  const p = getPesanan(db, input);
  if (!p) return tidakKetemu(input);
  const { operator, pemilik } = infoAkses(p, ctx);
  const bolehStatus = operator ? [STATUS.MENUNGGU_APPROVAL, STATUS.DISETUJUI] : pemilik ? [STATUS.MENUNGGU_APPROVAL] : [];
  if (!bolehStatus.length) return { ok: false, ditolak: true, pesan: 'PO ini hanya bisa diubah oleh operator atau sales yang membuatnya.' };
  if (!bolehStatus.includes(p.status)) {
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}, tidak bisa diubah lagi.${!operator ? ' Minta operator yang mengubah.' : ''}` };
  }
  const toko = getTokoById(db, p.toko_id);

  let items = p.items.map((it) => ({ produk_id: it.produk_id, produk: it.produk, qty: it.qty, satuan: it.satuan, harga: it.harga, gratis: it.harga === 0, kemasan: it.kemasan, isi_kemasan: it.isi_kemasan }));
  const daftarBaru = (perubahan.item || []).length ? perubahan.item : null;
  const satuanDiPo = (nama) => {
    const m = cocokkanProduk(db, nama).hasil;
    return p.items.find((it) => it.produk_id === m?.id)?.satuan || m?.satuan;
  };

  const semuaRaw = [...(daftarBaru || []), ...(perubahan.ubah_item || []), ...(perubahan.tambah_item || [])];
  for (const raw of semuaRaw) {
    const salah = validasiItem(raw, raw.satuan || satuanDiPo(raw.produk));
    if (salah) return { ok: false, pesan: salah };
  }

  const isiHarga = (produk, hargaInput) => {
    if (hargaInput != null && hargaInput !== '') return Math.round(Number(hargaInput));
    return cariHarga(db, toko, produk, null).harga;
  };

  if (daftarBaru) {
    items = [];
    for (const raw of daftarBaru) {
      const m = cocokkanAtauPesan(db, raw.produk);
      if (m.pesan) return { ok: false, pesan: m.pesan };
      items.push({ produk_id: m.produk.id, produk: m.produk.nama, qty: Number(raw.qty), satuan: rapikanSatuan(raw.satuan) || satuanDiPo(raw.produk) || 'Botol', harga: raw.gratis ? 0 : isiHarga(m.produk, raw.harga), gratis: raw.gratis, kemasan: raw.kemasan, isi_kemasan: raw.isi_kemasan });
    }
  } else {
    for (const nama of perubahan.hapus_item || []) {
      const m = cocokkanAtauPesan(db, nama);
      if (m.pesan) return { ok: false, pesan: m.pesan };
      items = items.filter((it) => it.produk_id !== m.produk.id);
    }
    for (const raw of [...(perubahan.ubah_item || []), ...(perubahan.tambah_item || [])]) {
      const m = cocokkanAtauPesan(db, raw.produk);
      if (m.pesan) return { ok: false, pesan: m.pesan };
      const ada = items.find((it) => it.produk_id === m.produk.id);
      if (ada) {
        if (raw.qty != null) ada.qty = Number(raw.qty);
        if (raw.harga != null && raw.harga !== '') ada.harga = Math.round(Number(raw.harga));
      } else {
        if (raw.qty == null) return { ok: false, pesan: `Qty untuk produk baru "${raw.produk}" belum disebut.` };
        items.push({ produk_id: m.produk.id, produk: m.produk.nama, qty: Number(raw.qty), satuan: rapikanSatuan(raw.satuan) || m.produk.satuan || 'Botol', harga: isiHarga(m.produk, raw.harga) });
      }
    }
  }

  if (!items.length) return { ok: false, pesan: 'PO tidak boleh kosong. Kalau memang tidak jadi, batalkan PO-nya.' };
  const tanpaHarga = items.filter((it) => !(it.harga > 0) && !it.gratis);
  if (tanpaHarga.length) return { ok: false, pesan: `Harga belum ada untuk: ${tanpaHarga.map((x) => x.produk).join(', ')}. Sebutkan harganya ya.` };

  const kolom = {};
  if (perubahan.tanggal_kirim) {
    const t = parseTanggalIndo(perubahan.tanggal_kirim, ctx.refDate || new Date());
    if (!t) return { ok: false, pesan: `Tanggal "${perubahan.tanggal_kirim}" tidak terbaca. Contoh: 23/12/2026 atau 23 des.` };
    if (t !== p.tanggal_kirim) kolom.tanggal_kirim = t;
  }
  if (perubahan.gudang) {
    const g = String(perubahan.gudang).trim().toUpperCase();
    if (!['DEPOK', 'KODAU'].includes(g)) return { ok: false, pesan: `Gudang "${perubahan.gudang}" tidak dikenal. Pilih DEPOK atau KODAU.` };
    if (g !== p.gudang) kolom.gudang = g;
  }
  if (perubahan.toko_id && perubahan.toko_id !== p.toko_id) kolom.toko_id = perubahan.toko_id;
  if (perubahan.catatan !== undefined && (perubahan.catatan || null) !== p.catatan) kolom.catatan = perubahan.catatan || null;
  if (perubahan.no_po_toko !== undefined && (perubahan.no_po_toko || null) !== p.no_po_toko) kolom.no_po_toko = perubahan.no_po_toko || null;

  // Susun ringkasan perubahan
  const ringkas = [];
  const lama = new Map(p.items.map((it) => [it.produk_id, it]));
  const baru = new Map(items.map((it) => [it.produk_id, it]));
  for (const it of items) {
    const l = lama.get(it.produk_id);
    if (!l) ringkas.push(`tambah ${it.produk} ${tampilQty(it.qty)} ${it.satuan}${it.harga ? ` × ${rupiah(it.harga)}` : ' gratis'}`);
    else {
      if (l.qty !== it.qty) ringkas.push(`${it.produk} qty ${tampilQty(l.qty)} jadi ${tampilQty(it.qty)}`);
      if (l.satuan !== it.satuan) ringkas.push(`${it.produk} satuan ${l.satuan} jadi ${it.satuan}`);
      if (l.harga !== it.harga) ringkas.push(`${it.produk} harga ${l.harga ? rupiah(l.harga) : 'gratis'} jadi ${it.harga ? rupiah(it.harga) : 'gratis'}`);
    }
  }
  for (const l of p.items) if (!baru.has(l.produk_id)) ringkas.push(`hapus ${l.produk}`);
  // barang yang sama di dua baris tidak kelihatan dari perbandingan per produk di atas
  const inti = (daftar) => JSON.stringify(daftar.map((it) => [it.produk_id, it.qty, it.satuan, it.harga]));
  if (!ringkas.length && inti(items) !== inti(p.items)) ringkas.push('rincian barang');
  if (kolom.toko_id) ringkas.push(`toko ${p.toko_nama} jadi ${getTokoById(db, kolom.toko_id).nama}`);
  if (kolom.tanggal_kirim) ringkas.push(`tanggal kirim ${tglDMY(p.tanggal_kirim)} jadi ${tglDMY(kolom.tanggal_kirim)}`);
  if (kolom.gudang) ringkas.push(`gudang ${p.gudang} jadi ${kolom.gudang}`);
  if ('catatan' in kolom) ringkas.push(`catatan: ${kolom.catatan || '(dikosongkan)'}`);
  if ('no_po_toko' in kolom) ringkas.push(`no PO toko: ${kolom.no_po_toko || '(dikosongkan)'}`);

  if (!ringkas.length) return { ok: false, sama: true, pesanan: p, pesan: 'Tidak ada yang berubah dari PO ini.' };

  const subtotal = items.reduce((acc, it) => acc + hitungTotal(it.qty, it.harga), 0);
  const tx = db.transaction(() => {
    const cek = db.prepare('SELECT status FROM pesanan WHERE id = ?').get(p.id);
    if (cek.status !== p.status) throw new Error('STATUS_BERUBAH');
    const set = ['subtotal = ?', 'updated_at = CURRENT_TIMESTAMP'];
    const val = [subtotal];
    for (const [k, v] of Object.entries(kolom)) {
      set.push(`${k} = ?`);
      val.push(v);
    }
    db.prepare(`UPDATE pesanan SET ${set.join(', ')} WHERE id = ?`).run(...val, p.id);
    db.prepare('DELETE FROM pesanan_item WHERE pesanan_id = ?').run(p.id);
    simpanItem(db, p.id, items);
    catatEvent(db, p.id, {
      aksi: 'DIUBAH',
      dari: p.status,
      ke: p.status,
      ctx,
      catatan: ringkas.join('; '),
      data: { sebelum: { items: p.items, subtotal: p.subtotal, tanggal_kirim: p.tanggal_kirim, gudang: p.gudang }, sesudah: { items, subtotal, ...kolom } },
    });
  });
  try {
    tx();
  } catch (err) {
    if (err.message === 'STATUS_BERUBAH') return { ok: false, pesan: `PO ${p.no_po} barusan berubah status, coba cek lagi.` };
    throw err;
  }

  const pesanan = getPesanan(db, p.id);
  return { ok: true, pesanan, perubahan: ringkas, kartu: formatKartuPesanan(pesanan, { judul: '✏️ *PO DIUBAH*', perubahan: ringkas }) };
}

// ========== DAFTAR ==========

function daftarPesanan(db, filter = {}) {
  const where = [];
  const val = [];
  const status = filter.status ? (Array.isArray(filter.status) ? filter.status : [filter.status]) : null;
  if (status?.length) {
    where.push(`status IN (${status.map(() => '?').join(',')})`);
    val.push(...status);
  }
  if (filter.toko_id) {
    where.push('toko_id = ?');
    val.push(filter.toko_id);
  }
  if (filter.sales_nomor) {
    where.push('sales_nomor = ?');
    val.push(filter.sales_nomor);
  }
  if (filter.dari) {
    where.push('tanggal_kirim >= ?');
    val.push(filter.dari);
  }
  if (filter.sampai) {
    where.push('tanggal_kirim <= ?');
    val.push(filter.sampai);
  }
  const limit = Math.min(Number(filter.limit) || 30, 100);
  const rows = db
    .prepare(`SELECT * FROM pesanan ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
    .all(...val, limit);
  return rows.map((r) => lengkapi(db, r));
}

function barisPesanan(p) {
  return `PO ${p.no_po} · ${p.toko_nama} · kirim ${tglDMY(p.tanggal_kirim)} · ${rupiah(p.subtotal)} · ${LABEL_STATUS[p.status] || p.status}${p.sales_nama ? ` · ${p.sales_nama}` : ''}`;
}

// ========== KARTU WA YANG MEMBAHAS PESANAN ==========

/** Ingat pesan WA yang membahas PO (dan opsional DO/invoice tertentu) supaya balasannya jelas targetnya. */
function catatPesanPesanan(db, pesananId, chatJid, pesanIds = [], ref = {}) {
  const stmt = db.prepare('INSERT OR IGNORE INTO pesanan_pesan (pesanan_id, chat_jid, pesan_id, pengiriman_id, invoice_id, pembayaran_id) VALUES (?, ?, ?, ?, ?, ?)');
  for (const id of pesanIds) if (id && chatJid) stmt.run(pesananId, chatJid, id, ref.pengirimanId ?? null, ref.invoiceId ?? null, ref.pembayaranId ?? null);
}

/** Pesanan yang dibahas pesan-pesan bot ini (dipakai saat orang membalas kartu PO). */
function cariPesananByPesan(db, pesanIds = []) {
  const ids = pesanIds.filter(Boolean);
  if (!ids.length) return [];
  const rows = db
    .prepare(`SELECT pesanan_id, MAX(pengiriman_id) AS pengiriman_id, MAX(invoice_id) AS invoice_id, MAX(pembayaran_id) AS pembayaran_id FROM pesanan_pesan WHERE pesan_id IN (${ids.map(() => '?').join(',')}) GROUP BY pesanan_id`)
    .all(...ids);
  return rows
    .map((r) => {
      const p = getPesanan(db, r.pesanan_id);
      return p ? { ...p, rujukan: { pengiriman_id: r.pengiriman_id, invoice_id: r.invoice_id, pembayaran_id: r.pembayaran_id } } : null;
    })
    .filter(Boolean);
}

module.exports = {
  STATUS,
  LABEL_STATUS,
  LABEL_TUKAR_FAKTUR,
  getDokumen,
  barisDokumen,
  PETUNJUK_APPROVAL,
  normalNoPo,
  buatNomorPo,
  getPesanan,
  getItems,
  catatEvent,
  riwayatPesanan,
  formatKartuPesanan,
  bolehLihat,
  infoAkses,
  simpanPesanan,
  mintaKonfirmasiUlang,
  buatPesananDariDraft,
  setujuiPesanan,
  tolakPesanan,
  batalkanPesanan,
  ubahPesanan,
  daftarPesanan,
  barisPesanan,
  catatPesanPesanan,
  cariPesananByPesan,
};
