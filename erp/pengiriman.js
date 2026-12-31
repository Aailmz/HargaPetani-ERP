// Tahap 3: surat jalan (DO) terpisah dari invoice.
// PO dikonfirmasi -> DO dibuat (barang keluar gudang, stok terpotong) -> driver lapor barang diterima (foto + qty aktual)
// -> invoice terbit dengan qty yang diterima. PO boleh dikirim sebagian (beberapa DO); sisanya dikirim lagi atau ditutup.
// (BR-01, BR-02, BR-03, BR-10, BR-11, BR-12)

const fs = require('fs');
const path = require('path');
const { getTokoById, logPerubahan } = require('./master');
const { getPesanan, catatEvent, STATUS, LABEL_STATUS } = require('./pesanan');
const { TEMPO_HARI, buatNomorInvoice, buatNomorDo } = require('./nomor');
const { buatDokumenPengiriman, buatPdfSuratJalan, buatPdfInvoice } = require('./dokumen');
const { cocokkanProduk } = require('./match');
const { normalNomor, punyaPeran, daftarPengguna } = require('./pengguna');
const { bulatQty, tampilQty, tulisJumlah, adalahOngkir, qtySah, hitungTotal } = require('./satuan');
const { rupiah, tglDMY, hariIniWIB, geserHari, parseTanggalIndo } = require('../utils');

const STATUS_KIRIM = { DIKIRIM: 'DIKIRIM', DITERIMA: 'DITERIMA' };
/** Kenapa jumlah yang diterima toko beda dengan surat jalan. */
const ALASAN_SELISIH = { PECAH: 'pecah atau rusak', DITOLAK: 'ditolak toko', KURANG: 'jumlahnya memang kurang', LEBIH: 'terkirim lebih', LAINNYA: 'lainnya' };

const teksAlasan = (alasan, ket) => [alasan === 'LAINNYA' && ket ? null : ALASAN_SELISIH[alasan], ket].filter(Boolean).join(', ');

/** "Tidak diterima: Lemon Madu 2 (pecah atau rusak). Lebih dari surat jalan: Pure Lemon 1." Kosong kalau tidak ada selisih. */
function kalimatSelisih(selisih, { kembali = false } = {}) {
  const sebut = (daftar) => daftar.map((s) => `${s.produk} ${tampilQty(Math.abs(s.kirim - s.diterima))}${s.diterima < s.kirim && teksAlasan(s.alasan, s.ket) ? ` (${teksAlasan(s.alasan, s.ket)})` : ''}`).join(', ');
  const kurang = selisih.filter((s) => s.diterima < s.kirim);
  const lebih = selisih.filter((s) => s.diterima > s.kirim);
  return [kurang.length ? `Tidak diterima${kembali ? ' (kembali ke gudang)' : ''}: ${sebut(kurang)}` : null, lebih.length ? `Lebih dari surat jalan: ${sebut(lebih)}` : null].filter(Boolean).join('. ');
}

// ========== CARI ==========

function normalNoDok(input) {
  return String(input || '')
    .trim()
    .toUpperCase()
    .replace(/^(NO\.?|NOMOR)\s*/, '')
    .replace(/^(DO|SJ)\s+(?=\d)/, 'DO/')
    .replace(/\s+/g, '');
}

function itemsPengiriman(db, pengirimanId) {
  return db
    .prepare(`
      SELECT pi.*, pr.nama AS produk FROM pengiriman_item pi JOIN produk pr ON pr.id = pi.produk_id
      WHERE pi.pengiriman_id = ? ORDER BY pi.id
    `)
    .all(pengirimanId);
}

function invoiceDariPengiriman(db, pengirimanId) {
  return db.prepare("SELECT * FROM invoice WHERE pengiriman_id = ? AND status = 'TERBIT' ORDER BY id DESC LIMIT 1").get(pengirimanId) || null;
}

function lengkapiPengiriman(db, row) {
  if (!row) return null;
  const toko = getTokoById(db, row.toko_id);
  const pesanan = row.pesanan_id ? db.prepare('SELECT id, no_po, sales_nomor, sales_nama FROM pesanan WHERE id = ?').get(row.pesanan_id) : null;
  return {
    ...row,
    toko_nama: toko?.nama || '?',
    toko_kode: toko?.kode || null,
    no_po: pesanan?.no_po || null,
    sales_nomor: pesanan?.sales_nomor || null,
    sales_nama: pesanan?.sales_nama || null,
    items: itemsPengiriman(db, row.id),
    invoice: invoiceDariPengiriman(db, row.id),
  };
}

/**
 * Cari pengiriman dari nomor DO, nomor invoice, atau nomor PO (kalau PO itu hanya punya satu DO yang cocok).
 * opts.statusKirim: saring DO dari nomor PO (mis. hanya yang masih DIKIRIM).
 */
