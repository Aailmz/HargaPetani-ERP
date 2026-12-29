# CHANGELOG-AGENT

Catatan perubahan implementasi **PRD: Bot WhatsApp Otomasi Pengiriman & Dokumen (Elowrie / Aljabar) v1.0 (demo)** di atas basis kode `harga-petani-erp`.

## Progres Tugas (T0–T12 Selesai)
- [x] **T0 Persiapan:** struktur folder (`erp/`, `templates/`, `scripts/`, `assets/samples/`, `test/`, `data-source/`), salin contoh gambar & Excel sumber, `.env.example`, `CHANGELOG-AGENT.md`, instalasi `puppeteer` & `sharp` (devDep).
- [x] **T1 Skema SQLite:** `erp/schema.js` (12 tabel ERP + indeks `uq_inv` & `idx_harga` + seed `gudang` `KODAU`/`DEPOK`), dipanggil dari `db.js`.
- [x] **T2 Utilitas & Normalisasi:** `erp/normal.js` (`normalTeks`, `tokenize`, `jaccard`, `levenshtein`, `skorKemiripan`) + `utils.js` (`rupiah`, `hariIniWIB`, `parseTanggalIndo`, `tglDMY`, `ddmm`).
- [x] **T3 Impor Excel:** `scripts/import-excel.js` (idempoten, satu transaksi) + `scripts/seed-alamat.json` (A6) + `data/import-report.md` (termasuk catatan selisih 2 baris `STOCK GUDANG` kosong baris 322–323 yang di-default ke `DEPOK` sesuai PRD 9.2).
- [x] **T4 Master, Pencocokan & Harga:** `erp/master.js` (`cariHarga` BR-05, `usulKodeToko`, `lengkapiToko` BR-11, `buatTokoBaru`, `logPerubahan` BR-10) + `erp/match.js` (`cocokkanToko`, `cocokkanProduk`, `cariKandidatMaster`).
- [x] **T5 Penomoran:** `erp/nomor.js` (`{DDMM}/{KODE_TOKO}/INV{YYYY}`, akhiran `-1`/`-2`, nomor `DIBATALKAN` tidak dipakai ulang, BR-02 & BR-03).
- [x] **T6 Stok Teoritis:** `erp/stok.js` (cutoff `STOK_CUTOFF`, label `"teoritis, belum opname"`, KODAU `"tidak bisa dihitung, tidak ada data barang masuk"`, BR-09).
- [x] **T7 Draft, Pengiriman, Tool & Agent:** `erp/po.js`, `erp/pengiriman.js` (konfirmasi satu transaksi atomik + idempoten + soft delete), `erp/tools.js` (10 tool ERP + hak akses BR-13), `scripts/simulate.js`, integrasi `agent.js` (system prompt PRD 6.3 + kartu ERP).
- [x] **T8 Dokumen PDF:** potongan logo `assets/logo-aljabar.png` & `assets/logo-elowrie.png` dari `sample-invoice-gelael.jpeg`, `templates/invoice.html`, `templates/surat-jalan.html`, `erp/dokumen.js` (A4 landscape, Puppeteer, escape HTML BR-14, satuan `Botol`, kolom `PEMESANAN #` SJ kosong BR-04, keterangan konsinyasi BR-08).
- [x] **T9 Cermin Google Sheets:** `erp/sheets-sync.js` (debounce 5 detik, 4 tab `Pengiriman`, `Master Toko`, `Master Produk`, `Stok`, dilewati tanpa error bila kredensial kosong).
- [x] **T10 Integrasi WhatsApp:** `index.js` (`AUTO_SIMPAN` default `off`, `kirimFile` dukung `application/pdf`, cek `ERP_USERS`, trigger sync ERP).
- [x] **T11 Rekap:** `erp/laporan.js` (`rekap_pengiriman` per toko/produk/periode/kelompok).
- [x] **T12 Dokumentasi:** pembaruan `README.md` dan `CHANGELOG-AGENT.md`.

