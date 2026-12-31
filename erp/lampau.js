// Data lampau: riwayat grup PO dan Payment dari ekspor WhatsApp. Tabelnya terpisah dari pesanan dan pembayaran, supaya tagihan,
// stok, dan nomor dokumen yang berjalan tidak ikut berubah. Diisi scripts/muat-lampau.js, ditanyakan lewat komunikasi/lampau.js.

const { normalTeks } = require('./normal');

const TABEL = ['lampau_pasangan', 'lampau_po_item', 'lampau_po', 'lampau_pembayaran', 'lampau_dilewati', 'lampau_pesan']; // urutan hapus: anak dulu
const UANG_MASUK = ['Transfer', 'Setoran tunai']; // giro belum tentu cair, tagihan bukan uang

const S = { COCOK: 'Cocok', RAGU: 'Perlu konfirmasi', PO: 'PO belum ketemu pembayaran', BAYAR: 'Pembayaran belum ketemu PO', TANPA_PO: 'Pembayaran tanpa PO di grup', SALAH: 'Salah pasangan', SELESAI: 'Selesai' };
const STATUS_AWAL = [S.COCOK, S.RAGU, S.PO, S.BAYAR, S.TANPA_PO]; // dua sisanya hanya dari jawaban orang di sheet
const JAWABAN = ['Benar', 'Salah', 'Selesai'];

const teksCari = (...x) => ` ${normalTeks(x.filter(Boolean).join(' '))} `;

// ========== ISI ==========

/** Pesan kesalahan kalau isi filenya tidak utuh, supaya data yang sudah ada tidak terganti data rusak. */
function periksa(data) {
  for (const k of ['po', 'bayar', 'dilewati', 'pesan']) if (!Array.isArray(data?.[k])) return `Bagian "${k}" tidak ada di file.`;
  if (!data.po.length || !data.bayar.length || !data.pesan.length) return 'File ini tidak berisi PO, pembayaran, atau chat.';
  for (const [nama, baris] of [['po', data.po], ['bayar', data.bayar], ['pesan', data.pesan]]) {
    const ada = new Set();
    for (const x of baris) {
      if (!x.sumber || ada.has(x.sumber)) return `Sumber kosong atau dobel di "${nama}": ${x.sumber}`;
      ada.add(x.sumber);
    }
  }
  const kosong = data.po.find((p) => !Array.isArray(p.barang) || !p.barang.length);
  if (kosong) return `PO ${kosong.sumber} tidak punya barang.`;
  const asing = (data.pasangan || []).find((x) => !(x.po || x.bayar) || !STATUS_AWAL.includes(x.status)); // file lama belum punya pasangan
  return asing ? `Pasangan ${asing.kunci} tidak lengkap.` : null;
}

