# Bot Dump Data (Harga Petani)

Bot WhatsApp tempat menaruh data apa saja (teks, forward chat, foto nota, PDF, Excel, voice note). Bot menyimpannya rapi di SQLite dalam bentuk teks terstruktur. Tujuannya mengumpulkan contoh nyata alur kerja dan bentuk data tim supaya bisa dipelajari.

Versi ERP sebelumnya (SO, DO, invoice, PO) ada di git history, commit `a56cf4f`. Database lamanya (`harga-petani-order.db`) tidak disentuh.

## Cara pakai

- **Grup, simpan otomatis (tanpa tag):** hanya pesan yang terindikasi **pesanan** (order/PO, minta kirim atau siapkan barang, tambahan atau pembatalannya; teks, foto, PDF, atau Excel) yang langsung disimpan ke database dan Sheets, ditandai reaksi ✅. Yang lain (obrolan, daftar harga, nota, bukti transfer, dll) dilewati tanpa balasan dan baru disimpan kalau bot di-tag. Beberapa pesan beruntun dari orang yang sama digabung (ditunggu ~20 detik). Kartu baru dikirim kalau ada yang perlu dikonfirmasi. Penilaian pesanan atau bukan dilakukan model, jadi bisa meleset: kalau terlewat, tag bot; kalau salah simpan, balas pesannya sambil tag bot dan bilang "hapus". Voice note dan video tidak disimpan otomatis. Teks pendek tanpa angka atau kata pesanan tidak diperiksa. Cara kerja bot tidak bisa diubah lewat instruksi di chat. Matikan dengan `AUTO_SIMPAN=off`.
- **Grup, lewat tag:** tag bot, atau balas pesan bot. Bot hanya membalas obrolan kalau dipanggil begini.
  - `@bot` + teks/foto/file: langsung disimpan.
  - Kirim beberapa foto/pesan, lalu `@bot simpan`: pesan terbaru dari pengirim yang sama (maksimal 5 menit, 8 pesan) ikut disimpan sebagai satu dump.
  - Reply ke pesan orang lain sambil tag bot: pesan itu yang disimpan, **beserta seluruh thread-nya**. Balasan teks maupun voice note dari siapa pun (tanpa tag) ikut jadi konteks, diurutkan sesuai waktu dengan penanda siapa membalas siapa. Kalau reply-nya hanya berisi tag, artinya "catat ini".
  - Thread yang sama dicatat lagi setelah ada balasan baru: bot melanjutkan dump yang lama (hanya pesan baru yang ditambahkan, ringkasan dan data diperbarui) dan tidak membuat dump ganda.
  - Thread diingat bot di memori selama 6 jam dan hilang kalau bot restart. Pesan di luar thread atau yang sudah lewat dari itu tidak ikut.
- **Chat pribadi**: siapa saja boleh. Setiap pesan dianggap dump.
- Bot langsung menyimpan dan membalas kartu ringkas (`DUMP-0042`, jenis, judul, field). Bot bertanya hanya kalau benar-benar ambigu, lalu simpan setelah dijawab.
- Koreksi: "bukan, ini tagihan supplier", "hapus DUMP-0042", "ubah total jadi 500rb".
- **Hal yang meragukan** (misal total tidak sama dengan qty x harga, satuan harga tidak jelas): bot tetap menyimpan datanya apa adanya, tapi menaruh pertanyaannya di daftar *Perlu dikonfirmasi*. Kartu menampilkannya dengan ajakan "Balas pesan ini", dan di Sheets statusnya jadi `Perlu konfirmasi` (bisa difilter).
- **Menjawab/mengoreksi:** *balas (reply) kartu bot itu*, siapa pun orangnya, tanpa perlu tag. Bot tahu kartu itu milik dump yang mana, menerapkan koreksinya, dan menghapus poin yang sudah terjawab. Teks asli tidak pernah ditimpa: koreksi dicatat terpisah di teks asli (`--- Koreksi <waktu> oleh <nama> ---`). Alternatif: tag bot dan sebut ID-nya, misal `@bot DUMP-0007: 10 pack = 50 pcs, 1 pcs 8000`.
- **Menyimak diskusi (otomatis, tanpa tag):** setelah bot mengajukan pertanyaan konfirmasi di grup, bot ikut menyimak obrolan grup selama `DISKUSI_MENIT` menit (bawaan 60). Obrolan dikumpulkan sampai reda ~20 detik, lalu model menilai apakah itu menjawab pertanyaan terbuka. Hanya kalau jelas dan cukup, data diperbarui dan bot melapor sekali dengan kartu. Obrolan yang tidak nyambung dibiarkan, dan selama orang masih berdiskusi bot menunggu. Kalau obrolan tampak menuju kesimpulan (ada yang menyimpulkan atau sepakat) tetapi hasilnya masih ambigu atau bertentangan, bot **bertanya satu kali** di grup dengan pertanyaan spesifik yang menyebut ID-nya, dan balasan atas pertanyaan itu langsung diterapkan ke dump yang benar. Pertanyaan dibatasi satu per `DISKUSI_TANYA_JEDA_MENIT` menit per grup. Jawaban dari beberapa orang digabung. Kutipan obrolan yang dipakai dicatat di log koreksi; obrolan lain tidak disimpan. Begitu semua pertanyaan terjawab, bot berhenti menyimak. Di luar jendela itu, atau di grup yang tidak punya pertanyaan terbuka, obrolan hanya diperiksa oleh simpan otomatis (kalau aktif). Batas 20 pemeriksaan per grup per jam menjaga biaya. Matikan dengan `DISKUSI_MENIT=0`.
- `@bot rekap` / `@bot rekap nota belanja json`: kirim file CSV/JSON. `@bot ada jenis apa aja`, `@bot cari cabe`.