## Daftar Asumsi Demo (PRD Bagian 13)
Semua asumsi di bawah diterapkan di kode dan ditempatkan terpusat agar mudah diubah saat konfirmasi bisnis selesai:
1. Kwitansi tidak dibangun di demo.
2. PO Vendor ke Aljabar tidak dibangun di demo.
3. Harga otomatis memakai harga terakhir dari histori (`erp/master.js`, BR-05).
4. Stok awal KODAU dan DEPOK = 0, cutoff `STOK_CUTOFF=2026-08-08`, diberi label `teoritis, belum opname` (`erp/stok.js`, BR-09).
5. Kode toko diturunkan dari nomor invoice histori (`scripts/import-excel.js`, 9.3); toko tanpa kode diusulkan dan ditanyakan ke user (`erp/po.js`, BR-11).
6. Nomor invoice kembar pada toko dan tanggal yang sama memakai akhiran `-1`, `-2`, dst.; nomor `DIBATALKAN` tidak dipakai ulang (`erp/nomor.js`, BR-03).
7. Jenis toko diturunkan dari aturan impor (9.2); `Apotek Wellings*` diasumsikan `KONSINYASI`.
8. Hak akses tulis ERP terbatas untuk `OWNER_JID` dan daftar `ERP_USERS` (`erp/tools.js`, `index.js`, BR-13).
9. Data pembayaran kosong tidak dipakai di demo.
10. Semua produk tercatat di pengiriman & stok; kolom bulanan `STOCK & PROFIT` tidak diimpor.
11. Harga desimal histori dibulatkan ke integer rupiah dengan `Math.round` (`scripts/import-excel.js`, `erp/master.js`, BR-05).
12. Tanggal invoice = tanggal pengiriman (`erp/po.js`, `erp/dokumen.js`, BR-07).
13. Gudang default = `DEPOK` (`GUDANG_DEFAULT`, BR-06).
14. Keterangan Surat Jalan: `PRODUCT CONSIGNMENT FRESH` untuk `KONSINYASI`, kosong untuk selain itu (`erp/dokumen.js`, BR-08).
15. Barang masuk dari Aljabar (`PO BMA KE ALJABAR`) diasumsikan masuk ke gudang `DEPOK` (`scripts/import-excel.js`, 9.1).
16. Ambang kemiripan fuzzy matching toko/produk = `0.75` (`erp/match.js`, 6.5).
17. Logo Aljabar dan Elowrie dipotong dari screenshot `assets/samples/sample-invoice-gelael.jpeg` (3.3).

## Catatan Pengujian & Sisa Fase Berikutnya
- **Belum dibangun (sesuai PRD 1.4 & Lampiran B):** PO ke vendor (Aljabar), Kwitansi, update ADD STOCK konsinyasi, sell out & profit, tukar faktur/tagihan, pelacak pembayaran, pengingat.
- **Uji manual WhatsApp live:** belum dijalankan karena memerlukan scan QR WhatsApp aktif; seluruh alur tool end-to-end sudah diverifikasi via `npm test` dan `scripts/simulate.js`.