/** Mengganti seluruh data lampau dengan isi file, jadi aman dijalankan berulang. Tabel lain tidak disentuh. */
function muat(db, data) {
  const salah = periksa(data);
  if (salah) throw new Error(salah);
  const kolom = {
    lampau_pesan: ['sumber', 'grup', 'waktu', 'pengirim', 'teks', 'file', 'cari'],
    lampau_po: ['sumber', 'pesan', 'no_po', 'tanggal', 'toko', 'toko_chat', 'sales', 'kirim', 'total', 'cek', 'catatan', 'cara', 'tautan', 'sudah_ada', 'cari_toko', 'cari'],
    lampau_po_item: ['po', 'produk', 'kategori', 'qty', 'satuan', 'harga', 'asli', 'catatan', 'cari'],
    lampau_pembayaran: ['sumber', 'pesan', 'tanggal', 'toko', 'toko_chat', 'jenis', 'bank', 'nominal', 'untuk', 'nama', 'ref', 'cek', 'catatan', 'oleh', 'tautan', 'sudah_ada', 'cari_toko', 'cari'],
    lampau_dilewati: ['sumber', 'alasan', 'isi'],
    lampau_pasangan: ['kunci', 'po', 'bayar', 'toko', 'tanggal', 'nilai_po', 'dibayar', 'selisih', 'lama', 'keyakinan', 'status', 'alasan', 'hitung_po', 'hitung_bayar', 'cari_toko', 'cari'],
  };
  const po = new Map(data.po.map((p) => [p.sumber, p]));
  const bayar = new Map(data.bayar.map((b) => [b.sumber, b]));
  const sisip = Object.fromEntries(Object.entries(kolom).map(([t, k]) => {
    const st = db.prepare(`INSERT INTO ${t} (${k.join(', ')}) VALUES (${k.map((x) => `@${x}`).join(', ')})`);
    return [t, (x) => st.run(Object.fromEntries(k.map((n) => [n, x[n] ?? null])))];
  }));
  db.transaction(() => {
    for (const t of TABEL) db.exec(`DELETE FROM ${t}`);
    for (const p of data.pesan) sisip.lampau_pesan({ ...p, cari: teksCari(p.teks, p.pengirim) });
    for (const p of data.po) {
      sisip.lampau_po({ ...p, cari_toko: teksCari(p.toko, p.toko_chat), cari: teksCari(p.no_po, p.sumber, p.sales, p.catatan, p.cek) });
      for (const b of p.barang) sisip.lampau_po_item({ ...b, po: p.sumber, cari: teksCari(b.produk, b.asli, b.kategori) });
    }
    for (const b of data.bayar) sisip.lampau_pembayaran({ ...b, cari_toko: teksCari(b.toko, b.toko_chat), cari: teksCari(b.untuk, b.nama, b.ref, b.bank, b.catatan, b.oleh) });
    for (const d of data.dilewati) sisip.lampau_dilewati(d);
    for (const x of data.pasangan || []) {
      const [p, b] = [po.get(x.po) || {}, bayar.get(x.bayar) || {}];
      sisip.lampau_pasangan({ ...x, tanggal: p.tanggal || b.tanggal, cari_toko: teksCari(x.toko, p.toko_chat, b.toko_chat), cari: teksCari(p.no_po, p.sumber, p.sales, b.sumber, b.untuk, b.nama, b.ref) });
    }
  })();
  return jumlah(db);
}

function jumlah(db) {
  const n = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  return { po: n('lampau_po'), barang: n('lampau_po_item'), pembayaran: n('lampau_pembayaran'), dilewati: n('lampau_dilewati'), chat: n('lampau_pesan'), pasangan: n('lampau_pasangan') };
}

/** { dari, sampai } tanggal chat yang tersimpan, atau null kalau data lampau belum dimuat. */
function rentang(db) {
  const r = db.prepare('SELECT substr(MIN(waktu), 1, 10) AS dari, substr(MAX(waktu), 1, 10) AS sampai FROM lampau_pesan').get();
  return r.dari ? r : null;
}

// ========== CARI ==========

/** Setiap kata harus ada, cocok dari awal kata: "lemon mad" cocok dengan "Lemon Madu", "ate" tidak cocok dengan "Sate". */
function syaratKata(kolom, teks) {
  const kata = normalTeks(teks).split(' ').filter(Boolean);
  return { sql: kata.map(() => `${kolom} LIKE ? ESCAPE '\\'`), isi: kata.map((k) => `% ${k.replace(/[\\%_]/g, '\\$&')}%`) };
}

function susunSyarat(bagian) {
  const pakai = bagian.filter(Boolean);
  return { where: pakai.flatMap((b) => b.sql).map((s) => `(${s})`).join(' AND ') || '1', isi: pakai.flatMap((b) => b.isi) };
}

const tgl = (kolom, { dari, sampai }) => ({ sql: [...(dari ? [`${kolom} >= ?`] : []), ...(sampai ? [`${kolom} <= ?`] : [])], isi: [dari, sampai].filter(Boolean) });
const hanyaCek = (kolom, ya) => (ya ? { sql: [`${kolom} IS NOT NULL`], isi: [] } : null);