function getPengiriman(db, input, opts = {}) {
  if (input == null || input === '') return null;
  if (typeof input === 'number') return lengkapiPengiriman(db, db.prepare('SELECT * FROM pengiriman WHERE id = ?').get(input));
  const no = normalNoDok(input);
  let row = db.prepare("SELECT * FROM pengiriman WHERE no_sj = ? OR no_inv = ? ORDER BY (status = 'AKTIF') DESC, id DESC LIMIT 1").get(no, no);
  if (!row) {
    const iv = db.prepare('SELECT pengiriman_id FROM invoice WHERE no_inv = ? ORDER BY id DESC LIMIT 1').get(no);
    if (iv) row = db.prepare('SELECT * FROM pengiriman WHERE id = ?').get(iv.pengiriman_id);
  }
  if (!row) {
    const p = getPesanan(db, input);
    if (p) {
      const kandidat = db
        .prepare(`SELECT * FROM pengiriman WHERE pesanan_id = ? AND status = 'AKTIF' ${opts.statusKirim ? 'AND status_kirim = ?' : ''} ORDER BY id`)
        .all(...[p.id, ...(opts.statusKirim ? [opts.statusKirim] : [])]);
      if (kandidat.length === 1) row = kandidat[0];
      else if (kandidat.length > 1) return { ambigu: true, pesanan: p, kandidat: kandidat.map((k) => k.no_sj) };
    }
  }
  return lengkapiPengiriman(db, row);
}

function tidakKetemu(input) {
  return { ok: false, pesan: `Surat jalan / invoice "${input}" tidak ditemukan.` };
}

function pesanAmbigu(r) {
  return { ok: false, pesan: `PO ${r.pesanan.no_po} punya beberapa surat jalan: ${r.kandidat.join(', ')}. Sebutkan nomor DO-nya.`, kandidat: r.kandidat };
}

// ========== KARTU ==========