## Tahap 0 & 1: Peran Pengguna dan Alur PO dengan Approval (2026-12-21)
- **Pengguna & peran (`erp/pengguna.js`):** tabel `pengguna` + `pengguna_peran`; peran `OPERATOR`, `SALES`, `PRODUKSI`, `DRIVER`, `KEUANGAN`, satu nomor bisa beberapa peran. Owner = semua peran, `ERP_USERS` lama = operator. Diatur lewat chat (`atur_pengguna`, `daftar_pengguna`).
- **Akses per peran (`erp/tools.js`):** tabel `AKSES_TOOL`; tool yang ditawarkan ke model disaring per peran (`toolsUntukPeran`) dan dicek ulang di eksekutor.
- **Pesanan (`erp/pesanan.js`):** tabel `pesanan`, `pesanan_item`, `pesanan_event` (riwayat status), `pesanan_pesan` (kartu WA yang membahas PO). Status `MENUNGGU_APPROVAL → DISETUJUI → DIKIRIM`, plus `DITOLAK` dan `DIBATALKAN`. Nomor PO `{KODE}{NNN}-{YYMMDD}` dari bot.
- **Alur baru:** `konfirmasi_draft` sekarang menyimpan PO (bukan invoice). PO sales menunggu approval; PO operator langsung disetujui. Tool baru: `setujui_pesanan`, `tolak_pesanan`, `ubah_pesanan`, `batalkan_pesanan`, `status_pesanan`, `daftar_pesanan`, `buat_dokumen_pesanan` (invoice & SJ dari PO yang disetujui, jembatan sampai tahap 3).
- **Notifikasi (`erp/notif.js`):** kartu PO baru ke semua operator lewat chat pribadi; kabar approve/tolak/ubah/batal/invoice ke sales dan operator lain. Membalas kartu bot = membahas PO di kartu itu.
- **Sheets:** tab `PESANAN` ditulis ulang otomatis (`erp/sheets-pesanan.js`).
- **Grup:** draft PO dipisah per pengirim.
- **Asumsi:** cukup satu operator yang approve; operator lain dikabari. Invoice & SJ masih bernomor sama (`{DDMM}/{KODE}/INV{YYYY}`) sampai tahap 3 memisahkan DO dan invoice.
- **Belum:** cek stok saat approval + kabar ke produksi (tahap 2), laporan barang diterima driver + invoice otomatis + tukar faktur (tahap 3), pembayaran, kwitansi, pengingat (tahap 4), ringkasan pagi untuk operator.

## Tahap 2: Stok vs PO dan Kabar ke Produksi (2026-12-21)
- **Permintaan produksi (`erp/produksi.js`):** tabel baru `permintaan_produksi` (kurang, buffer, diminta, terpenuhi, status `OPEN/SELESAI/DIBATALKAN`); kolom baru `produk.buffer` (bawaan 0) dan `produk.isi_per_karton`.
- **Cek stok saat approve:** `setujui_pesanan`, PO operator yang otomatis disetujui, dan `ubah_pesanan` pada PO yang disetujui menghitung stok tersedia = teoritis − PO lain yang disetujui + produksi berjalan. Kalau kurang, permintaan (kekurangan + buffer) dikirim ke peran produksi dan dicatat di riwayat PO (`PERLU_PRODUKSI`). PO tetap jalan.
- **Tool baru:** `lapor_produksi` (produksi/operator; botol atau karton, menambah `stok_masuk` sumber `PRODUKSI`, menutup permintaan FIFO, kabar ke operator dan sales saat stok PO siap), `daftar_kebutuhan_produksi`, `atur_produk` (operator: buffer, isi per karton).
- **Pembatalan:** PO batal, produk dihapus, atau gudang diganti membatalkan permintaan yang masih berjalan dan mengabari produksi.
- **`cek_stok`:** menambah `dipesan_po`, `sedang_diproduksi`, `bebas` per produk.
- **Asumsi:** hasil produksi masuk ke gudang permintaan tertua untuk produk itu, atau `GUDANG_PRODUKSI`/`GUDANG_DEFAULT`. Permintaan tidak dikurangi saat qty PO turun (produksi mungkin sudah jalan). Stok KODAU tidak dicek otomatis.
- **Belum:** nilai buffer per produk (menunggu info), koreksi/batal laporan produksi yang salah input, tab Sheets untuk produksi.