function syaratPo({ toko, produk, kata, perluCek, ...f }) {
  return susunSyarat([
    toko && syaratKata('p.cari_toko', toko),
    produk && syaratKata('i.cari', produk),
    kata && syaratKata('p.cari', kata), // nomor PO, sales, atau catatan
    tgl('p.tanggal', f),
    hanyaCek('p.cek', perluCek),
  ]);
}

function syaratBayar({ toko, kata, nominal, perluCek, ...f }) {
  return susunSyarat([
    toko && syaratKata('b.cari_toko', toko),
    kata && syaratKata('b.cari', kata),
    nominal && { sql: ['b.nominal = ?'], isi: [nominal] },
    tgl('b.tanggal', f),
    hanyaCek('b.cek', perluCek),
  ]);
}

/** PO yang cocok, terbaru dulu, dengan SEMUA barangnya (juga kalau dicari per produk). */
function cariPo(db, filter, limit = 20) {
  const { where, isi } = syaratPo(filter);
  const dari = `FROM lampau_po p JOIN lampau_po_item i ON i.po = p.sumber WHERE ${where}`;
  const total = db.prepare(`SELECT COUNT(DISTINCT p.sumber) AS n ${dari}`).get(...isi).n;
  const rows = db.prepare(`SELECT DISTINCT p.* ${dari} ORDER BY p.tanggal DESC, p.sumber DESC LIMIT ?`).all(...isi, limit);
  const barang = db.prepare('SELECT * FROM lampau_po_item WHERE po = ? ORDER BY id');
  return { total, rows: rows.map((p) => ({ ...p, barang: barang.all(p.sumber) })) };
}

function cariBayar(db, filter, limit = 20) {
  const { where, isi } = syaratBayar(filter);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM lampau_pembayaran b WHERE ${where}`).get(...isi).n;
  return { total, rows: db.prepare(`SELECT b.* FROM lampau_pembayaran b WHERE ${where} ORDER BY b.tanggal DESC, b.sumber DESC LIMIT ?`).all(...isi, limit) };
}

function cariChat(db, { kata, grup, dari, sampai }, limit = 20) {
  const { where, isi } = susunSyarat([kata && syaratKata('cari', kata), grup && { sql: ['grup = ?'], isi: [grup] }, tgl('substr(waktu, 1, 10)', { dari, sampai })]);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM lampau_pesan WHERE ${where}`).get(...isi).n;
  return { total, rows: db.prepare(`SELECT sumber, grup, waktu, pengirim, teks, file FROM lampau_pesan WHERE ${where} ORDER BY waktu DESC, sumber DESC LIMIT ?`).all(...isi, limit) };
}

// ========== REKAP ==========

const PER_PO = { TOKO: 'p.toko', PRODUK: 'i.produk', BULAN: 'substr(p.tanggal, 1, 7)', TOTAL: "'Total'" };
const PER_BAYAR = { TOKO: 'b.toko', BULAN: 'substr(b.tanggal, 1, 7)', TOTAL: "'Total'" };

/** qty dijumlah per satuan. nilai hanya dari barang yang harganya tertulis; tanpa_harga = PO yang nilainya belum lengkap. */
function rekapPo(db, filter, per = 'TOTAL', limit = 40) {
  const { where, isi } = syaratPo(filter);
  const k = PER_PO[per];
  const dari = `FROM lampau_po p JOIN lampau_po_item i ON i.po = p.sumber WHERE ${where}`;
  const rows = db.prepare(`
    SELECT ${k} AS nama, COUNT(DISTINCT p.sumber) AS po, COALESCE(ROUND(SUM(i.qty * i.harga)), 0) AS nilai,
      COUNT(DISTINCT CASE WHEN i.harga IS NULL OR i.qty IS NULL THEN p.sumber END) AS tanpa_harga, MIN(p.tanggal) AS pertama, MAX(p.tanggal) AS terakhir
    ${dari} GROUP BY ${k} ORDER BY ${per === 'BULAN' ? 'nama DESC' : 'po DESC, nama'}`).all(...isi);
  const qty = db.prepare(`SELECT ${k} AS nama, i.satuan, SUM(i.qty) AS qty ${dari} AND i.qty IS NOT NULL AND i.kategori <> 'Ongkir' GROUP BY ${k}, i.satuan ORDER BY qty DESC`).all(...isi);
  return { total: rows.length, rows: rows.slice(0, limit).map((r) => ({ ...r, qty: qty.filter((q) => q.nama === r.nama).map(({ satuan, qty: n }) => ({ satuan, qty: n })) })) };
}

