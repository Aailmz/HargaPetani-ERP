// Bahan baku sampai hasil: pembelian -> diterima produksi -> diolah -> hasil dan expired. Satu pembelian bahan = satu batch;
// pembelian lain (botol, label) tercatat tanpa nomor batch. Hanya database dan hitungan, tampilannya di komunikasi/batch.js.
// Semua waktu WIB, "YYYY-MM-DD HH:MM".

const { normalTeks } = require('./normal');
const { bulatQty } = require('./satuan');

const KE_KG = { Kg: 1, Gram: 0.001, Ons: 0.1, Ton: 1000 };
const CAIRAN = ['Liter', 'Botol', 'Karton'];
const PEMBANDING = 5; // jumlah produksi sebelumnya yang dirata-rata

const kunci = (nama) => normalTeks(nama).split(' ').filter(Boolean).sort().join(' ');

// ========== BACA ==========

function lengkapi(db, p) {
  if (!p) return null;
  const sesi = db.prepare('SELECT * FROM produksi WHERE pembelian_id = ? ORDER BY id').all(p.id);
  for (const s of sesi) s.hasil = db.prepare('SELECT produk, qty, satuan FROM produksi_hasil WHERE produksi_id = ? ORDER BY id').all(s.id);
  return { ...p, items: db.prepare('SELECT * FROM pembelian_item WHERE pembelian_id = ? ORDER BY id').all(p.id), sesi, terbuka: sesi.find((s) => !s.selesai_at) || null };
}

const getBatch = (db, nomor) => lengkapi(db, db.prepare("SELECT * FROM pembelian WHERE batch = ? AND status = 'AKTIF'").get(Number(nomor)));
const getPembelian = (db, id) => lengkapi(db, db.prepare('SELECT * FROM pembelian WHERE id = ?').get(id));
const dariLaporan = (db, laporanId, kolom = 'beli_laporan_id') => lengkapi(db, db.prepare(`SELECT * FROM pembelian WHERE ${kolom} = ? AND status = 'AKTIF'`).get(laporanId));
const sesiLaporan = (db, laporanId, kolom) => db.prepare(`SELECT * FROM produksi WHERE ${kolom} = ?`).get(laporanId) || null;

