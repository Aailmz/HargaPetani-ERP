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

-- Tahap 0: pengguna dan peran. Satu nomor WA bisa punya beberapa peran.
CREATE TABLE IF NOT EXISTS pengguna (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nomor TEXT NOT NULL UNIQUE,
  nama TEXT,
  kode_sales TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS pengguna_peran (
  pengguna_id INTEGER NOT NULL REFERENCES pengguna(id),
  peran TEXT NOT NULL,
  PRIMARY KEY (pengguna_id, peran)
);

-- Tahap 1: pesanan (PO) dengan status, riwayat status, dan kartu WA yang membahasnya.
CREATE TABLE IF NOT EXISTS pesanan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_po TEXT NOT NULL UNIQUE,
  no_po_toko TEXT,
  tanggal_po TEXT NOT NULL,
  tanggal_kirim TEXT NOT NULL,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  gudang TEXT NOT NULL REFERENCES gudang(kode),
  subtotal INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  sales_nomor TEXT,
  sales_nama TEXT,
  chat_asal TEXT,
  catatan TEXT,
  disetujui_oleh TEXT,
  disetujui_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pesanan_status ON pesanan(status);
CREATE INDEX IF NOT EXISTS idx_pesanan_toko ON pesanan(toko_id);

CREATE TABLE IF NOT EXISTS pesanan_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pesanan_id INTEGER NOT NULL REFERENCES pesanan(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  qty INTEGER NOT NULL,
  satuan TEXT NOT NULL DEFAULT 'Botol',
  harga INTEGER NOT NULL,
  total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pesanan_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pesanan_id INTEGER NOT NULL REFERENCES pesanan(id),
  waktu TEXT DEFAULT CURRENT_TIMESTAMP,
  aksi TEXT NOT NULL,
  status_dari TEXT,
  status_ke TEXT,
  oleh_nomor TEXT,
  oleh_nama TEXT,
  catatan TEXT,
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_pesanan_event ON pesanan_event(pesanan_id);

CREATE TABLE IF NOT EXISTS pesanan_pesan (
  pesanan_id INTEGER NOT NULL REFERENCES pesanan(id),
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  PRIMARY KEY (chat_jid, pesan_id)
);
CREATE INDEX IF NOT EXISTS idx_pesanan_pesan ON pesanan_pesan(pesan_id);

-- Tahap 2: permintaan produksi saat stok gudang tidak cukup untuk PO yang di-approve.
CREATE TABLE IF NOT EXISTS permintaan_produksi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pesanan_id INTEGER REFERENCES pesanan(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  gudang TEXT NOT NULL,
  qty_kurang INTEGER NOT NULL,
  buffer INTEGER NOT NULL DEFAULT 0,
  qty_diminta INTEGER NOT NULL,
  qty_terpenuhi INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',
  catatan TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_permintaan_produksi ON permintaan_produksi(status, produk_id);

-- Tahap 3: invoice terbit saat barang diterima toko (satu DO -> paling banyak satu invoice aktif),
-- plus status tukar faktur (diajukan sales/BMA, dikonfirmasi keuangan).
-- Tahap 5: invoice konsinyasi lahir dari laporan penjualan (tanpa satu DO), itemnya di invoice_item.
CREATE TABLE IF NOT EXISTS invoice (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_inv TEXT NOT NULL UNIQUE,
  pengiriman_id INTEGER REFERENCES pengiriman(id),
  pesanan_id INTEGER REFERENCES pesanan(id),
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  tanggal TEXT NOT NULL,
  subtotal INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'TERBIT',
  tukar_faktur TEXT NOT NULL DEFAULT 'BELUM',
  tf_tanggal TEXT,
  tf_diajukan_nomor TEXT,
  tf_diajukan_nama TEXT,
  tf_diajukan_at TEXT,
  tf_dikonfirmasi_nama TEXT,
  tf_dikonfirmasi_at TEXT,
  tf_catatan TEXT,
  tf_foto TEXT,
  pdf TEXT,
  dibuat_oleh_nama TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_invoice_tf ON invoice(status, tukar_faktur);
CREATE INDEX IF NOT EXISTS idx_invoice_pengiriman ON invoice(pengiriman_id);

-- Tahap 4: pembayaran bisa banyak-ke-banyak dengan invoice (transfer gabungan, cek/giro, potongan admin).
CREATE TABLE IF NOT EXISTS pembayaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_bayar TEXT NOT NULL UNIQUE,
  tanggal TEXT NOT NULL,
  metode TEXT NOT NULL DEFAULT 'TRANSFER',
  jumlah INTEGER NOT NULL,
  potongan INTEGER NOT NULL DEFAULT 0,
  ket_potongan TEXT,
  lebih INTEGER NOT NULL DEFAULT 0,
  referensi TEXT,
  bank TEXT,
  giro_jatuh_tempo TEXT,
  status TEXT NOT NULL,
  catatan TEXT,
  bukti TEXT,
  mutasi_id INTEGER,
  dicatat_nomor TEXT,
  dicatat_nama TEXT,
  diproses_nama TEXT,
  diproses_at TEXT,
  alasan_batal TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pembayaran_status ON pembayaran(status);

CREATE TABLE IF NOT EXISTS pembayaran_alokasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pembayaran_id INTEGER NOT NULL REFERENCES pembayaran(id),
  invoice_id INTEGER NOT NULL REFERENCES invoice(id),
  jumlah INTEGER NOT NULL DEFAULT 0,
  potongan INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_alokasi_invoice ON pembayaran_alokasi(invoice_id);
CREATE INDEX IF NOT EXISTS idx_alokasi_pembayaran ON pembayaran_alokasi(pembayaran_id);

-- Kwitansi per invoice (biasanya dibawa saat tukar faktur, memuat instruksi transfer).
CREATE TABLE IF NOT EXISTS kwitansi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_kwitansi TEXT NOT NULL UNIQUE,
  invoice_id INTEGER NOT NULL REFERENCES invoice(id),
  tanggal TEXT NOT NULL,
  jumlah INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF',
  pdf TEXT,
  dibuat_oleh_nama TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_kwitansi_invoice ON kwitansi(invoice_id);

-- Mutasi rekening dari adapter bank (CSV dulu; API bank menyusul). Dicocokkan ke pembayaran oleh keuangan.
CREATE TABLE IF NOT EXISTS bank_mutasi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sumber TEXT NOT NULL,
  ref_unik TEXT NOT NULL UNIQUE,
  tanggal TEXT NOT NULL,
  jumlah INTEGER NOT NULL,
  keterangan TEXT,
  status TEXT NOT NULL DEFAULT 'BARU',
  pembayaran_id INTEGER REFERENCES pembayaran(id),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bank_mutasi_status ON bank_mutasi(status);

-- Pengingat rutin yang sudah terkirim (supaya restart bot tidak mengirim dua kali).
CREATE TABLE IF NOT EXISTS pengingat_log (
  jenis TEXT NOT NULL,
  periode TEXT NOT NULL,
  nomor TEXT NOT NULL,
  waktu TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (jenis, periode, nomor)
);

-- Tahap 5: konsinyasi. Barang yang diterima toko konsinyasi jadi titipan (pengiriman.konsinyasi = 1, tanpa invoice).
-- Sales/BMA melapor penjualan per periode (bulanan): yang terjual ditagih, yang rusak diretur.
CREATE TABLE IF NOT EXISTS konsinyasi_laporan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_lap TEXT NOT NULL UNIQUE,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  periode TEXT NOT NULL,
  tanggal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF',
  invoice_id INTEGER REFERENCES invoice(id),
  retur_id INTEGER,
  sales_nomor TEXT,
  sales_nama TEXT,
  dilaporkan_nomor TEXT,
  dilaporkan_nama TEXT,
  catatan TEXT,
  foto TEXT,
  alasan_batal TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_konsinyasi_laporan ON konsinyasi_laporan(toko_id, periode, status);

CREATE TABLE IF NOT EXISTS konsinyasi_laporan_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  laporan_id INTEGER NOT NULL REFERENCES konsinyasi_laporan(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  titipan INTEGER NOT NULL,
  terjual INTEGER NOT NULL DEFAULT 0,
  rusak INTEGER NOT NULL DEFAULT 0,
  sisa_lapor INTEGER
);

CREATE TABLE IF NOT EXISTS invoice_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoice(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  qty INTEGER NOT NULL,
  harga INTEGER NOT NULL,
  total INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_item ON invoice_item(invoice_id);

-- Retur barang titipan (rusak/kedaluwarsa/ditarik). Mengurangi titipan saat dicatat; barang LAYAK masuk stok gudang saat diterima.
CREATE TABLE IF NOT EXISTS retur (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_retur TEXT NOT NULL UNIQUE,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  laporan_id INTEGER REFERENCES konsinyasi_laporan(id),
  tanggal TEXT NOT NULL,
  gudang TEXT NOT NULL REFERENCES gudang(kode),
  status TEXT NOT NULL DEFAULT 'DICATAT',
  alasan TEXT,
  foto TEXT,
  dicatat_nomor TEXT,
  dicatat_nama TEXT,
  diterima_nama TEXT,
  diterima_at TEXT,
  tanggal_terima TEXT,
  alasan_batal TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_retur ON retur(toko_id, status);

CREATE TABLE IF NOT EXISTS retur_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  retur_id INTEGER NOT NULL REFERENCES retur(id),
  produk_id INTEGER NOT NULL REFERENCES produk(id),
  qty INTEGER NOT NULL,
  kondisi TEXT NOT NULL DEFAULT 'RUSAK'
);

-- Kartu WA yang membahas dokumen apa pun (retur, laporan konsinyasi, invoice tanpa PO, pembayaran),
-- supaya balasan ke kartu jelas targetnya walau tidak ada PO-nya.
CREATE TABLE IF NOT EXISTS kartu_pesan (
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  jenis TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  PRIMARY KEY (chat_jid, pesan_id, jenis, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_kartu_pesan ON kartu_pesan(pesan_id);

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

function tambahKolomBilaBelum(db, tabel, kolom, definisi) {
  const ada = db.prepare(`PRAGMA table_info(${tabel})`).all().some((c) => c.name === kolom);
  if (!ada) db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${definisi}`);
}

/** Tahap 5: invoice lama dibuat dengan pengiriman_id NOT NULL; invoice konsinyasi tidak punya satu DO. */
function longgarkanInvoice(db) {
  const kol = db.prepare('PRAGMA table_info(invoice)').all();
  if (!kol.find((c) => c.name === 'pengiriman_id')?.notnull) return;
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'invoice'").get().sql;
  const baru = sql
    .replace(/pengiriman_id\s+INTEGER\s+NOT\s+NULL/i, 'pengiriman_id INTEGER')
    .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?invoice"?/i, 'CREATE TABLE invoice_migrasi');
  const fk = db.pragma('foreign_keys', { simple: true });
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(baru);
      const cols = kol.map((c) => c.name).join(', ');
      db.exec(`INSERT INTO invoice_migrasi (${cols}) SELECT ${cols} FROM invoice`);
      db.exec('DROP TABLE invoice');
      db.exec('ALTER TABLE invoice_migrasi RENAME TO invoice');
      db.exec('CREATE INDEX IF NOT EXISTS idx_invoice_tf ON invoice(status, tukar_faktur)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_invoice_pengiriman ON invoice(pengiriman_id)');
    })();
  } finally {
    db.pragma(`foreign_keys = ${fk ? 'ON' : 'OFF'}`);
  }
}

function init(db) {
  db.exec(DDL);
  // Migrasi: dokumen pengiriman sekarang lahir dari pesanan yang sudah di-approve
  tambahKolomBilaBelum(db, 'pengiriman', 'pesanan_id', 'INTEGER REFERENCES pesanan(id)');
  // Tahap 2: buffer produksi dan isi per karton per produk
  tambahKolomBilaBelum(db, 'produk', 'buffer', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'produk', 'isi_per_karton', 'INTEGER');
  // Tahap 3: DO (surat jalan) terpisah dari invoice; driver lapor barang diterima
  // status_kirim NULL = data lama (impor / invoice+SJ sekaligus), DIKIRIM = dalam perjalanan, DITERIMA = sudah diterima toko
  tambahKolomBilaBelum(db, 'pengiriman', 'status_kirim', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'driver_nomor', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'driver_nama', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'tanggal_terima', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'diterima_at', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'dilaporkan_oleh', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'penerima', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'foto_terima', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman', 'catatan_terima', 'TEXT');
  // qty_kirim = qty di surat jalan; qty = yang akhirnya diterima toko (stok & rekap memakai qty)
  tambahKolomBilaBelum(db, 'pengiriman_item', 'qty_kirim', 'INTEGER');
  tambahKolomBilaBelum(db, 'pesanan', 'sisa_ditutup', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'pesanan_pesan', 'pengiriman_id', 'INTEGER');
  tambahKolomBilaBelum(db, 'pesanan_pesan', 'invoice_id', 'INTEGER');
  // Tahap 4: status bayar invoice (dihitung ulang dari alokasi pembayaran yang diterima)
  tambahKolomBilaBelum(db, 'invoice', 'terbayar', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'invoice', 'status_bayar', "TEXT NOT NULL DEFAULT 'BELUM'");
  tambahKolomBilaBelum(db, 'invoice', 'lunas_at', 'TEXT');
  tambahKolomBilaBelum(db, 'pesanan_pesan', 'pembayaran_id', 'INTEGER');
  // Tahap 5: konsinyasi (titipan per DO, invoice dari laporan penjualan) dan pemilik invoice tanpa PO
  longgarkanInvoice(db);
  tambahKolomBilaBelum(db, 'pengiriman', 'konsinyasi', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'invoice', 'jenis', "TEXT NOT NULL DEFAULT 'PENGIRIMAN'");
  tambahKolomBilaBelum(db, 'invoice', 'laporan_id', 'INTEGER');
  tambahKolomBilaBelum(db, 'invoice', 'sales_nomor', 'TEXT');
  tambahKolomBilaBelum(db, 'invoice', 'sales_nama', 'TEXT');
  db.exec(`
    UPDATE invoice SET
      sales_nomor = (SELECT p.sales_nomor FROM pesanan p WHERE p.id = invoice.pesanan_id),
      sales_nama = (SELECT p.sales_nama FROM pesanan p WHERE p.id = invoice.pesanan_id)
    WHERE sales_nomor IS NULL AND pesanan_id IS NOT NULL
  `);
  const ins = db.prepare(
    'INSERT OR IGNORE INTO gudang (kode, nama, alamat) VALUES (@kode, @nama, @alamat)'
  );
  for (const g of SEED_GUDANG) {
    ins.run(g);
  }
}

module.exports = { init, SEED_GUDANG };