## Tahap 3: Surat Jalan, Barang Diterima, Invoice, Tukar Faktur (2026-12-21)
- **Surat jalan (DO) terpisah dari invoice (`erp/pengiriman.js`):** `buat_do` (menggantikan `buat_dokumen_pesanan`) membuat PDF surat jalan bernomor `DO/{DDMM}/{KODE}/{YYYY}` (`erp/nomor.js`), memotong stok, dan mengabari driver (atau semua driver), sales, dan operator. Bisa kirim sebagian; PO bisa punya beberapa DO.
- **Barang diterima:** `lapor_terima` (driver, sales pemilik PO, operator). Foto surat jalan bertanda tangan wajib selain untuk operator, disalin ke `DIR_DOKUMEN/bukti`. Qty yang ditolak toko kembali ke stok dan jadi sisa PO. Kolom baru `pengiriman_item.qty_kirim` (qty di surat jalan); `qty` = qty diterima.
- **Invoice (`erp/invoice.js`):** tabel baru `invoice`, terbit otomatis saat barang diterima dari qty diterima, nomor `{DDMM}/{KODE}/INV{YYYY}` dari tanggal terima, PDF ke keuangan dan sales. Baris Sheets PENGIRIMAN ditulis saat invoice terbit.
- **Status PO baru:** `DIKIRIM` = dalam pengiriman, `SELESAI` = semua DO diterima tanpa sisa (atau sisa ditutup lewat `tutup_sisa_pesanan`). Kartu status PO menampilkan DO, invoice, dan status tukar fakturnya.
- **Tukar faktur:** `ajukan_tukar_faktur` (sales untuk PO miliknya, operator; beberapa invoice sekaligus) -> kartu ke keuangan -> `konfirmasi_tukar_faktur` (setuju atau dikembalikan dengan alasan). `daftar_invoice` dan `daftar_pengiriman` untuk pertanyaan.
- **Batal:** `batalkan_pengiriman` menerima nomor DO atau invoice; invoice ikut batal, stok kembali, driver/keuangan dikabari, sisa yang pernah ditutup dibuka lagi.
- **Notifikasi file:** `notif.setPengirimFile` / `kirimFileKeNomor`; kartu DO/invoice yang dibalas diingat sampai ke DO/invoice-nya (`pesanan_pesan.pengiriman_id/invoice_id`).
- **Asumsi:** tanggal invoice = tanggal barang diterima; barang yang ditolak toko kembali ke gudang; konsinyasi sementara tetap invoice per surat jalan (tagihan bulanan di tahap 5).
- **Belum:** pembayaran, kwitansi, pengingat Senin (tahap 4); konsinyasi bulanan dan retur (tahap 5); tab Sheets khusus DO/invoice.

## Tahap 4: Pembayaran, Kwitansi, Pengingat, Mutasi Bank (2026-12-21)
- **Pembayaran (`erp/pembayaran.js`):** tabel `pembayaran` + `pembayaran_alokasi` (banyak-ke-banyak dengan invoice, potongan per alokasi, lebih bayar). Status `DITERIMA` / `MENUNGGU_KONFIRMASI` (dicatat sales) / `MENUNGGU_CAIR` (cek/giro) / `DIBATALKAN`. Kolom baru `invoice.terbayar`, `status_bayar` (`BELUM/SEBAGIAN/LUNAS`), `lunas_at`, dihitung ulang dari pembayaran yang diterima.
- **Tool baru:** `catat_pembayaran`, `konfirmasi_pembayaran` (terima/cair/tolak), `daftar_tagihan`, `daftar_pembayaran`, `buat_kwitansi`, `impor_mutasi_bank`, `daftar_mutasi_bank`, `abaikan_mutasi_bank`, `kirim_pengingat_tagihan`.
- **Notifikasi:** kartu pembayaran dari sales ke keuangan (dibalas `ok`/`tolak`); kabar ke sales saat pembayaran diterima/dikonfirmasi/dibatalkan, termasuk invoice yang lunas. Kartu pembayaran yang dibalas diingat (`pesanan_pesan.pembayaran_id`).
- **Kwitansi (`erp/kwitansi.js`, `templates/kwitansi.html`):** satu kwitansi aktif per invoice, PDF A5 mengikuti contoh, terbilang (`utils.terbilang`). Nomor `{NNN}/{DDMM}/{SUFIKS}`.
- **Pengingat (`erp/pengingat.js`):** tiap Senin 08:00 WIB (`PENGINGAT_TAGIHAN`), sales untuk tokonya, keuangan untuk semua + giro jatuh tempo + pembayaran menunggu + mutasi belum cocok. `pengingat_log` mencegah kirim dobel.
- **Mutasi bank (`erp/bank.js`):** impor CSV/Excel uang masuk (dedupe), saran invoice, dicocokkan lewat `catat_pembayaran(mutasi_id)`. Registri adapter untuk API bank nanti.
- **Sheets:** tab `TAGIHAN` (`erp/sheets-tagihan.js`).
- **Pengaman:** invoice yang sudah punya pembayaran tidak bisa dibatalkan sebelum pembayarannya dibatalkan.
- **Asumsi:** kwitansi dibuat sesuai permintaan untuk tukar faktur (bukan setelah lunas), karena contoh kwitansi memuat instruksi transfer. Potongan tanpa rincian dibebankan ke invoice pertama yang teralokasi.
- **Belum:** format akhiran nomor kwitansi (contoh `BMA-1` belum diketahui aturannya), adapter API bank nyata, konsinyasi bulanan dan retur (tahap 5).