## Penyimpanan

Semua ada di folder `data/` (di-gitignore, backup folder ini saja):

| Lokasi | Isi |
|---|---|
| `data/dump.db` | SQLite: tabel `entri` (jenis bebas, `data_json`, `teks_asli`), `entri_file`, riwayat chat |
| `data/files/DUMP-0042.jpg` | File asli. Banyak file dalam satu dump: `DUMP-0042-1.jpg`, `-2`, ... |
| `data/exports/` | Hasil rekap |
| `data/tmp/` | File sementara (otomatis dibersihkan) |

Isi DB berupa teks. Gambar dibaca model vision (deskripsi + OCR), PDF diambil teksnya, Excel diubah jadi tabel teks. Voice note diterima dan disimpan, transkripsi belum ada.

File yang mengandung gambar/dokumen/voice diteruskan ke WhatsApp owner (`OWNER_JID`) dengan caption `DUMP-0042 · jenis · judul · dari ...`. Cari `DUMP-0042` di chat untuk menemukannya.

## Akses

- Siapa saja boleh memakai bot. Pengamannya: batas `MAX_DUMP_PER_JAM` per pengirim (owner dikecualikan) dan batas ukuran file `MAX_FILE_MB`.
- Non-owner hanya bisa mencari, mengubah, menghapus, dan mengekspor data dari chat/grupnya sendiri. Owner bisa semuanya.
- Hapus bersifat lunak: baris dan file tetap ada, hanya tidak muncul lagi.

## Google Sheets (opsional)

Kalau `GOOGLE_SERVICE_ACCOUNT_PATH` dan `GOOGLE_SPREADSHEET_ID` terisi, tiap dump ditulis juga ke tab `Dump` (dibuat otomatis). Kolomnya: ID, Waktu, Grup / Chat, Pengirim, Jenis, Judul, Ringkasan, Nominal (Rp), Detail, File, Status, Data mentah (JSON). Kolom *Detail* berisi isi data dalam bentuk `Label: nilai` dan daftar item berbutir, supaya terbaca tanpa membuka JSON. Header diwarnai dan dibekukan, kolom diberi lebar yang pas, teks panjang membungkus, ada filter, dan nominal berformat ribuan.

Tampilan ini diterapkan otomatis tiap bot start. Kalau susunan kolom di tab berbeda dari yang diharapkan bot (misalnya tab lama), isi tab dari baris 2 ke bawah **ditulis ulang seluruhnya dari database**. Jangan menaruh catatan manual di tab `Dump`. Untuk memaksa tulis ulang: `node sync-sheets.js`. Gambarnya tidak masuk Sheets, hanya nama file (`DUMP-0042.jpg`). Edit/hapus lewat chat ikut memperbarui barisnya. Matikan dengan `DUMP_SHEETS=off`.

## Konfigurasi `.env`

```
AI_API_KEY=...          # kunci API (Sumopod / penyedia kompatibel OpenAI)
AI_BASE_URL=...         # endpoint kompatibel OpenAI
AI_MODEL=...            # harus mendukung tool calling
AI_VISION_MODEL=...     # opsional, default AI_MODEL; WAJIB model yang bisa membaca gambar
OWNER_JID=62812xxxx@s.whatsapp.net
GOOGLE_SERVICE_ACCOUNT_PATH=credentials/xxx.json   # opsional
GOOGLE_SPREADSHEET_ID=...                          # opsional
DUMP_SHEET_TAB=Dump                                # opsional
DUMP_SHEETS=off                                    # opsional, matikan sync Sheets
AUTO_SIMPAN=off                                    # opsional, matikan simpan otomatis di grup (bawaan aktif)
AUTO_JEDA_DETIK=20                                 # opsional, tunggu pengirim selesai sebelum diperiksa
AUTO_MAKS_PER_JAM=60                               # opsional, batas pemeriksaan otomatis per grup per jam
GRUP_DIABAIKAN=GET JOBS,Nama Grup Lain             # opsional, grup yang tidak dicatat dan tidak dibalas sama sekali (nama persis atau JID, dipisah koma)
MAX_DUMP_PER_JAM=30                                # opsional
MAX_FILE_MB=10                                     # opsional
DISKUSI_MENIT=60                                   # opsional, lama bot menyimak obrolan setelah bertanya (0 = mati)
DISKUSI_JEDA_DETIK=20                              # opsional, tunggu obrolan reda sebelum diperiksa
DISKUSI_TANYA_JEDA_MENIT=10                       # opsional, jarak minimal antar pertanyaan bot di satu grup
```

