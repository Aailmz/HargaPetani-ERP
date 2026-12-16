// Skema tabel ERP (SQLite) — PRD Bagian 5
// Uang disimpan integer rupiah, qty integer, tanggal format YYYY-MM-DD.

const DDL = `
CREATE TABLE IF NOT EXISTS gudang (
  kode TEXT PRIMARY KEY,
  nama TEXT,
  alamat TEXT
);

CREATE TABLE IF NOT EXISTS toko (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kode TEXT UNIQUE,
  nama TEXT NOT NULL,
  nama_dokumen TEXT,
  nama_norm TEXT NOT NULL UNIQUE,
  alamat TEXT,
  kota TEXT,
  jenis TEXT NOT NULL DEFAULT 'LAINNYA',
  smd TEXT,
  kode_pm TEXT,
  grup TEXT,
  aktif INTEGER DEFAULT 1,
  sumber TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS toko_alias (
  alias_norm TEXT PRIMARY KEY,
  toko_id INTEGER NOT NULL REFERENCES toko(id)
);

CREATE TABLE IF NOT EXISTS produk (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nama TEXT NOT NULL,
  nama_norm TEXT NOT NULL UNIQUE,
  varian TEXT,
  ukuran_ml INTEGER,
  satuan TEXT DEFAULT 'Botol',
  hpp INTEGER,
  aktif INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS produk_alias (
  alias_norm TEXT PRIMARY KEY,
  produk_id INTEGER NOT NULL REFERENCES produk(id)
);

CREATE TABLE IF NOT EXISTS harga (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  harga INTEGER NOT NULL,
  tanggal TEXT NOT NULL,
  sumber TEXT
);
CREATE INDEX IF NOT EXISTS idx_harga ON harga(toko_id, produk_id, tanggal);

CREATE TABLE IF NOT EXISTS pengiriman (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  gudang TEXT NOT NULL REFERENCES gudang(kode),
  no_po_toko TEXT,
  no_sj TEXT,
  no_inv TEXT,
  subtotal INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'AKTIF',
  catatan TEXT,
  entri_id INTEGER REFERENCES entri(id),
  sumber TEXT NOT NULL DEFAULT 'BOT',
  dibuat_oleh_jid TEXT,
  dibuat_oleh_nama TEXT,
  pdf_inv TEXT,
  pdf_sj TEXT,
  sheet_row INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inv
  ON pengiriman(no_inv)
  WHERE no_inv IS NOT NULL AND status = 'AKTIF' AND sumber = 'BOT';

CREATE TABLE IF NOT EXISTS pengiriman_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pengiriman_id INTEGER NOT NULL REFERENCES pengiriman(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  qty INTEGER NOT NULL,
  satuan TEXT NOT NULL DEFAULT 'Botol',
  harga INTEGER NOT NULL,
  total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS stok_masuk (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tanggal TEXT NOT NULL,
  gudang TEXT NOT NULL REFERENCES gudang(kode),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  qty INTEGER NOT NULL,
  harga INTEGER,
  no_po_vendor TEXT,
  no_sj_vendor TEXT,
  sumber TEXT,
  catatan TEXT
);

CREATE TABLE IF NOT EXISTS stok_awal (
  gudang TEXT NOT NULL,
  produk_id INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  tanggal TEXT NOT NULL,
  PRIMARY KEY (gudang, produk_id)
);

CREATE TABLE IF NOT EXISTS nomor_urut (
  jenis TEXT NOT NULL,
  periode TEXT NOT NULL,
  terakhir INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (jenis, periode)
);

CREATE TABLE IF NOT EXISTS draft_pengiriman (
  chat_key TEXT PRIMARY KEY,
  isi_json TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS log_perubahan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  waktu TEXT DEFAULT CURRENT_TIMESTAMP,
  oleh TEXT,
  aksi TEXT,
  tabel TEXT,
  rec_id INTEGER,
  sebelum_json TEXT,
  sesudah_json TEXT
);
`;

const SEED_GUDANG = [
  {
    kode: 'KODAU',
    nama: 'Gudang Kodau (Aljabar)',
    alamat: 'Jl. Raya Kodau No.7, RT.003 RW.001, Kel. Jatimekar, Kec. Jatiasih, Kota Bekasi',
  },
  {
    kode: 'DEPOK',
    nama: 'Gudang Depok (Orchid)',
    alamat: 'Ruko Orchid Green Village No.2, Jl. Palakali, Tanah Baru, Kec. Beji, Kota Depok, 16424',
  },
];

function init(db) {
  db.exec(DDL);
  const ins = db.prepare(
    'INSERT OR IGNORE INTO gudang (kode, nama, alamat) VALUES (@kode, @nama, @alamat)'
  );
  for (const g of SEED_GUDANG) {
    ins.run(g);
  }
}

module.exports = { init, SEED_GUDANG };