## Tahap 5: Konsinyasi dan Retur (2026-12-21)
- **Invoice saat terima, juga untuk konsinyasi** (`invoice.jenis = 'KONSINYASI'`). Barangnya dicatat sebagai titipan per DO (`pengiriman.konsinyasi = 1`), dihitung di `erp/konsinyasi.js`: diterima − retur (tercatat per DO) − terjual (FIFO).
- **Skema bayar konsinyasi:** tukar faktur ditolak sebelum titipan DO-nya habis (operator boleh memaksa). Retur memotong invoice DO asalnya (`invoice.retur`, tagihan = subtotal − retur); status bayar, daftar tagihan, mutasi bank, dan kwitansi memakai nilai setelah potongan; kwitansi yang nilainya berubah dibatalkan.
- **Laporan penjualan** (`konsinyasi_laporan` + item) per periode (asumsi bulanan), hanya pemantauan: terjual/rusak/sisa per produk, tidak membuat invoice. Yang rusak jadi retur; DO yang habis dilaporkan siap tukar faktur. Dobel per periode ditolak kecuali `tambahan`.
- **Retur** (`retur` + `retur_item` dengan `pengiriman_id`, `invoice_id`, `harga`): dari laporan atau dicatat terpisah. DICATAT → DITERIMA (gudang); barang LAYAK masuk `stok_masuk` sumber RETUR. Batal retur mengembalikan potongan.
- **Kolom baru:** `invoice.jenis`, `invoice.retur`, `invoice.sales_nomor`/`sales_nama` (diisi dari PO untuk invoice lama). Tidak ada migrasi tabel yang dibangun ulang.
- **Kartu tanpa PO:** tabel `kartu_pesan` (`erp/kartu.js`) mengingat kartu retur, laporan, invoice, dan pembayaran; agent menampilkannya di blok KARTU YANG DIBALAS.
- **Tool baru:** `lapor_konsinyasi`, `batalkan_laporan_konsinyasi`, `titipan_konsinyasi`, `catat_retur`, `terima_retur`, `batalkan_retur`, `daftar_retur`. `kirim_pengingat_tagihan` punya `jenis: KONSINYASI`.
- **Pengingat bulanan** tanggal 1 09:00 WIB (`PENGINGAT_KONSINYASI`), sekali per orang per periode, termasuk invoice yang siap tukar faktur.
- **Sheets:** tab `TITIPAN` dan `RETUR` (`erp/sheets-konsinyasi.js`); tab `TAGIHAN` dapat kolom Jenis dan Retur.
- **Pengaman:** DO konsinyasi yang titipannya sudah terjual/diretur tidak bisa dibatalkan; membatalkan DO ikut membatalkan kwitansi invoicenya.
- **Koreksi:** versi pertama tahap 5 (commit 4a01466) salah menunda invoice konsinyasi sampai laporan penjualan; sudah diganti dengan alur di atas.
- **Asumsi:** laporan bulanan dari sales/BMA; selisih hitungan toko vs sistem hanya ditandai; retur dibebankan ke DO paling lama yang masih punya titipan; retur hanya untuk toko konsinyasi; retur setelah invoice lunas tidak membuat saldo kredit.
- **Belum:** sell out toko beli putus, retur/nota kredit toko beli putus, PO ke vendor.

## Mode Komunikasi, tahap 1: laporan ke grup (2026-12-23)