## Menjalankan

```
npm install
node index.js      # scan QR saat pertama kali
```

## Keterbatasan

- PDF hasil scan (tanpa teks) belum dibaca; file tetap tersimpan.
- Excel lama (`.xls`) belum dibaca; hanya `.xlsx`.
- Voice note belum ditranskrip.
- Sinkronisasi ke Sheets hanya satu arah (bot ke Sheets).

---

## Modul ERP Pengiriman & Dokumen (Elowrie / Aljabar)

Lapisan ERP ditambahkan di folder `erp/`, `templates/`, dan `scripts/` di atas bot dump yang ada (fitur dump lama tetap berjalan untuk konten non-PO).

### 1. Persiapan & Impor Master Excel

Salin `.env.example` menjadi `.env`, lalu isi variabel yang dibutuhkan (`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `OWNER_JID`, `ERP_USERS`, dll.).

Impor master toko, produk, histori pengiriman, harga, dan stok masuk dari Excel (idempoten, aman dijalankan berulang):

```bash
npm install
node scripts/import-excel.js ./data-source/RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx
```

Hasil impor dan laporan validasi tersimpan di `data/import-report.md`.

### 2. Variabel `.env` Tambahan ERP

```env
ERP_USERS=62812xxxxxxx,62813xxxxxxx      # nomor yang boleh membuat/membatalkan pengiriman & lengkapi master (selain OWNER_JID)
GUDANG_DEFAULT=DEPOK
STOK_CUTOFF=2026-08-08
EXCEL_SUMBER=./data-source/RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx
DIR_DOKUMEN=./data/dokumen
DRAFT_MENIT=30
AUTO_SIMPAN=off                          # bawaan off agar setiap PO melalui draft + konfirmasi
```

### 3. Alur Pemakaian di WhatsApp

1. Kirim PO (teks, foto, PDF, atau Excel), contoh:
   `kirim ke gelael mt haryono tgl 21 nov: lemon madu 500 x12, pure lemon 250 x24, po PO-0000-202611-02630`
2. Bot mencocokkan toko & produk ke master, mengambil harga terakhir, mengecek stok teoritis (`teoritis, belum opname`), lalu membalas **Kartu Draft** (belum menulis ke database/Sheets/PDF).
3. Koreksi bila perlu (`gudang kodau`, `ganti qty pure lemon jadi 12`, `batal`), atau balas **`ya`** untuk menyimpan dan menerima 2 PDF (**Invoice** + **Surat Jalan**) langsung di chat.
4. Tanya stok & rekap: `stok lemon madu 250 berapa?`, `kirim apa saja ke gelael?`, `rekap september per toko`.
5. Batalkan pengiriman (soft delete, nomor tidak dipakai ulang): `batalkan 2111/GELAELMT/INV2026`.

### 4. Uji Tanpa WhatsApp & Tanpa Kunci AI (`scripts/simulate.js`)

```bash
node scripts/simulate.js buat_draft_po '{"toko":"gelael mt haryono","tanggal":"21 nov","no_po_toko":"PO-0000-202611-02630","item":[{"produk":"lemon madu 500","qty":12},{"produk":"pure lemon 250","qty":24}]}'
node scripts/simulate.js ubah_draft '{"gudang":"KODAU"}'
node scripts/simulate.js ubah_draft '{"gudang":"DEPOK"}'
node scripts/simulate.js konfirmasi_draft '{}'
node scripts/simulate.js cek_stok '{"produk":"lemon madu 250"}'
node scripts/simulate.js rekap_pengiriman '{"toko":"gelael mt haryono"}'
node scripts/simulate.js batalkan_pengiriman '{"no_inv":"2111/GELAELMT/INV2026","alasan":"uji demo"}'
```

### 5. Menjalankan Unit Test

```bash
npm test
```

### 6. Cermin Google Sheets ERP (Opsional)

Jika `GOOGLE_SERVICE_ACCOUNT_PATH` dan `GOOGLE_SPREADSHEET_ID` diisi, bot otomatis menyinkronkan 4 tab cermin (`Pengiriman`, `Master Toko`, `Master Produk`, `Stok`) dengan jeda debounce 5 detik. Jika kredensial kosong, sinkronisasi dilewati tanpa error.