/** filter: { dari, sampai, hanyaBatch, limit } */
function daftarPembelian(db, { dari, sampai, hanyaBatch = false, limit = 30 } = {}) {
  const where = ["status = 'AKTIF'"];
  const val = [];
  if (hanyaBatch) where.push('batch IS NOT NULL');
  if (dari) where.push('tanggal >= ?') && val.push(dari);
  if (sampai) where.push('tanggal <= ?') && val.push(sampai);
  return db.prepare(`SELECT * FROM pembelian WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...val, Math.min(limit, 100)).map((p) => lengkapi(db, p));
}

/** Batch yang masih perlu dilaporkan: belum diterima, atau belum pernah selesai diolah, atau sedang diolah. */
const batchBerjalan = (db, limit = 20) => daftarPembelian(db, { hanyaBatch: true, limit: 100 }).filter((p) => !p.diterima_at || !p.sesi.length || p.terbuka).slice(0, limit);

// ========== HITUNG ==========

const yangDiolah = (items) => items.filter((it) => !it.kemasan);
const kunciBahan = (p) => yangDiolah(p.items).map((it) => kunci(it.nama)).sort().join('|');

/** Bahan yang bisa diolah dalam kg: yang diterima dikurangi yang rusak. null kalau satuannya bukan timbangan. */
function kgBahan(items) {
  const bahan = yangDiolah(items);
  const sudahDatang = items.some((it) => it.qty_terima != null);
  const satuan = (it) => (it.qty_terima == null ? it.satuan : it.satuan_terima || it.satuan);
  if (!bahan.length || bahan.some((it) => !KE_KG[satuan(it)])) return null;
  // sudah dilaporkan datang: yang jumlahnya kosong berarti belum datang
  return bulatQty(bahan.reduce((a, it) => a + ((it.qty_terima ?? (sudahDatang ? 0 : it.qty)) - (it.rusak || 0)) * KE_KG[satuan(it)], 0));
}

/** Sisa bahan batch ini yang belum diolah di sesi lain. */
function sisaKg(p, kecualiSesiId = null) {
  const semua = kgBahan(p.items);
  if (semua === null) return null;
  return Math.max(0, bulatQty(semua - p.sesi.filter((s) => s.id !== kecualiSesiId && s.selesai_at).reduce((a, s) => a + (s.bahan_kg || 0), 0)));
}

/** { nilai, satuan } hasil per kg bahan. Kalau liter dan botol dua-duanya ada, literlah yang dihitung supaya tidak dobel. */
function perKg(hasil, bahanKg) {
  if (!(bahanKg > 0)) return null;
  const satuan = ['Liter', 'Botol', 'Kg', 'Pack'].find((s) => hasil.some((h) => h.satuan === s));
  if (!satuan) return null;
  return { satuan, nilai: Math.round((hasil.filter((h) => h.satuan === satuan).reduce((a, h) => a + h.qty, 0) / bahanKg) * 100) / 100 };
}

/** Rata-rata hasil per kg dari produksi sebelumnya dengan bahan dan satuan yang sama. null kalau belum ada. */
function rataPerKg(db, p, satuan, kecualiSesiId = null) {
  const bahan = kunciBahan(p);
  const nilai = [];
  for (const s of db.prepare('SELECT s.*, b.batch FROM produksi s JOIN pembelian b ON b.id = s.pembelian_id WHERE s.selesai_at IS NOT NULL AND s.bahan_kg > 0 ORDER BY s.selesai_at DESC, s.id DESC LIMIT 60').all()) {
    if (s.id === kecualiSesiId || nilai.length >= PEMBANDING) continue;
    const lain = getPembelian(db, s.pembelian_id);
    if (kunciBahan(lain) !== bahan) continue;
    const r = perKg(lain.sesi.find((x) => x.id === s.id).hasil, s.bahan_kg);
    if (r?.satuan === satuan) nilai.push(r.nilai);
  }
  return nilai.length ? { nilai: Math.round((nilai.reduce((a, b) => a + b, 0) / nilai.length) * 100) / 100, jumlah: nilai.length } : null;
}

const menit = (waktu) => Date.parse(`${waktu.replace(' ', 'T')}:00Z`) / 60000;
const durasiMenit = (mulai, selesai) => (mulai && selesai ? menit(selesai) - menit(mulai) : null);

/** Expired Elowrie: tanggal yang sama bulan berikutnya, atau akhir bulan kalau tanggalnya tidak ada (31 Jan -> 28 Feb). */
function tanggalExpired(tanggal) {
  const [y, m, d] = tanggal.slice(0, 10).split('-').map(Number);
  const akhir = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, akhir))).toISOString().slice(0, 10);
}
const adaExpired = (hasil) => hasil.some((h) => CAIRAN.includes(h.satuan));

/** Bahan di batch ini yang dimaksud. Satu-satunya bahan selalu cocok, karena orang sering cuma menulis "jeruknya". */
function cariBahan(items, nama) {
  if (items.length === 1) return items[0];
  const k = kunci(nama);
  const tepat = items.filter((it) => kunci(it.nama) === k);
  if (tepat.length) return tepat.length === 1 ? tepat[0] : null;
  const memuat = items.filter((it) => miripNama(it.nama, nama));
  return memuat.length === 1 ? memuat[0] : null;
}

/** "jeruknya" dan "Jeruk Medan": ada kata yang sama atau awalannya sama. */
function miripNama(a, b) {
  const [x, y] = [a, b].map((s) => kunci(s).split(' ').filter((w) => w.length > 2));
  return x.some((p) => y.some((q) => p.startsWith(q) || q.startsWith(p)));
}

// ========== TULIS ==========
// Semua dipanggil setelah laporannya terkirim, dan aman diulang untuk laporan yang sama (koreksi menimpa isinya).

function nomorBatchBaru(db) {
  db.prepare("INSERT INTO nomor_urut (jenis, periode, terakhir) VALUES ('BATCH', '-', 1) ON CONFLICT (jenis, periode) DO UPDATE SET terakhir = terakhir + 1").run();
  return db.prepare("SELECT terakhir FROM nomor_urut WHERE jenis = 'BATCH' AND periode = '-'").get().terakhir;
}

const sisipItem = (db, id, it) =>
  db.prepare('INSERT INTO pembelian_item (pembelian_id, nama, qty, satuan, harga, total, kemasan, qty_terima, satuan_terima, rusak) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, it.nama, it.qty, it.satuan, it.harga ?? null, it.total ?? null, it.kemasan ? 1 : 0, it.qty_terima ?? null, it.satuan_terima ?? null, it.rusak || 0);

/** Barang yang sama di catatan sebelumnya: namanya sama, atau sama-sama satu-satunya bahan. */
function barangLama(lama, baru, it) {
  const sama = lama.find((x) => kunci(x.nama) === kunci(it.nama));
  const [a, b] = [yangDiolah(lama), yangDiolah(baru)];
  return sama || (a.length === 1 && b.length === 1 && b[0] === it ? a[0] : null);
}

/** d: { batch, tanggal, supplier, total, items, catatan }. Koreksi mempertahankan jumlah yang sudah diterima. */
function simpanBeli(db, d, { laporanId, nomor, nama }) {
  return db.transaction(() => {
    const lama = dariLaporan(db, laporanId) || (d.batch ? getBatch(db, d.batch) : null);
    let id = lama?.id;
    if (lama) db.prepare('UPDATE pembelian SET tanggal = ?, supplier = ?, total = ?, catatan = ?, dibeli_nomor = ?, dibeli_nama = ?, beli_laporan_id = ? WHERE id = ?').run(d.tanggal, d.supplier, d.total, d.catatan, lama.dibeli_nomor || nomor, lama.dibeli_nama || nama, laporanId, id);
    else id = db.prepare('INSERT INTO pembelian (batch, tanggal, supplier, total, catatan, dibeli_nomor, dibeli_nama, beli_laporan_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(d.batch || null, d.tanggal, d.supplier, d.total, d.catatan, nomor, nama, laporanId).lastInsertRowid;
    db.prepare('DELETE FROM pembelian_item WHERE pembelian_id = ?').run(id);
    for (const it of d.items) {
      const { qty_terima = null, satuan_terima = null, rusak = 0 } = (lama && barangLama(lama.items, d.items, it)) || {};
      sisipItem(db, id, { ...it, qty_terima, satuan_terima, rusak });
    }
    return getPembelian(db, id);
  })();
}

/** d: { batch, items: [{ id?, nama, satuan, qty_terima, satuan_terima, rusak }], kondisi, waktu }. Batch yang belum ada pembeliannya dibuat dari sini. */
function simpanTerima(db, d, { laporanId, nama }) {
  return db.transaction(() => {
    let p = getBatch(db, d.batch);
    if (!p) {
      const id = db.prepare('INSERT INTO pembelian (batch, tanggal) VALUES (?, ?)').run(d.batch, d.waktu.slice(0, 10)).lastInsertRowid;
      for (const it of d.items) sisipItem(db, id, { ...it, qty: it.qty_terima });
      p = getPembelian(db, id);
    } else if (!p.beli_laporan_id) {
      // belum ada pembeliannya: isinya memang cuma dari laporan penerimaan ini
      db.prepare('DELETE FROM pembelian_item WHERE pembelian_id = ?').run(p.id);
      for (const it of d.items) sisipItem(db, p.id, { ...it, qty: it.qty_terima });
    } else for (const it of d.items) db.prepare('UPDATE pembelian_item SET qty_terima = ?, satuan_terima = ?, rusak = ? WHERE id = ?').run(it.qty_terima, it.satuan_terima, it.rusak || 0, it.id);
    db.prepare('UPDATE pembelian SET diterima_at = ?, diterima_nama = ?, kondisi = ?, terima_laporan_id = ? WHERE id = ?').run(d.waktu, nama, d.kondisi, laporanId, p.id);
    return getPembelian(db, p.id);
  })();
}

function simpanMulai(db, d, { laporanId, nama }) {
  const sesi = sesiLaporan(db, laporanId, 'mulai_laporan_id');
  if (sesi) db.prepare('UPDATE produksi SET mulai_at = ? WHERE id = ?').run(d.waktu, sesi.id);
  else db.prepare('INSERT INTO produksi (pembelian_id, mulai_at, mulai_nama, mulai_laporan_id) VALUES (?, ?, ?, ?)').run(getBatch(db, d.batch).id, d.waktu, nama, laporanId);
  return getBatch(db, d.batch);
}

/** d: { batch, sesiId, mulai, selesai, bahanKg, hasil, expired, catatan } */
function simpanSelesai(db, d, { laporanId, nama }) {
  return db.transaction(() => {
    const id = d.sesiId || db.prepare('INSERT INTO produksi (pembelian_id) VALUES (?)').run(getBatch(db, d.batch).id).lastInsertRowid;
    db.prepare('UPDATE produksi SET mulai_at = ?, selesai_at = ?, bahan_kg = ?, expired = ?, catatan = ?, selesai_nama = ?, selesai_laporan_id = ?, ingat_dekat_at = NULL, ingat_habis_at = NULL WHERE id = ?').run(d.mulai, d.selesai, d.bahanKg, d.expired, d.catatan, nama, laporanId, id);
    db.prepare('DELETE FROM produksi_hasil WHERE produksi_id = ?').run(id);
    for (const h of d.hasil) db.prepare('INSERT INTO produksi_hasil (produksi_id, produk, qty, satuan) VALUES (?, ?, ?, ?)').run(id, h.produk, h.qty, h.satuan);
    return getBatch(db, d.batch);
  })();
}

/** Laporannya ditarik. Mengembalikan pesan singkat, atau { tetap } kalau datanya sudah dipakai langkah berikutnya. */
function batalkan(db, aksi, laporanId) {
  if (aksi === 'BELI') {
    const p = dariLaporan(db, laporanId);
    if (!p) return null;
    if (p.diterima_at || p.sesi.length) return { pembelian: p, tetap: 'barangnya sudah diterima produksi' };
    db.prepare("UPDATE pembelian SET status = 'BATAL', batch = NULL WHERE id = ?").run(p.id);
    return { pembelian: p };
  }
  if (aksi === 'TERIMA') {
    const p = dariLaporan(db, laporanId, 'terima_laporan_id');
    if (!p) return null;
    if (p.sesi.length) return { pembelian: p, tetap: 'batchnya sudah mulai diolah' };
    db.prepare('UPDATE pembelian SET diterima_at = NULL, diterima_nama = NULL, kondisi = NULL, terima_laporan_id = NULL, status = ?, batch = ? WHERE id = ?').run(...(p.beli_laporan_id ? ['AKTIF', p.batch] : ['BATAL', null]), p.id);
    db.prepare('UPDATE pembelian_item SET qty_terima = NULL, satuan_terima = NULL, rusak = 0 WHERE pembelian_id = ?').run(p.id);
    return { pembelian: p };
  }
  const kolom = aksi === 'MULAI' ? 'mulai_laporan_id' : 'selesai_laporan_id';
  const s = sesiLaporan(db, laporanId, kolom);
  if (!s) return null;
  const p = getPembelian(db, s.pembelian_id);
  if (aksi === 'MULAI' && s.selesai_at) return { pembelian: p, tetap: 'produksinya sudah selesai' };
  db.transaction(() => {
    db.prepare('DELETE FROM produksi_hasil WHERE produksi_id = ?').run(s.id);
    // sesi yang dibuka lewat laporan mulai kembali berjalan
    if (aksi === 'SELESAI' && s.mulai_laporan_id) db.prepare('UPDATE produksi SET selesai_at = NULL, bahan_kg = NULL, expired = NULL, selesai_nama = NULL, selesai_laporan_id = NULL WHERE id = ?').run(s.id);
    else db.prepare('DELETE FROM produksi WHERE id = ?').run(s.id);
  })();
  return { pembelian: p };
}

// ========== EXPIRED ==========

/** Hasil produksi yang expired sampai tanggal itu. kolom: tanda sudah diingatkan ('ingat_dekat_at' atau 'ingat_habis_at'). */
function akanExpired(db, sampai, { kolom = null, dari = null } = {}) {
  return db
    .prepare(`SELECT s.id, s.pembelian_id FROM produksi s JOIN pembelian b ON b.id = s.pembelian_id WHERE b.status = 'AKTIF' AND s.expired <= ? ${dari ? 'AND s.expired >= ?' : ''} ${kolom ? `AND s.${kolom} IS NULL` : ''} ORDER BY s.expired, s.id`)
    .all(...[sampai, dari].filter(Boolean))
    .map((r) => { const p = getPembelian(db, r.pembelian_id); return { batch: p, sesi: p.sesi.find((s) => s.id === r.id) }; });
}
/** Harga per satuan terakhir untuk barang dan satuan yang sama, atau null. */
function hargaTerakhir(db, nama, satuan, kecualiId = null) {
  const rows = db.prepare("SELECT i.nama, i.harga FROM pembelian_item i JOIN pembelian p ON p.id = i.pembelian_id WHERE p.status = 'AKTIF' AND i.harga > 0 AND i.satuan = ? AND p.id IS NOT ? ORDER BY p.tanggal DESC, p.id DESC LIMIT 200").all(satuan, kecualiId);
  return rows.find((r) => kunci(r.nama) === kunci(nama))?.harga ?? null;
}

const tandaiDiingatkan = (db, id, kolom, waktu) => db.prepare(`UPDATE produksi SET ${kolom} = ? WHERE id = ?`).run(waktu, id);

module.exports = {
  getBatch, getPembelian, dariLaporan, sesiLaporan, daftarPembelian, batchBerjalan,
  kgBahan, sisaKg, perKg, rataPerKg, durasiMenit, tanggalExpired, adaExpired, cariBahan, miripNama,
  nomorBatchBaru, simpanBeli, simpanTerima, simpanMulai, simpanSelesai, batalkan,
  akanExpired, tandaiDiingatkan, hargaTerakhir,
};