- Data master (Jurnal) belum bisa diambil, jadi bot dipakai dulu sebagai perantara antar grup. Kode ada di `komunikasi/`, bawaan `MODE_BOT=komunikasi`; alur ERP dan dump tetap ada di `MODE_BOT=erp`.
- `konfig.js` (jenis dan grup), `laporan.js` (draf, koreksi, riwayat), `pengirim.js` (semua kiriman WA), `tools.js` + `agent.js` (perapian), `handler.js` (pintu masuk), `ringkasan.js`, `angka.js`.
- Peran baru GROWTH. Peran ini tidak mendapat tool dokumen ERP.
- `kirim_laporan` ditolak kalau draf baru dibuat atau diubah di giliran yang sama, jadi model tidak bisa mengirim sebelum pengirim melihat pratinjaunya.

## Mode Komunikasi, tahap 2: tugas dan pengingat (2026-12-23)

- `tugas.js` (data dan tampilan), `tugas-tools.js` (tool agent), `rekap-tugas.js` (daftar pagi dan rekap sore), `jadwal.js` (semua jadwal, dicek tiap menit; ringkasan operator ikut pindah ke sini).
- Waktu di tabel `tugas` disimpan dalam WIB, bukan UTC.
- Tag nama memakai ID anggota dari metadata grup karena grup model baru memakai LID.
- Tenggat wajib dan harus disetujui yang ditugasi: kolom `persetujuan` (SETUJU, MENUNGGU, NEGO), `usul_tenggat`, `alasan_tenggat`, `pesan_tanya`. Tugas yang dibuat sebelum aturan ini dianggap SETUJU dan boleh tanpa tenggat.
- Belum ada: tugas berulang dan pengenalan libur nasional.

## Mode Komunikasi: siaran owner (2026-12-23)

- `siaran.js` (data dan tampilan), `siaran-tools.js` (tool agent), `kirimSiaran` dan `tarikSiaran` di `pengirim.js`.
- Tool pembuat siaran hanya ditawarkan kalau pengirimnya owner di chat pribadi. `balas_siaran` hanya untuk orang yang menerima siaran lewat chat pribadi dalam 3 hari terakhir.
- `kirim_siaran` ditolak di giliran yang sama dengan pembuatan atau perubahan drafnya, sama seperti `kirim_laporan`.

## Mode Komunikasi: file di tugas dan obrolan (2026-12-23)

- `berkas.js` menyalin file; `ambilFile` di `tugas-tools.js` mengambil lampiran pesan ini atau file dari draf laporan milik pengirim (`lampiran_dari`).
- Kalau bot sedang bertanya soal file yang baru dikirim, filenya disimpan di draf BELUM_JELAS tanpa menampilkan pratinjau. Di grup disimpan di memori paling lama 1 jam.
- `potong` tidak lagi memotong emoji di tengah, dan `loopTool` membersihkan teks sebelum dikirim ke API (error "no low surrogate in string").

## Mode Komunikasi: jadwal diatur owner (2026-12-24)

- `atur-jadwal.js` (jam yang berlaku, perubahan, tampilan) dan `jadwal-tools.js` (`stop_pesan_otomatis`, `nyalakan_pesan_otomatis`, `ubah_jam_pesan`, hanya untuk owner di chat pribadi). `jadwal.js` membaca jadwal dari database tiap menit.
- Urutan yang berlaku: `jadwal_khusus` (satu tanggal, `jam` NULL = libur), `jadwal_tetap` (berlaku sejak `mulai`), lalu `.env`.
- Rekap sore dan ringkasan operator sekarang menghitung "sejak rekap terakhir" dari `pengingat_log.waktu`, bukan dari jam tetap hari kerja sebelumnya, supaya tidak ada yang terlewat atau dobel setelah libur atau ganti jam.
- Pengingat 08:00 untuk tenggat tanpa jam ikut daftar pagi pribadi walaupun jamnya digeser (selama masih sebelum jam 12).
- Belum ada: kalender libur nasional otomatis dan pesan otomatis di akhir pekan.

## Mode Komunikasi: laporan HR Growth dan nomor tugas per bulan (2026-12-27)