function formatKartuDo(pg, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  const st = pg.status === 'DIBATALKAN' ? 'Dibatalkan' : pg.status_kirim === STATUS_KIRIM.DITERIMA ? 'Diterima toko' : 'Dalam perjalanan';
  lines.push(`🚚 *${pg.no_sj}* · ${st}`);
  lines.push(`Toko: *${pg.toko_nama}*${pg.no_po ? ` · PO ${pg.no_po}` : ''}`);
  lines.push([`Tanggal: ${tglDMY(pg.tanggal)}`, `Gudang: ${pg.gudang}`, `Driver: ${pg.driver_nama || pg.driver_nomor || 'belum ditentukan'}`].join(' · '));
  if (opts.alamat) lines.push(`Alamat: ${opts.alamat}`);
  pg.items.forEach((it, i) => {
    const kirim = it.qty_kirim ?? it.qty;
    const diterima = pg.status_kirim === STATUS_KIRIM.DITERIMA && it.qty !== kirim ? ` → diterima ${tampilQty(it.qty)}${teksAlasan(it.alasan_selisih, it.ket_selisih) ? ` (${teksAlasan(it.alasan_selisih, it.ket_selisih)})` : ''}` : '';
    lines.push(`${i + 1}. ${it.produk} · ${tulisJumlah(it, kirim)}${diterima}`);
  });
  if (pg.status_kirim === STATUS_KIRIM.DITERIMA) {
    lines.push(`Diterima ${tglDMY(pg.tanggal_terima)}${pg.penerima ? ` oleh ${pg.penerima}` : ''}${pg.dilaporkan_oleh ? ` · dilaporkan ${pg.dilaporkan_oleh}` : ''}`);
    if (pg.invoice) lines.push(`🧾 Invoice *${pg.invoice.no_inv}* · ${rupiah(pg.invoice.subtotal)}${pg.invoice.jatuh_tempo ? ` · jatuh tempo ${tglDMY(pg.invoice.jatuh_tempo)}` : ''}`);
  }
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

const PETUNJUK_DRIVER =
  'Setelah barang diterima toko, *balas pesan ini* dengan foto surat jalan yang sudah ditandatangani. Kalau ada yang tidak diterima, tulis juga, contoh: "pure lemon 250 diterima 10".';

// ========== DRIVER ==========

/** Cari driver terdaftar dari nomor atau nama. */
function cariDriver(db, input) {
  if (!input) return { ok: true, driver: null };
  const semua = daftarPengguna(db, { peran: 'DRIVER' });
  const nomor = normalNomor(input);
  if (nomor) {
    const d = semua.find((u) => u.nomor === nomor);
    return d ? { ok: true, driver: d } : { ok: false, pesan: `Nomor ${nomor} belum terdaftar sebagai driver. Daftarkan dulu pakai peran driver.` };
  }
  const q = String(input).toLowerCase().trim();
  const cocok = semua.filter((u) => (u.nama || '').toLowerCase().includes(q));
  if (cocok.length === 1) return { ok: true, driver: cocok[0] };
  if (!cocok.length) {
    return { ok: false, pesan: `Driver "${input}" tidak ketemu.${semua.length ? ` Driver terdaftar: ${semua.map((u) => u.nama || u.nomor).join(', ')}.` : ' Belum ada driver terdaftar.'}` };
  }
  return { ok: false, pesan: `"${input}" cocok ke beberapa driver: ${cocok.map((u) => u.nama).join(', ')}. Sebutkan yang mana.` };
}

// ========== STATUS PO ==========

/**
 * Hitung ulang status PO dari DO-nya (dipanggil di dalam transaksi).
 * Tanpa DO aktif -> DISETUJUI; semua DO diterima dan tidak ada sisa (atau sisa ditutup) -> SELESAI; selain itu DIKIRIM.
 */
function sinkronStatusPesanan(db, pesananId, ctx = {}) {
  const p = getPesanan(db, pesananId);
  if (!p || ![STATUS.DISETUJUI, STATUS.DIKIRIM, STATUS.SELESAI].includes(p.status)) return p;
  let ke;
  if (!p.dokumen.length) ke = STATUS.DISETUJUI;
  else {
    const semuaDiterima = p.dokumen.every((d) => d.status_kirim !== STATUS_KIRIM.DIKIRIM);
    const adaSisa = p.items.some((it) => it.sisa > 0);
    ke = semuaDiterima && (!adaSisa || p.sisa_ditutup) ? STATUS.SELESAI : STATUS.DIKIRIM;
  }
  if (ke !== p.status) {
    db.prepare('UPDATE pesanan SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(ke, p.id);
    if (ke === STATUS.SELESAI) catatEvent(db, p.id, { aksi: 'SELESAI', dari: p.status, ke, ctx });
    else {
      // catat perpindahan status di event terakhir (DO dibuat / dibatalkan) supaya riwayat lengkap
      db.prepare('UPDATE pesanan_event SET status_dari = COALESCE(status_dari, ?), status_ke = ? WHERE id = (SELECT MAX(id) FROM pesanan_event WHERE pesanan_id = ?) AND status_ke IS NULL').run(p.status, ke, p.id);
    }
  }
  return getPesanan(db, p.id);
}

// ========== BUAT DO ==========

/** Datanya sudah tersimpan saat PDF dibuat, jadi PDF yang gagal tidak boleh membuat semuanya terlihat gagal. */
async function cobaPdf(buat) {
  try {
    return await buat();
  } catch (err) {
    console.error('❌ Buat PDF gagal:', err.message);
    return null;
  }
}

const pesanPdfGagal = (nomor) => `⚠️ Datanya sudah tercatat, tapi PDF-nya gagal dibuat. Coba minta "kirim ulang ${nomor}" sebentar lagi.`;

function dataDokumen(toko, pg, items, extra = {}) {
  return {
    nama_dokumen: toko.nama_dokumen || toko.nama,
    toko_nama: toko.nama,
    alamat: toko.alamat || '',
    jenis_toko: toko.jenis,
    tanggal: pg.tanggal,
    no_inv: pg.no_inv,
    no_sj: pg.no_sj,
    no_po_toko: pg.no_po_toko || '',
    driver_nama: pg.driver_nama,
    subtotal: pg.subtotal,
    items,
    ...extra,
  };
}

/**
 * Buat surat jalan (DO) dari PO yang sudah dikonfirmasi. Default: semua sisa PO; args.item untuk kirim sebagian.
 * Satu transaksi: pengiriman + item + histori harga + status PO.
 */
async function buatDo(db, input, args = {}, ctx = {}, opts = {}) {
  const p = getPesanan(db, input);
  if (!p) return { ok: false, pesan: `PO "${input}" tidak ditemukan.` };
  if (p.status === STATUS.SELESAI || (p.status === STATUS.DIKIRIM && (!p.ada_sisa || p.sisa_ditutup))) {
    return { ok: false, pesanan: p, pesan: `Semua barang PO ${p.no_po} sudah ada surat jalannya (${p.dokumen.map((d) => d.no_sj).join(', ')}). Pakai kirim ulang dokumen kalau perlu PDF-nya lagi.` };
  }
  if (![STATUS.DISETUJUI, STATUS.DIKIRIM].includes(p.status)) {
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}. Surat jalan baru bisa dibuat setelah PO dikonfirmasi operator.` };
  }
  const toko = getTokoById(db, p.toko_id);
  if (!toko?.kode) return { ok: false, pesan: `Toko ${p.toko_nama} belum punya kode, lengkapi dulu kodenya.` };

  // Item yang dikirim: default seluruh sisa
  const semuaSisa = p.items.filter((it) => it.sisa > 0).map((it) => ({ produk_id: it.produk_id, produk: it.produk, qty: it.sisa, satuan: it.satuan || 'Botol', harga: it.harga, kemasan: it.kemasan, isi_kemasan: it.isi_kemasan, sisa: it.sisa }));
  let kirim = semuaSisa;
  if (Array.isArray(args.item) && args.item.length) {
    const pilih = [];
    for (const raw of args.item) {
      const m = cocokkanProduk(db, raw.produk);
      const it = m.status === 'COCOK' ? semuaSisa.find((k) => k.produk_id === m.hasil.id) : null;
      if (!it) return { ok: false, pesan: `"${raw.produk}" tidak ada di sisa PO ${p.no_po}. Sisa: ${semuaSisa.map((k) => `${k.produk} ${tampilQty(k.qty)}`).join(', ')}.` };
      const qty = Number(raw.qty);
      if (!qtySah(raw.qty, it.satuan)) return { ok: false, pesan: `Qty ${it.produk} tidak valid.` };
      if (qty > it.sisa) return { ok: false, pesan: `${it.produk} di PO ${p.no_po} tinggal ${tampilQty(it.sisa)}. Kalau memang mau kirim lebih, ubah PO-nya dulu.` };
      pilih.push({ ...it, qty });
    }
    // ongkir ditagih di pengiriman pertama, bukan ditinggal sebagai sisa PO
    kirim = [...pilih, ...semuaSisa.filter((it) => adalahOngkir(it.produk) && !pilih.some((x) => x.produk_id === it.produk_id))];
  }
  if (!kirim.length) return { ok: false, pesan: `Tidak ada barang PO ${p.no_po} yang belum dikirim.` };

  const drv = cariDriver(db, args.driver);
  if (!drv.ok) return drv;

  const hariIni = hariIniWIB(ctx.refDate || new Date());
  let tanggal;
  if (args.tanggal) {
    tanggal = parseTanggalIndo(args.tanggal, ctx.refDate || new Date());
    if (!tanggal) return { ok: false, pesan: `Tanggal "${args.tanggal}" tidak terbaca.` };
  } else tanggal = p.tanggal_kirim > hariIni ? p.tanggal_kirim : hariIni;

  const oleh = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user';
  const sebagian = kirim.length < semuaSisa.length || kirim.some((it) => it.qty < it.sisa);
  let hasil = null;
  const tx = db.transaction(() => {
    const cek = db.prepare('SELECT status FROM pesanan WHERE id = ?').get(p.id);
    if (cek.status !== p.status) throw new Error('PESANAN_SUDAH_DIPROSES');
    const noDo = buatNomorDo(db, toko.kode, tanggal);
    const subtotal = kirim.reduce((a, it) => a + hitungTotal(it.qty, it.harga), 0);
    const r = db
      .prepare(`
        INSERT INTO pengiriman (
          tanggal, toko_id, gudang, no_po_toko, no_sj, no_inv, subtotal, status, catatan, sumber,
          dibuat_oleh_jid, dibuat_oleh_nama, pesanan_id, status_kirim, driver_nomor, driver_nama
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, 'AKTIF', ?, 'BOT', ?, ?, ?, 'DIKIRIM', ?, ?)
      `)
      .run(tanggal, toko.id, p.gudang, p.no_po_toko || null, noDo, subtotal, args.catatan || p.catatan || null, ctx.pengirimJid || null, ctx.pengirimNama || null, p.id, drv.driver?.nomor || null, drv.driver?.nama || null);
    const id = Number(r.lastInsertRowid);
    if (typeof opts.afterInsertHook === 'function') opts.afterInsertHook(id);

    const insItem = db.prepare("INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, qty_kirim, satuan, harga, total, kemasan, isi_kemasan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const insHarga = db.prepare("INSERT INTO harga (toko_id, produk_id, harga, tanggal, sumber) VALUES (?, ?, ?, ?, 'PENGIRIMAN')");
    for (const it of kirim) {
      insItem.run(id, it.produk_id, it.qty, it.qty, it.satuan, it.harga, hitungTotal(it.qty, it.harga), it.kemasan || null, it.isi_kemasan || null);
      if (it.harga > 0) insHarga.run(toko.id, it.produk_id, it.harga, tanggal); // sample gratis bukan harga jualnya
    }
    catatEvent(db, p.id, { aksi: 'DO_DIBUAT', dari: p.status, ctx, catatan: `${noDo}${sebagian ? ', sebagian' : ''}${drv.driver ? `, driver ${drv.driver.nama || drv.driver.nomor}` : ''}` });
    const pesanan = sinkronStatusPesanan(db, p.id, ctx);
    const pg = getPengiriman(db, id);
    logPerubahan(db, { oleh, aksi: 'BUAT_DO', tabel: 'pengiriman', rec_id: id, sesudah: { pengiriman: pg, no_po: p.no_po } });
    hasil = { pengiriman: pg, pesanan };
  });
  try {
    tx();
  } catch (err) {
    if (err.message === 'PESANAN_SUDAH_DIPROSES') return { ok: false, pesan: `PO ${p.no_po} barusan sudah diproses.` };
    throw err;
  }

  let pdf_sj = null;
  if (!opts.skipPdf) pdf_sj = await cobaPdf(() => buatPdfSuratJalan(dataDokumen(toko, hasil.pengiriman, hasil.pengiriman.items), opts.dirDokumen));
  if (pdf_sj) {
    db.prepare('UPDATE pengiriman SET pdf_sj = ? WHERE id = ?').run(pdf_sj, hasil.pengiriman.id);
    hasil.pengiriman.pdf_sj = pdf_sj;
  }

  const pg = hasil.pengiriman;
  const sisaLine = hasil.pesanan.ada_sisa
    ? `\nSisa PO belum dikirim: ${hasil.pesanan.items.filter((it) => it.sisa > 0).map((it) => `${it.produk} ${tampilQty(it.sisa)}`).join(', ')}`
    : '';
  return {
    ok: true,
    pesanan: hasil.pesanan,
    pengiriman: pg,
    items: pg.items,
    driver: drv.driver,
    sebagian,
    pdf_sj,
    alamat: toko.alamat || null,
    kartu: formatKartuDo(pg, { judul: '🚚 *SURAT JALAN (DO) DIBUAT*' }) + sisaLine + (pdf_sj || opts.skipPdf ? '' : `\n${pesanPdfGagal(pg.no_sj)}`),
  };
}

// ========== BARANG DITERIMA ==========

/**
 * Laporan barang diterima toko. Item yang tidak disebut dianggap diterima penuh.
 * qty = yang diterima (stok & rekap memakai ini; selisihnya dianggap kembali ke gudang). Invoice terbit dari qty diterima.
 * opts.bolehLebih: toko boleh menerima lebih dari surat jalan (hanya kalau stok tidak dihitung).
 */
async function laporTerima(db, input, args = {}, ctx = {}, opts = {}) {
  const pg = getPengiriman(db, input, { statusKirim: STATUS_KIRIM.DIKIRIM });
  if (!pg) return tidakKetemu(input);
  if (pg.ambigu) return pesanAmbigu(pg);
  if (pg.status !== 'AKTIF') return { ok: false, pesan: `Surat jalan ${pg.no_sj} sudah dibatalkan.` };
  if (pg.status_kirim === STATUS_KIRIM.DITERIMA) {
    return { ok: false, sudah: true, pengiriman: pg, pesan: `${pg.no_sj} sudah dilaporkan diterima${pg.dilaporkan_oleh ? ` oleh ${pg.dilaporkan_oleh}` : ''}${pg.invoice ? `, invoice ${pg.invoice.no_inv}` : ''}.` };
  }
  if (pg.status_kirim !== STATUS_KIRIM.DIKIRIM) return { ok: false, pesan: `${pg.no_sj || pg.no_inv} adalah data lama yang invoicenya sudah dibuat bersamaan.` };

  const peran = ctx.peran || [];
  const operator = punyaPeran(peran, 'OPERATOR');
  const pemilik = !!pg.sales_nomor && normalNomor(ctx.pengirimJid) === pg.sales_nomor;
  if (!operator && !punyaPeran(peran, 'DRIVER') && !pemilik) {
    return { ok: false, ditolak: true, pesan: 'Laporan barang diterima hanya dari driver, sales pemilik PO, atau operator.' };
  }

  // qty diterima per item (validasi dulu sebelum minta foto, supaya koreksi tidak bolak-balik)
  const terima = new Map(pg.items.map((it) => [it.id, it.qty_kirim ?? it.qty]));
  const alasan = new Map();
  for (const raw of args.item || []) {
    const m = cocokkanProduk(db, raw.produk);
    const it = m.status === 'COCOK' ? pg.items.find((x) => x.produk_id === m.hasil.id) : null;
    if (!it) return { ok: false, pesan: `"${raw.produk}" tidak ada di surat jalan ${pg.no_sj}.` };
    const q = Number(raw.qty);
    const maks = it.qty_kirim ?? it.qty;
    if (raw.qty == null || raw.qty === '' || (q > maks && !opts.bolehLebih) || !(q === 0 || qtySah(q, it.satuan))) return { ok: false, pesan: opts.bolehLebih ? `Qty diterima ${it.produk} tidak valid.` : `Qty diterima ${it.produk} harus 0 sampai ${tampilQty(maks)}.` };
    terima.set(it.id, q);
    const sebab = q > maks ? 'LEBIH' : ALASAN_SELISIH[raw.alasan] ? raw.alasan : null;
    if (q !== maks && (sebab || raw.ket)) alasan.set(it.id, { alasan: sebab, ket: raw.ket || null });
    else alasan.delete(it.id);
  }

  // semua barangnya ditolak: ongkirnya tidak ditagih sendirian
  const barang = pg.items.filter((it) => !adalahOngkir(it.produk));
  const adaDiterima = pg.items.some((it) => terima.get(it.id) > 0) && (!barang.length || barang.some((it) => terima.get(it.id) > 0));
  if (!adaDiterima) for (const it of pg.items) terima.set(it.id, 0);

  const foto = (opts.foto || []).filter(Boolean);
  if (!foto.length && !operator) {
    return { ok: false, perlu_foto: true, no_do: pg.no_sj, pesan: `Kirim foto surat jalan ${pg.no_sj} yang sudah ditandatangani toko ya, sebagai bukti terima.` };
  }

  const toko = getTokoById(db, pg.toko_id);
  const tanggal = hariIniWIB(ctx.refDate || new Date());
  const oleh = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user';
  // Tahap 5: toko konsinyasi juga ditagih saat terima; barangnya dicatat sebagai titipan (tukar faktur setelah habis).
  const konsinyasi = String(toko?.jenis || '').toUpperCase() === 'KONSINYASI';
  let hasil = null;

  try {
    db.transaction(() => {
      const cek = db.prepare('SELECT status, status_kirim FROM pengiriman WHERE id = ?').get(pg.id);
      if (cek.status !== 'AKTIF' || cek.status_kirim !== STATUS_KIRIM.DIKIRIM) throw new Error('SUDAH_DIPROSES');
      const upd = db.prepare('UPDATE pengiriman_item SET qty = ?, total = ?, alasan_selisih = ?, ket_selisih = ? WHERE id = ?');
      let subtotal = 0;
      for (const it of pg.items) {
        const q = terima.get(it.id);
        upd.run(q, hitungTotal(q, it.harga), alasan.get(it.id)?.alasan || null, alasan.get(it.id)?.ket || null, it.id);
        subtotal += hitungTotal(q, it.harga);
      }
      db.prepare(`
        UPDATE pengiriman SET status_kirim = 'DITERIMA', subtotal = ?, tanggal_terima = ?, diterima_at = CURRENT_TIMESTAMP,
          dilaporkan_oleh = ?, penerima = ?, foto_terima = ?, catatan_terima = ?, konsinyasi = ?
        WHERE id = ?
      `).run(subtotal, tanggal, oleh, args.penerima || null, foto.join('\n') || null, args.catatan || null, konsinyasi ? 1 : 0, pg.id);

      const selisih = pg.items
        .filter((it) => terima.get(it.id) !== (it.qty_kirim ?? it.qty))
        .map((it) => ({ produk: it.produk, kirim: it.qty_kirim ?? it.qty, diterima: terima.get(it.id), ...alasan.get(it.id) }));

      let invoice = null;
      if (subtotal > 0) {
        const noInv = buatNomorInvoice(db, toko.kode, tanggal);
        const r = db
          .prepare('INSERT INTO invoice (no_inv, pengiriman_id, pesanan_id, toko_id, tanggal, subtotal, dibuat_oleh_nama, sales_nomor, sales_nama, jenis, jatuh_tempo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(noInv, pg.id, pg.pesanan_id || null, pg.toko_id, tanggal, subtotal, oleh, pg.sales_nomor || null, pg.sales_nama || null, konsinyasi ? 'KONSINYASI' : 'PENGIRIMAN', geserHari(tanggal, TEMPO_HARI));
        db.prepare('UPDATE pengiriman SET no_inv = ? WHERE id = ?').run(noInv, pg.id);
        invoice = db.prepare('SELECT * FROM invoice WHERE id = ?').get(r.lastInsertRowid);
      }

      let pesanan = null;
      if (pg.pesanan_id) {
        const ket = selisih.length ? `. ${kalimatSelisih(selisih)}` : '';
        catatEvent(db, pg.pesanan_id, { aksi: 'DITERIMA', ctx, catatan: `${pg.no_sj}${ket}` });
        if (invoice) catatEvent(db, pg.pesanan_id, { aksi: 'INVOICE_TERBIT', ctx, catatan: invoice.no_inv });
        if (konsinyasi && subtotal > 0) catatEvent(db, pg.pesanan_id, { aksi: 'JADI_TITIPAN', ctx, catatan: `${pg.no_sj} jadi titipan konsinyasi` });
        pesanan = sinkronStatusPesanan(db, pg.pesanan_id, ctx);
      }
      const sesudah = getPengiriman(db, pg.id);
      logPerubahan(db, { oleh, aksi: 'LAPOR_TERIMA', tabel: 'pengiriman', rec_id: pg.id, sebelum: { items: pg.items }, sesudah: { items: sesudah.items, invoice } });
      hasil = { pengiriman: sesudah, invoice, pesanan, selisih, gratis: adaDiterima && !invoice, konsinyasi: konsinyasi && subtotal > 0 };
    })();
  } catch (err) {
    if (err.message === 'SUDAH_DIPROSES') return { ok: false, sudah: true, pesan: `${pg.no_sj} barusan sudah dilaporkan orang lain.` };
    throw err;
  }

  let pdf_inv = null;
  if (hasil.invoice && !opts.skipPdf) {
    const itemsInv = hasil.pengiriman.items.filter((it) => it.qty > 0);
    pdf_inv = await cobaPdf(() =>
      buatPdfInvoice(
        dataDokumen(toko, { ...hasil.pengiriman, tanggal: hasil.invoice.tanggal, no_inv: hasil.invoice.no_inv }, itemsInv, { jatuh_tempo: hasil.invoice.jatuh_tempo }),
        opts.dirDokumen,
      ),
    );
  }
  if (pdf_inv) {
    db.prepare('UPDATE invoice SET pdf = ? WHERE id = ?').run(pdf_inv, hasil.invoice.id);
    db.prepare('UPDATE pengiriman SET pdf_inv = ? WHERE id = ?').run(pdf_inv, hasil.pengiriman.id);
    hasil.invoice.pdf = pdf_inv;
  }

  const lines = [formatKartuDo(hasil.pengiriman, { judul: '✅ *BARANG DITERIMA TOKO*' })];
  if (hasil.selisih.length) lines.push(`⚠️ ${kalimatSelisih(hasil.selisih, { kembali: true })}`);
  if (hasil.invoice && !pdf_inv && !opts.skipPdf) lines.push(pesanPdfGagal(hasil.invoice.no_inv));
  if (!hasil.invoice) lines.push(hasil.gratis ? 'Semua barangnya gratis, jadi invoice tidak dibuat.' : 'Tidak ada barang yang diterima, jadi invoice tidak dibuat.');
  if (hasil.konsinyasi) lines.push('📦 Toko konsinyasi: barang jadi *titipan*. Tukar faktur setelah titipan DO ini habis (terjual/rusak); barang rusak yang diretur memotong invoice ini.');
  if (hasil.pesanan?.ada_sisa && !hasil.pesanan.sisa_ditutup) {
    lines.push(`Sisa PO ${hasil.pesanan.no_po} belum terkirim: ${hasil.pesanan.items.filter((it) => it.sisa > 0).map((it) => `${it.produk} ${tampilQty(it.sisa)}`).join(', ')}`);
  }
  return { ok: true, ...hasil, pdf_inv, kartu: lines.join('\n') };
}

// ========== TUTUP SISA PO ==========

/** Sisa PO tidak jadi dikirim (operator). PO jadi SELESAI kalau semua DO sudah diterima. */
function tutupSisaPesanan(db, input, alasan, ctx = {}) {
  const p = getPesanan(db, input);
  if (!p) return { ok: false, pesan: `PO "${input}" tidak ditemukan.` };
  if (!punyaPeran(ctx.peran || [], 'OPERATOR')) return { ok: false, ditolak: true, pesan: 'Yang bisa menutup sisa PO hanya operator.' };
  if (p.status !== STATUS.DIKIRIM || !p.ada_sisa) return { ok: false, pesanan: p, pesan: `PO ${p.no_po} tidak punya sisa yang menunggu dikirim (status ${LABEL_STATUS[p.status]}).` };
  if (p.sisa_ditutup) return { ok: false, pesanan: p, pesan: `Sisa PO ${p.no_po} memang sudah ditutup.` };
  const sisa = p.items.filter((it) => it.sisa > 0).map((it) => `${it.produk} ${tampilQty(it.sisa)}`);
  let pesanan;
  db.transaction(() => {
    db.prepare('UPDATE pesanan SET sisa_ditutup = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(p.id);
    catatEvent(db, p.id, { aksi: 'SISA_DITUTUP', ctx, catatan: [sisa.join(', '), alasan].filter(Boolean).join(': ') });
    pesanan = sinkronStatusPesanan(db, p.id, ctx);
  })();
  return { ok: true, pesanan, sisa, alasan: alasan || null, pesan: `Sisa PO ${p.no_po} (${sisa.join(', ')}) ditutup. Status sekarang: ${LABEL_STATUS[pesanan.status]}.` };
}

// ========== BATAL ==========

/**
 * BR-10: batalkan surat jalan (dan invoicenya kalau sudah terbit) secara lunak. Nomor tidak dipakai ulang (BR-03).
 * Stok otomatis kembali; status PO dihitung ulang.
 */
function batalkanPengiriman(db, noDok, alasan = '', ctx = {}) {
  if (!String(noDok || '').trim()) return { ok: false, pesan: 'Nomor surat jalan atau invoice wajib disebutkan.' };
  const sebelum = getPengiriman(db, noDok);
  if (!sebelum) return tidakKetemu(noDok);
  if (sebelum.ambigu) return pesanAmbigu(sebelum);
  const label = sebelum.no_sj || sebelum.no_inv;
  if (sebelum.status === 'DIBATALKAN') return { ok: false, pesan: `${label} memang sudah dibatalkan sebelumnya.` };

  const invoice = sebelum.invoice;
  if (invoice) {
    const bayar = db
      .prepare("SELECT DISTINCT b.no_bayar FROM pembayaran_alokasi a JOIN pembayaran b ON b.id = a.pembayaran_id WHERE a.invoice_id = ? AND b.status <> 'DIBATALKAN'")
      .all(invoice.id)
      .map((r) => r.no_bayar);
    if (bayar.length) {
      return { ok: false, pesan: `Invoice ${invoice.no_inv} sudah punya pembayaran (${bayar.join(', ')}). Batalkan pembayarannya dulu kalau memang salah.` };
    }
  }
  if (sebelum.konsinyasi && sebelum.status_kirim === STATUS_KIRIM.DITERIMA) {
    const masalah = require('./konsinyasi').cekBatalDoKonsinyasi(db, sebelum);
    if (masalah) return { ok: false, pesan: masalah };
  }
  const catatanBaru = [sebelum.catatan, alasan ? `Batal: ${alasan}` : 'Dibatalkan'].filter(Boolean).join(' | ');
  db.transaction(() => {
    db.prepare("UPDATE pengiriman SET status = 'DIBATALKAN', catatan = ? WHERE id = ?").run(catatanBaru, sebelum.id);
    if (invoice) {
      db.prepare("UPDATE invoice SET status = 'DIBATALKAN', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(invoice.id);
      db.prepare("UPDATE kwitansi SET status = 'DIBATALKAN' WHERE invoice_id = ? AND status = 'AKTIF'").run(invoice.id);
    }
    if (sebelum.pesanan_id) {
      const ket = [label, invoice && invoice.no_inv !== label ? `invoice ${invoice.no_inv}` : null, alasan].filter(Boolean).join(', ');
      const lama = db.prepare('SELECT status FROM pesanan WHERE id = ?').get(sebelum.pesanan_id).status;
      catatEvent(db, sebelum.pesanan_id, { aksi: 'DO_DIBATALKAN', dari: lama, ctx, catatan: ket });
      // barangnya perlu dikirim lagi, jadi sisa yang pernah ditutup dibuka kembali
      db.prepare('UPDATE pesanan SET sisa_ditutup = 0 WHERE id = ?').run(sebelum.pesanan_id);
      sinkronStatusPesanan(db, sebelum.pesanan_id, ctx);
    }
  })();
  const sesudah = getPengiriman(db, sebelum.id);
  logPerubahan(db, { oleh: ctx.pengirimNama || ctx.pengirimJid || 'user', aksi: 'BATALKAN_PENGIRIMAN', tabel: 'pengiriman', rec_id: sebelum.id, sebelum, sesudah });

  const tambahan = invoice
    ? ` Invoice ${invoice.no_inv} ikut dibatalkan${invoice.tukar_faktur !== 'BELUM' ? ' (padahal sudah diajukan tukar faktur, kabari tokonya)' : ''}.`
    : '';
  return {
    ok: true,
    pengiriman: sesudah,
    invoice_dibatalkan: invoice || null,
    pesan: `*${label}* sudah dibatalkan. Stok otomatis kembali dan nomor ini tidak dipakai ulang.${tambahan}`,
  };
}

// ========== KIRIM ULANG ==========

/** Ambil (atau buat ulang jika file hilang) PDF surat jalan dan invoice. */
async function ambilDokumenPengiriman(db, noDok, dirDokumen) {
  const pg = getPengiriman(db, noDok);
  if (!pg) return tidakKetemu(noDok);
  if (pg.ambigu) return pesanAmbigu(pg);
  const toko = getTokoById(db, pg.toko_id);
  const ada = (f) => f && fs.existsSync(f);

  // Data lama (tahap 1 / impor): invoice & SJ satu nomor, dibuat bersamaan
  if (!pg.status_kirim) {
    let { pdf_inv, pdf_sj } = pg;
    if (!ada(pdf_inv) || !ada(pdf_sj)) {
      const dok = await buatDokumenPengiriman(dataDokumen(toko, { ...pg, no_inv: pg.no_inv || pg.no_sj, no_sj: pg.no_sj || pg.no_inv }, pg.items), dirDokumen);
      ({ pdf_inv, pdf_sj } = dok);
      db.prepare('UPDATE pengiriman SET pdf_inv = ?, pdf_sj = ? WHERE id = ?').run(pdf_inv, pdf_sj, pg.id);
    }
    return { ok: true, pengiriman: pg, pdf_inv, pdf_sj };
  }

  let pdf_sj = pg.pdf_sj;
  if (!ada(pdf_sj)) {
    // surat jalan dicetak dengan qty kirim
    const itemsSj = pg.items.map((it) => ({ ...it, qty: it.qty_kirim ?? it.qty }));
    pdf_sj = await buatPdfSuratJalan(dataDokumen(toko, pg, itemsSj), dirDokumen);
    db.prepare('UPDATE pengiriman SET pdf_sj = ? WHERE id = ?').run(pdf_sj, pg.id);
  }
  let pdf_inv = null;
  if (pg.invoice) {
    pdf_inv = pg.invoice.pdf;
    const { jatuh_tempo, retur, terbayar } = pg.invoice;
    // format yang memuat sisa tagihan dicetak ulang kalau sisanya sudah berubah
    if (!ada(pdf_inv) || (jatuh_tempo && (retur || terbayar))) {
      pdf_inv = await buatPdfInvoice(
        dataDokumen(toko, { ...pg, tanggal: pg.invoice.tanggal, no_inv: pg.invoice.no_inv, subtotal: pg.invoice.subtotal }, pg.items.filter((it) => it.qty > 0), { jatuh_tempo, retur, terbayar }),
        dirDokumen
      );
      db.prepare('UPDATE invoice SET pdf = ? WHERE id = ?').run(pdf_inv, pg.invoice.id);
    }
  }
  return { ok: true, pengiriman: pg, pdf_inv, pdf_sj };
}

// ========== DAFTAR ==========

function daftarPengiriman(db, filter = {}) {
  const where = ["pg.status = 'AKTIF'", 'pg.status_kirim IS NOT NULL'];
  const val = [];
  if (filter.status_kirim) {
    where.push('pg.status_kirim = ?');
    val.push(filter.status_kirim);
  }
  if (filter.driver_nomor) {
    where.push('(pg.driver_nomor = ? OR pg.driver_nomor IS NULL)');
    val.push(filter.driver_nomor);
  }
  if (filter.sales_nomor) {
    where.push('p.sales_nomor = ?');
    val.push(filter.sales_nomor);
  }
  if (filter.toko_id) {
    where.push('pg.toko_id = ?');
    val.push(filter.toko_id);
  }
  const limit = Math.min(Number(filter.limit) || 30, 100);
  const rows = db
    .prepare(`SELECT pg.id FROM pengiriman pg LEFT JOIN pesanan p ON p.id = pg.pesanan_id WHERE ${where.join(' AND ')} ORDER BY pg.id DESC LIMIT ?`)
    .all(...val, limit);
  return rows.map((r) => getPengiriman(db, r.id));
}

function barisPengiriman(pg) {
  const st = pg.status_kirim === STATUS_KIRIM.DITERIMA ? `diterima ${tglDMY(pg.tanggal_terima)}` : 'dalam perjalanan';
  return `${pg.no_sj} · ${pg.toko_nama}${pg.no_po ? ` · PO ${pg.no_po}` : ''} · ${st}${pg.driver_nama ? ` · driver ${pg.driver_nama}` : ''}${pg.invoice ? ` · ${pg.invoice.no_inv}` : ''}`;
}

/**
 * Siapkan foto bukti dari lampiran chat (gambar saja). File baru disalin ke folder dokumen saat salin() dipanggil,
 * yaitu setelah laporannya berhasil; lampiran chat sendiri dihapus setelah pesan diproses.
 */
function siapkanFotoBukti(lampiran, dirDokumen, prefix) {
  const dir = path.join(dirDokumen || path.resolve(process.env.DIR_DOKUMEN || 'data/dokumen'), 'bukti');
  const stempel = Date.now();
  const rencana = (lampiran || [])
    .filter((l) => l?.path && /^image\//.test(l.mimetype || '') && !l.dipakai && fs.existsSync(l.path))
    .map((l, i) => ({ lampiran: l, tujuan: path.join(dir, `${String(prefix).replace(/[^A-Za-z0-9_-]/g, '_')}-${stempel}-${i + 1}${path.extname(l.path) || '.jpg'}`) }));
  return {
    paths: rencana.map((r) => r.tujuan),
    salin() {
      if (!rencana.length) return;
      fs.mkdirSync(dir, { recursive: true });
      for (const r of rencana) {
        try {
          fs.copyFileSync(r.lampiran.path, r.tujuan);
          r.lampiran.dipakai = true;
        } catch (err) {
          console.error('❌ Simpan foto bukti gagal:', err.message);
        }
      }
    },
  };
}

module.exports = {
  STATUS_KIRIM,
  ALASAN_SELISIH,
  kalimatSelisih,
  PETUNJUK_DRIVER,
  normalNoDok,
  getPengiriman,
  formatKartuDo,
  cariDriver,
  sinkronStatusPesanan,
  buatDo,
  laporTerima,
  tutupSisaPesanan,
  batalkanPengiriman,
  ambilDokumenPengiriman,
  daftarPengiriman,
  barisPengiriman,
  siapkanFotoBukti,
};