function rekapBayar(db, filter, per = 'TOTAL', limit = 40) {
  const { where, isi } = syaratBayar(filter);
  const k = PER_BAYAR[per];
  const masuk = `b.jenis IN (${UANG_MASUK.map((x) => `'${x}'`).join(', ')})`;
  const rows = db.prepare(`
    SELECT ${k} AS nama, SUM(${masuk}) AS pembayaran, COALESCE(SUM(CASE WHEN ${masuk} THEN b.nominal END), 0) AS uang_masuk,
      COALESCE(SUM(CASE WHEN b.jenis = 'Cek giro' THEN b.nominal END), 0) AS cek_giro, SUM(b.nominal IS NULL) AS tanpa_nominal, MIN(b.tanggal) AS pertama, MAX(b.tanggal) AS terakhir
    FROM lampau_pembayaran b WHERE ${where} GROUP BY ${k} ORDER BY ${per === 'BULAN' ? 'nama DESC' : 'uang_masuk DESC, nama'}`).all(...isi);
  return { total: rows.length, rows: rows.slice(0, limit) };
}

// ========== PASANGAN PO DAN PEMBAYARAN ==========

/** Mengganti salinan konfirmasi dengan isi sheet. baris: [{ kunci, jawaban, catatan }] */
function simpanKonfirmasi(db, baris) {
  const sisip = db.prepare('INSERT OR REPLACE INTO lampau_konfirmasi (kunci, jawaban, catatan) VALUES (?, ?, ?)');
  db.transaction(() => {
    db.exec('DELETE FROM lampau_konfirmasi');
    for (const { kunci, jawaban, catatan } of baris) {
      const j = JAWABAN.find((x) => x.toLowerCase() === String(jawaban || '').trim().toLowerCase()) || null;
      if (kunci && (j || catatan)) sisip.run(kunci, j, catatan || null);
    }
  })();
}

// Aturannya sama dengan rumus kolom Status di sheet
const PASANGAN = `(
  SELECT x.*, k.jawaban, k.catatan AS catatan_konfirmasi, CASE
    WHEN k.jawaban = 'Salah' THEN '${S.SALAH}'
    WHEN k.jawaban = 'Selesai' THEN '${S.SELESAI}'
    WHEN k.jawaban = 'Benar' AND x.status = '${S.RAGU}' THEN '${S.COCOK}'
    ELSE x.status END AS status_akhir
  FROM lampau_pasangan x LEFT JOIN lampau_konfirmasi k ON k.kunci = x.kunci) x`;

function syaratPasangan({ toko, produk, kata, nominal, status, ...f }) {
  const barang = produk && syaratKata('i.cari', produk);
  return susunSyarat([
    toko && syaratKata('x.cari_toko', toko),
    barang && { sql: [`EXISTS (SELECT 1 FROM lampau_po_item i WHERE i.po = x.po AND ${barang.sql.join(' AND ') || '1'})`], isi: barang.isi },
    kata && syaratKata('x.cari', kata),
    // nominal di bukti, bagian untuk PO ini, atau nilai PO-nya
    nominal && { sql: ['x.dibayar = ? OR x.nilai_po = ? OR x.bayar IN (SELECT sumber FROM lampau_pembayaran WHERE nominal = ?)'], isi: [nominal, nominal, nominal] },
    status && { sql: ['x.status_akhir = ?'], isi: [status] },
    tgl('x.tanggal', f),
  ]);
}