- `TIM.GROWTH.hr` di `konfig.js` memilih `susunPagiHr` dan `susunSoreHr` di `rekap-tugas.js`. Canvassing tetap memakai format lama; tambahkan `hr: true` kalau mau disamakan.
- Nomor tugas = kolom `periode` (bulan dibuat, WIB) dan `nomor`, ditampilkan `des-02` oleh `formatId(tugas)` dan dibaca `cariNomor`. `id` tetap kunci di database. Tugas lama diberi nomor otomatis saat bot start; nomor T lamanya di `nomor_lama`.
- `cariNomor` menolak angka tanpa bulan, supaya tidak salah menandai tugas bulan lain.
- `selesaikan_tugas` menerima beberapa nomor sekaligus, atau `semua` yang hanya kena tugas milik pengirim. Pemberi tugas dapat satu pesan untuk semuanya.

## Mode Komunikasi: catat otomatis ke Google Sheets (2026-12-28)

- `catat-sheets.js` (putaran tiap menit, penyusunan baris), `lembar.js` (baca sheet, ubah di memori, tulis satu batch), `urai.js` (laporan jadi baris tabel lewat satu panggilan AI, lalu diperiksa). Nyala kalau `SHEET_DATA_ID` terisi.
- Tabel `catat_sheets`: `penanda` = versi laporan yang sudah tertulis, `urai_json` = hasil AI supaya tidak dipanggil ulang saat Sheets gagal.
- Nyala pertama membandingkan judul laporan di Log Sumber dengan database. Kalau kurang dari 80% cocok, pencatatan dimatikan supaya bot lokal tidak menulis ke sheet produksi. Laporan sampai `EKSPOR_AWAL` dianggap sudah tertulis karena diekspor manual.
- Rumus yang ditulis memakai titik koma karena format bahasa sheet-nya Indonesia.
- Error AI karena layanan atau kuota menunda semua pencatatan. Error isi satu laporan cuma menunda laporan itu, dan setelah 5 kali isinya ditulis apa adanya di Catatan Lain.
- Foto rak toko dibuang sebelum dibaca AI (`tanpaFotoRak`) karena memuat harga jual toko. Toko yang cuma muncul di chat asli, tidak di isi laporan, tidak dihitung.
- Nama produk sendiri (Elowrie, Frozen) disamakan ke daftar di sheet lewat kode (`produkSerupa`), karena dipakai untuk mencocokkan PO dan kiriman. Nama toko yang tidak tertulis di laporan masuk Perlu Dicek.
- Diuji ke 28 laporan asli (28 Des 2026), dibandingkan dengan hasil manual: sekitar 103 dari 110 baris sama persis. Sisanya beda ejaan, tanggal PO, atau harga yang tidak tertulis di laporan.
- PO yang baru masuk setelah kirimannya dicocokkan ulang (kiriman 14 hari terakhir), hanya kolom PO terkait dan Qty di PO yang ditulis.

## Mode Komunikasi: lampiran ke Google Drive (2026-12-28)

- `unggah-drive.js` mengunggah lampiran di latar belakang (putaran sendiri, tidak menahan pencatatan) dan menyimpan tautannya di tabel `unggah_drive`. `catatFoto` di `catat-sheets.js` menulisnya di kolom Foto, supaya yang menulis ke sheet tetap satu proses.
- Lewat skrip Apps Script (`scripts/penerima-foto.gs`), bukan Drive API: akun layanan Google tidak punya ruang simpan, dan izin OAuth yang tidak hangus butuh website dengan domain terverifikasi.
- Skrip mengenali file dari namanya, jadi kiriman ulang tidak dobel. Bot cuma bisa menambah file lewat skrip itu.
- `KOLOM` di `lembar.js` tidak memuat Foto. Kolom itu opsional dan ditulis terpisah (`tulisTautan`), jadi menulis ulang baris laporan tidak menghapus tautannya.
- Kolom Foto ditulis ulang kalau daftar tautan, laporan yang tercatat, atau `SHEET_DATA_ID` berubah (sidiknya di `catat_sheets`, kunci `FOTO`).
- `SHEET_DATA_ID` boleh diganti ke salinan sheet: saat bot nyala, `susulkan` menulis laporan dan tugas yang belum ada di sheet baru, dari `urai_json` yang tersimpan.
- Baris baru meniru format baris pertama lewat `updateCells` (dibaca `api.format`), bukan `copyPaste`: Google menolak copyPaste kalau ada baris yang tersembunyi oleh filter, dan tim memang memakai filter.

