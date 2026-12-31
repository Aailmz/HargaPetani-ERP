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
-- Tahap 5: toko konsinyasi juga ditagih saat terima (jenis KONSINYASI); retur barang titipan memotong invoice DO asalnya.
CREATE TABLE IF NOT EXISTS invoice (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_inv TEXT NOT NULL UNIQUE,
  pengiriman_id INTEGER NOT NULL REFERENCES pengiriman(id),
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

-- Tahap 5: konsinyasi. Barang yang diterima toko konsinyasi = titipan (pengiriman.konsinyasi = 1), invoicenya terbit saat terima.
-- Sales/BMA melapor penjualan per periode (bulanan) untuk memantau titipan: yang rusak jadi retur (memotong invoice),
-- DO yang titipannya habis siap tukar faktur.
CREATE TABLE IF NOT EXISTS konsinyasi_laporan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no_lap TEXT NOT NULL UNIQUE,
  toko_id INTEGER NOT NULL REFERENCES toko(id),
  periode TEXT NOT NULL,
  tanggal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'AKTIF',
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

-- Retur barang titipan (rusak/kedaluwarsa/ditarik). Mengurangi titipan dan memotong invoice DO asalnya (FIFO) saat dicatat;
-- barang LAYAK masuk stok gudang saat returnya diterima gudang.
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
  kondisi TEXT NOT NULL DEFAULT 'RUSAK',
  pengiriman_id INTEGER REFERENCES pengiriman(id),
  invoice_id INTEGER REFERENCES invoice(id),
  harga INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_retur_item_invoice ON retur_item(invoice_id);

-- Kartu WA yang membahas dokumen apa pun (retur, laporan konsinyasi, invoice, pembayaran), termasuk yang tanpa PO,
-- supaya balasan ke kartu jelas targetnya walau tidak ada PO-nya.
CREATE TABLE IF NOT EXISTS kartu_pesan (
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  jenis TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  PRIMARY KEY (chat_jid, pesan_id, jenis, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_kartu_pesan ON kartu_pesan(pesan_id);

-- Mode komunikasi: laporan yang dirapikan bot lalu diteruskan ke grup (atau ke operator untuk KENDALA).
-- status: DRAF -> MENGIRIM -> TERKIRIM; KOREKSI = laporan terkirim yang sedang dikoreksi; BATAL; DITARIK
CREATE TABLE IF NOT EXISTS laporan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jenis TEXT NOT NULL,
  judul TEXT NOT NULL,
  isi TEXT NOT NULL,
  teks_asli TEXT NOT NULL DEFAULT '',
  pertanyaan_json TEXT,
  status TEXT NOT NULL DEFAULT 'DRAF',
  pengirim_nomor TEXT NOT NULL,
  pengirim_nama TEXT,
  grup_jid TEXT,
  versi INTEGER NOT NULL DEFAULT 1,
  isi_lama_json TEXT,
  dikirim_at TEXT,
  dibalas_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_laporan_pengirim ON laporan(pengirim_nomor, status);
CREATE INDEX IF NOT EXISTS idx_laporan_dikirim ON laporan(dikirim_at);

CREATE TABLE IF NOT EXISTS laporan_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  laporan_id INTEGER NOT NULL REFERENCES laporan(id),
  path TEXT NOT NULL,
  nama_asli TEXT,
  mimetype TEXT,
  tipe TEXT,
  ukuran INTEGER,
  versi_kirim INTEGER -- versi laporan saat file ini diteruskan; NULL = belum
);
CREATE INDEX IF NOT EXISTS idx_laporan_file ON laporan_file(laporan_id);

-- Pesan WA yang membahas laporan mana. peran: LAPORAN (kiriman bot ke grup/operator), BALASAN, PRATINJAU
CREATE TABLE IF NOT EXISTS laporan_pesan (
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  laporan_id INTEGER NOT NULL REFERENCES laporan(id),
  peran TEXT NOT NULL,
  dari_bot INTEGER NOT NULL DEFAULT 1,
  penulis_jid TEXT,
  teks TEXT,
  balas_ke TEXT, -- pesan grup yang diteruskan oleh pesan pribadi ini
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (chat_jid, pesan_id)
);
CREATE INDEX IF NOT EXISTS idx_laporan_pesan ON laporan_pesan(pesan_id);
CREATE INDEX IF NOT EXISTS idx_laporan_pesan_lap ON laporan_pesan(laporan_id);

-- Tahap 2 mode komunikasi: tugas antar orang. Semua waktu di tabel ini WIB (YYYY-MM-DD HH:MM).
-- status: BELUM, KENDALA (masih terbuka), SELESAI, BATAL. tim NULL = tidak tampil di grup mana pun.
CREATE TABLE IF NOT EXISTS tugas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  isi TEXT NOT NULL,
  untuk_nomor TEXT NOT NULL,
  untuk_nama TEXT,
  dari_nomor TEXT NOT NULL,
  dari_nama TEXT,
  tim TEXT,
  tenggat TEXT, -- YYYY-MM-DD atau YYYY-MM-DD HH:MM
  ingatkan_at TEXT,
  diingatkan_at TEXT,
  gagal_ingat INTEGER NOT NULL DEFAULT 0,
  dikabari INTEGER NOT NULL DEFAULT 0, -- orangnya sudah pernah dikirimi pesan pribadi soal tugas ini
  status TEXT NOT NULL DEFAULT 'BELUM',
  kendala TEXT,
  catatan TEXT,
  selesai_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tugas_untuk ON tugas(untuk_nomor, status);
CREATE INDEX IF NOT EXISTS idx_tugas_ingatkan ON tugas(ingatkan_at) WHERE diingatkan_at IS NULL;

-- Pesan bot yang membahas tugas (pengingat, daftar pagi, rekap sore), supaya balasannya jelas targetnya
CREATE TABLE IF NOT EXISTS tugas_pesan (
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  tugas_id INTEGER NOT NULL REFERENCES tugas(id),
  PRIMARY KEY (pesan_id, chat_jid, tugas_id)
);

-- Semua pesan bot di grup (lihat komunikasi/pesan-grup.js). rekap: "TUGAS_SORE:GROWTH 2026-12-29", NULL untuk pesan lain
CREATE TABLE IF NOT EXISTS pesan_grup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  teks TEXT,
  rekap TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dihapus_at TEXT,
  UNIQUE (chat_jid, pesan_id)
);
CREATE INDEX IF NOT EXISTS idx_pesan_grup_rekap ON pesan_grup(rekap) WHERE rekap IS NOT NULL;

-- File yang ikut di tugas, dikirim lagi saat pengingat. Satu file bisa dipakai beberapa tugas (tugas untuk semua tim).
CREATE TABLE IF NOT EXISTS tugas_file (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tugas_id INTEGER NOT NULL REFERENCES tugas(id),
  path TEXT NOT NULL,
  nama_asli TEXT,
  mimetype TEXT,
  tipe TEXT,
  ukuran INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tugas_file ON tugas_file(tugas_id);

-- Siaran dari owner ke grup atau orang. status: DRAF (termasuk terkirim sebagian), TERKIRIM, BATAL, DITARIK
CREATE TABLE IF NOT EXISTS siaran (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dari_nomor TEXT NOT NULL,
  dari_nama TEXT,
  pesan_json TEXT NOT NULL, -- [{ isi, grup: [kode grup], orang: [nomor] }]
  file_json TEXT NOT NULL DEFAULT '[]',
  atas_nama TEXT, -- ditulis di pengumuman hanya kalau owner memintanya
  status TEXT NOT NULL DEFAULT 'DRAF',
  pratinjau_id TEXT, -- pesan pratinjau terakhir, supaya "ok" jelas maksudnya
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dikirim_at TEXT
);
CREATE TABLE IF NOT EXISTS siaran_pesan (
  siaran_id INTEGER NOT NULL REFERENCES siaran(id),
  sasaran TEXT NOT NULL, -- kode grup atau nomor
  chat_jid TEXT NOT NULL,
  pesan_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (siaran_id, sasaran, pesan_id)
);
CREATE INDEX IF NOT EXISTS idx_siaran_pesan_sasaran ON siaran_pesan(sasaran);

-- Jam pesan otomatis yang diatur owner (lihat komunikasi/atur-jadwal.js). Kosong = pakai .env. Jam WIB HH:MM.
CREATE TABLE IF NOT EXISTS jadwal_tetap (
  kunci TEXT NOT NULL,
  mulai TEXT NOT NULL, -- berlaku sejak tanggal ini sampai ada baris yang lebih baru
  jam TEXT NOT NULL, -- tetap diisi saat mati, supaya jamnya kembali ketika dinyalakan lagi
  aktif INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (kunci, mulai)
);
-- Pengecualian untuk satu tanggal, mengalahkan jadwal_tetap. jam NULL = libur.
CREATE TABLE IF NOT EXISTS jadwal_khusus (
  tanggal TEXT NOT NULL,
  kunci TEXT NOT NULL,
  jam TEXT,
  PRIMARY KEY (tanggal, kunci)
);

-- Yang sudah tercatat di Google Sheets (lihat komunikasi/catat-sheets.js). kunci: LAP-0012, TUGAS, TANGGAL, atau FOTO.
CREATE TABLE IF NOT EXISTS catat_sheets (
  kunci TEXT PRIMARY KEY,
  penanda TEXT, -- versi yang sudah tertulis; NULL = perlu ditulis (lagi)
  urai_penanda TEXT, -- versi laporan yang diurai di urai_json, supaya model tidak dipanggil ulang
  urai_json TEXT,
  cek_json TEXT, -- hal yang ditulis bot di tab Perlu Dicek
  gagal INTEGER NOT NULL DEFAULT 0,
  coba_lagi_at TEXT
);

-- Lampiran yang diunggah ke Google Drive (lihat komunikasi/unggah-drive.js). url NULL = belum berhasil.
CREATE TABLE IF NOT EXISTS unggah_drive (
  path TEXT PRIMARY KEY,
  sumber TEXT NOT NULL, -- LAP-0012 atau DUMP-0012
  tipe TEXT,
  urut INTEGER,
  url TEXT,
  gagal INTEGER NOT NULL DEFAULT 0,
  coba_lagi_at TEXT
);

-- Bahan baku sampai hasil (erp/batch.js). batch NULL = pembelian tanpa bahan yang diolah (botol, label)
CREATE TABLE IF NOT EXISTS pembelian (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch INTEGER UNIQUE,
  tanggal TEXT NOT NULL,
  supplier TEXT,
  total INTEGER,
  catatan TEXT,
  dibeli_nomor TEXT,
  dibeli_nama TEXT,
  beli_laporan_id INTEGER REFERENCES laporan(id),
  diterima_at TEXT,
  diterima_nama TEXT,
  kondisi TEXT,
  terima_laporan_id INTEGER REFERENCES laporan(id),
  status TEXT NOT NULL DEFAULT 'AKTIF',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS pembelian_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pembelian_id INTEGER NOT NULL REFERENCES pembelian(id),
  nama TEXT NOT NULL,
  qty REAL NOT NULL,
  satuan TEXT NOT NULL,
  harga REAL,
  total INTEGER,
  kemasan INTEGER NOT NULL DEFAULT 0,
  qty_terima REAL,
  satuan_terima TEXT,
  rusak REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pembelian_item ON pembelian_item(pembelian_id);
-- Satu batch bisa diolah beberapa kali, dan tiap kali punya tanggal expired sendiri
CREATE TABLE IF NOT EXISTS produksi (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pembelian_id INTEGER NOT NULL REFERENCES pembelian(id),
  mulai_at TEXT,
  mulai_nama TEXT,
  mulai_laporan_id INTEGER REFERENCES laporan(id),
  selesai_at TEXT,
  selesai_nama TEXT,
  selesai_laporan_id INTEGER REFERENCES laporan(id),
  bahan_kg REAL,
  expired TEXT,
  catatan TEXT,
  ingat_dekat_at TEXT,
  ingat_habis_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_produksi_batch ON produksi(pembelian_id);
CREATE TABLE IF NOT EXISTS produksi_hasil (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  produksi_id INTEGER NOT NULL REFERENCES produksi(id),
  produk TEXT NOT NULL,
  qty REAL NOT NULL,
  satuan TEXT NOT NULL
);

-- Pesan berulang ke grup Canvassing yang diatur operator atau tim canvassing (komunikasi/rutin.js)
CREATE TABLE IF NOT EXISTS pesan_rutin (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  isi TEXT NOT NULL,
  hari TEXT, -- "1,4" = Senin dan Kamis (0 = Minggu)
  tanggal TEXT, -- "1,15" = tiap tanggal 1 dan 15; dipakai kalau hari NULL
  jam TEXT NOT NULL,
  mulai TEXT NOT NULL,
  sampai TEXT,
  aktif INTEGER NOT NULL DEFAULT 1,
  dibuat_nomor TEXT,
  dibuat_nama TEXT,
  diubah_nama TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- Riwayat grup PO dan Payment dari ekspor WhatsApp (erp/lampau.js). Terpisah dari pesanan dan pembayaran yang berjalan.
-- cari*: teks yang sudah dinormalkan untuk pencarian. sudah_ada: nomor DUMP/LAP kalau kejadian yang sama juga sudah tercatat di sana.
CREATE TABLE IF NOT EXISTS lampau_pesan (
  sumber TEXT PRIMARY KEY, -- WAPO-YYMMDD-HHMM atau WAPAY-YYMMDD-HHMM, dari jam pesannya
  grup TEXT NOT NULL,
  waktu TEXT NOT NULL,
  pengirim TEXT,
  teks TEXT,
  file TEXT,
  cari TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS lampau_po (
  sumber TEXT PRIMARY KEY,
  pesan TEXT NOT NULL REFERENCES lampau_pesan(sumber),
  no_po TEXT,
  tanggal TEXT NOT NULL,
  toko TEXT,
  toko_chat TEXT,
  sales TEXT,
  kirim TEXT,
  total INTEGER, -- total yang tertulis di PO
  cek TEXT, -- alasan kalau masih perlu dicek
  catatan TEXT,
  cara TEXT,
  tautan TEXT, -- file di Drive
  sudah_ada TEXT,
  cari_toko TEXT NOT NULL,
  cari TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lampau_po ON lampau_po(tanggal);
CREATE TABLE IF NOT EXISTS lampau_po_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  po TEXT NOT NULL REFERENCES lampau_po(sumber),
  produk TEXT NOT NULL,
  kategori TEXT NOT NULL,
  qty REAL,
  satuan TEXT,
  harga REAL,
  asli TEXT,
  catatan TEXT,
  cari TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lampau_po_item ON lampau_po_item(po);
CREATE TABLE IF NOT EXISTS lampau_pembayaran (
  sumber TEXT PRIMARY KEY,
  pesan TEXT NOT NULL REFERENCES lampau_pesan(sumber),
  tanggal TEXT NOT NULL,
  toko TEXT,
  toko_chat TEXT,
  jenis TEXT NOT NULL,
  bank TEXT,
  nominal INTEGER,
  untuk TEXT,
  nama TEXT,
  ref TEXT,
  cek TEXT,
  catatan TEXT,
  oleh TEXT,
  tautan TEXT,
  sudah_ada TEXT,
  cari_toko TEXT NOT NULL,
  cari TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lampau_pembayaran ON lampau_pembayaran(tanggal);
-- Kiriman yang sengaja tidak dicatat (bukti yang dikirim dua kali, lampiran bukan pembayaran), dengan alasannya
CREATE TABLE IF NOT EXISTS lampau_dilewati (
  sumber TEXT PRIMARY KEY,
  alasan TEXT NOT NULL,
  isi TEXT
);
-- Hasil pencocokan PO dengan pembayarannya, sama dengan tab "PO - Pembayaran" di sheet. Satu baris = satu pasangan, PO yang
-- belum ketemu pembayarannya (bayar kosong), atau pembayaran yang belum ketemu PO-nya (po kosong).
CREATE TABLE IF NOT EXISTS lampau_pasangan (
  kunci TEXT PRIMARY KEY, -- sumber PO~sumber pembayaran
  po TEXT REFERENCES lampau_po(sumber),
  bayar TEXT REFERENCES lampau_pembayaran(sumber),
  toko TEXT,
  tanggal TEXT NOT NULL, -- tanggal PO, atau tanggal bayar kalau tidak ada PO-nya
  nilai_po INTEGER, -- kosong kalau harganya tidak tertulis, atau PO-nya sudah dihitung di baris lain
  dibayar INTEGER, -- bagian transfer untuk PO ini
  selisih INTEGER,
  lama INTEGER, -- hari dari PO sampai dibayar
  keyakinan TEXT,
  status TEXT NOT NULL,
  alasan TEXT,
  hitung_po INTEGER NOT NULL, -- 1 di satu baris saja per PO, supaya tidak terhitung dobel
  hitung_bayar INTEGER NOT NULL,
  cari_toko TEXT NOT NULL,
  cari TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lampau_pasangan_po ON lampau_pasangan(po);
CREATE INDEX IF NOT EXISTS idx_lampau_pasangan_bayar ON lampau_pasangan(bayar);
-- Salinan kolom Konfirmasi di sheet, dipakai kalau sheet sedang tidak terbaca. Tidak ikut terhapus saat data lampau dimuat ulang.
CREATE TABLE IF NOT EXISTS lampau_konfirmasi (
  kunci TEXT PRIMARY KEY,
  jawaban TEXT,
  catatan TEXT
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

function tambahKolomBilaBelum(db, tabel, kolom, definisi) {
  const ada = db.prepare(`PRAGMA table_info(${tabel})`).all().some((c) => c.name === kolom);
  if (!ada) db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${definisi}`);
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
  // Tahap 5: konsinyasi (titipan per DO, retur memotong invoice) dan pemilik invoice disimpan di invoice
  tambahKolomBilaBelum(db, 'pengiriman', 'konsinyasi', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'invoice', 'jenis', "TEXT NOT NULL DEFAULT 'PENGIRIMAN'");
  tambahKolomBilaBelum(db, 'invoice', 'retur', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'retur_item', 'pengiriman_id', 'INTEGER');
  tambahKolomBilaBelum(db, 'retur_item', 'invoice_id', 'INTEGER');
  tambahKolomBilaBelum(db, 'retur_item', 'harga', 'INTEGER NOT NULL DEFAULT 0');
  tambahKolomBilaBelum(db, 'invoice', 'sales_nomor', 'TEXT');
  tambahKolomBilaBelum(db, 'invoice', 'sales_nama', 'TEXT');
  db.exec(`
    UPDATE invoice SET
      sales_nomor = (SELECT p.sales_nomor FROM pesanan p WHERE p.id = invoice.pesanan_id),
      sales_nama = (SELECT p.sales_nama FROM pesanan p WHERE p.id = invoice.pesanan_id)
    WHERE sales_nomor IS NULL AND pesanan_id IS NOT NULL
  `);
  // Tugas: tenggat harus disetujui yang ditugasi. SETUJU, MENUNGGU (jawaban yang ditugasi), NEGO (jawaban pemberi tugas)
  tambahKolomBilaBelum(db, 'tugas', 'persetujuan', "TEXT NOT NULL DEFAULT 'SETUJU'");
  tambahKolomBilaBelum(db, 'tugas', 'usul_tenggat', 'TEXT');
  tambahKolomBilaBelum(db, 'tugas', 'alasan_tenggat', 'TEXT');
  tambahKolomBilaBelum(db, 'tugas', 'pesan_tanya', 'TEXT'); // ID pesan terakhir yang menanyakan persetujuan
  // Nomor tugas per bulan dibuat: periode '2026-12' + nomor 2 = des-02. nomor_lama: nomor T12 dari sebelum aturan ini.
  tambahKolomBilaBelum(db, 'tugas', 'periode', 'TEXT');
  tambahKolomBilaBelum(db, 'tugas', 'nomor', 'INTEGER');
  tambahKolomBilaBelum(db, 'tugas', 'nomor_lama', 'INTEGER');
  db.exec(`
    UPDATE tugas SET
      nomor_lama = id,
      periode = substr(created_at, 1, 7),
      nomor = (SELECT COUNT(*) FROM tugas x WHERE substr(x.created_at, 1, 7) = substr(tugas.created_at, 1, 7) AND x.id <= tugas.id)
    WHERE periode IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tugas_nomor ON tugas(periode, nomor);
  `);
  // Laporan PO dan barang diterima membawa data terstruktur untuk surat jalan dan invoice (lihat komunikasi/dokumen.js)
  tambahKolomBilaBelum(db, 'laporan', 'dok_json', 'TEXT');
  tambahKolomBilaBelum(db, 'laporan', 'pesanan_id', 'INTEGER REFERENCES pesanan(id)');
  // Jumlah diterima beda dengan surat jalan: PECAH, DITOLAK, KURANG, LEBIH, LAINNYA (lihat ALASAN_SELISIH di erp/pengiriman.js)
  tambahKolomBilaBelum(db, 'pengiriman_item', 'alasan_selisih', 'TEXT');
  tambahKolomBilaBelum(db, 'pengiriman_item', 'ket_selisih', 'TEXT');
  // Dipesan per karton tapi dihargai per botol: qty, satuan, dan harga per botol, kemasannya cuma untuk dicetak ("5 Karton isi 24")
  for (const tabel of ['pesanan_item', 'pengiriman_item']) {
    tambahKolomBilaBelum(db, tabel, 'kemasan', 'TEXT');
    tambahKolomBilaBelum(db, tabel, 'isi_kemasan', 'INTEGER');
  }
  // Yang tercetak di invoicenya. Kosong untuk invoice dari sebelum formatnya memuat jatuh tempo
  tambahKolomBilaBelum(db, 'invoice', 'jatuh_tempo', 'TEXT');
  // Pembayaran yang dicatat dari laporan PEMBAYARAN (komunikasi/bayar.js)
  tambahKolomBilaBelum(db, 'pembayaran', 'laporan_id', 'INTEGER REFERENCES laporan(id)');
  const ins = db.prepare(
    'INSERT OR IGNORE INTO gudang (kode, nama, alamat) VALUES (@kode, @nama, @alamat)'
  );
  for (const g of SEED_GUDANG) {
    ins.run(g);
  }
}

module.exports = { init, SEED_GUDANG };