function cariPasangan(db, filter, limit = 20) {
  const { where, isi } = syaratPasangan(filter);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${PASANGAN} WHERE ${where}`).get(...isi).n;
  const rows = db.prepare(`
    SELECT x.*, p.tanggal AS tgl_po, p.no_po, p.sales, p.sudah_ada AS po_tercatat, b.tanggal AS tgl_bayar, b.nominal, b.jenis, b.untuk, b.tautan, b.sudah_ada AS bayar_tercatat
    FROM ${PASANGAN} LEFT JOIN lampau_po p ON p.sumber = x.po LEFT JOIN lampau_pembayaran b ON b.sumber = x.bayar
    WHERE ${where} ORDER BY x.tanggal DESC, x.po DESC, b.tanggal LIMIT ?`).all(...isi, limit);
  const barang = db.prepare("SELECT * FROM lampau_po_item WHERE po = ? AND kategori <> 'Ongkir' ORDER BY id");
  return { total, rows: rows.map((x) => ({ ...x, barang: x.po ? barang.all(x.po) : [] })) };
}

const PER_PASANGAN = { TOKO: 'x.toko', BULAN: 'substr(x.tanggal, 1, 7)', TOTAL: "'Total'" };

/**
 * Sama dengan tab rekap di sheet: uang_masuk = beres + ragu + bayar_belum + tanpa_po. Pasangan yang dijawab "Salah" kembali jadi PO
 * yang belum ketemu pembayarannya dan pembayaran yang belum ketemu PO-nya.
 */
function rekapPasangan(db, filter, per = 'TOTAL', limit = 40) {
  const { where, isi } = syaratPasangan(filter);
  const k = PER_PASANGAN[per];
  const jml = (kolom, ...status) => `COALESCE(SUM(CASE WHEN x.status_akhir IN (${status.map((s) => `'${s}'`).join(', ')}) THEN ${kolom} END), 0)`;
  const rows = db.prepare(`
    SELECT ${k} AS nama, SUM(x.hitung_po) AS po, COALESCE(SUM(x.nilai_po), 0) AS nilai_po, SUM(x.hitung_po = 1 AND x.nilai_po IS NULL) AS tanpa_harga,
      COALESCE(SUM(x.dibayar), 0) AS uang_masuk, ${jml('x.dibayar', S.COCOK, S.SELESAI)} AS beres,
      ${jml('1', S.RAGU)} AS ragu, ${jml('x.dibayar', S.RAGU)} AS ragu_rp,
      ${jml('x.hitung_po', S.PO, S.SALAH)} AS po_belum, ${jml('x.nilai_po', S.PO, S.SALAH)} AS po_belum_rp,
      ${jml('x.dibayar', S.BAYAR, S.SALAH)} AS bayar_belum, ${jml('x.dibayar', S.TANPA_PO)} AS tanpa_po,
      ROUND(AVG(CASE WHEN x.status_akhir = '${S.COCOK}' THEN x.lama END)) AS lama
    FROM ${PASANGAN} WHERE ${where} GROUP BY ${k} ORDER BY ${per === 'BULAN' ? 'nama DESC' : 'uang_masuk DESC, nilai_po DESC, nama'}`).all(...isi);
  return { total: rows.length, rows: rows.slice(0, limit) };
}

/** Tanggal PO paling awal yang ikut dicocokkan, atau null kalau pasangannya belum dimuat. */
const pasanganSejak = (db) => db.prepare('SELECT COALESCE(MIN(CASE WHEN status = ? THEN tanggal END), MIN(tanggal)) AS t FROM lampau_pasangan').get(S.PO).t;

module.exports = {
  muat, periksa, jumlah, rentang, cariPo, cariBayar, cariChat, rekapPo, rekapBayar, PER_PO, PER_BAYAR,
  STATUS_PASANGAN: S, simpanKonfirmasi, cariPasangan, rekapPasangan, pasanganSejak, PER_PASANGAN,
};