## Mode Komunikasi: tugas pending dan balasan tanpa reply (2026-12-28)

- `balas_laporan` hanya langsung terkirim kalau pesannya me-reply pesan tentang laporan itu. Selain itu ditolak kode sampai bot bertanya dulu (`sudah_ditanya`, dicek ke pesan terakhir di riwayat oleh `baruDitanyaBalasan`), karena balasan tidak punya pratinjau dan langsung terbaca satu grup.
- File yang dikirim sebelum bot bertanya tetap bisa ikut balasan lewat `lampiran_dari`. File balasan ditandai `ikut`, jadi tidak lagi ditawarkan sebagai laporan kosong.
- Kalimat seperti "tugas pending ..." atau "tugas Rani: ..." dicatat sebagai tugas (tenggat ditanyakan dulu). Bagian "pending" di dalam laporan kerja tetap ikut laporannya.
- Diuji dengan AI sungguhan untuk 6 percakapan, termasuk balasan dengan reply, koreksi laporan, dan laporan sore biasa.

## Mode Komunikasi: daftar pagi grup cuma yang terlewat (2026-12-29)

- `susunPagi` di `rekap-tugas.js` sekarang satu untuk semua tim dan hanya memuat tugas yang sudah lewat tenggat. `susunPagiHr` dihapus; `hr` di `konfig.js` tinggal menentukan format sore.
- Tugas hari ini dan tugas lama tanpa tenggat tetap dikirim ke orangnya lewat `susunPagiPribadi`. Tugas yang tenggatnya masih nanti minggu itu tidak dikirim otomatis pagi-pagi, tapi bisa ditanyakan ke bot.

## Mode Komunikasi: rekap sore Growth per orang (2026-12-29)

- `susunSoreHr` di `rekap-tugas.js` mengelompokkan per orang: Belum, Selesai (dengan judul tugasnya), lalu jumlah laporan masuk. Sebelumnya yang selesai cuma deretan nomor di satu baris.
- Orang yang masih punya tugas belum selesai tampil lebih dulu dan hanya mereka yang ditag.
- Opsi `tagih` di `barisTugas` sekarang memakai poin biasa, karena tandanya sudah ada di judul Belum. Format Canvassing tidak berubah.

## Mode Komunikasi: pindah tim, kirim ulang rekap, hapus pesan grup (2026-12-29)

- Penyebab awal: anggota dua tim yang timnya tidak disebut selalu dapat tim pertama di `TIM` (Canvassing). Sekarang mengikuti tim tugas terakhirnya (`timTerakhir`), dan nama timnya ditulis di kabar tugas.
- `pindah_tim` memindahkan tugas, termasuk yang sudah selesai, lalu membetulkan rekap terakhir yang memuatnya di grup lama dan grup barunya. Rekap baru dikirim dulu, baru yang lama dihapus.
- `kirim-rekap.js` baru: dipakai jadwal dan kirim ulang. Rekap yang dikirim ulang memakai waktu kirim aslinya, jadi tanggalnya tidak berubah dan laporan yang masuk sesudahnya tidak ikut dihitung.
- Tabel baru `pesan_grup` mencatat semua pesan bot di grup. Pesan dari sebelum ini tidak tercatat, jadi menghapusnya lewat balasan "hapus" di grupnya.
- `hapus_pesan`, `cari_pesan_grup`, dan `kirim_ulang_rekap` hanya untuk operator. Di grup tim, kirim ulang terbatas untuk tim grup itu. Balasan "hapus" di grup ditangani tanpa model.
- Diuji dengan AI sungguhan untuk 17 percakapan. Temuannya: "hapus rekap ini, salah grup" sempat ikut memindahkan tugasnya, jadi aturannya dipertegas.
