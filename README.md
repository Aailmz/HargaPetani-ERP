# Bot WhatsApp Aljabar (Harga Petani)

## Mode komunikasi (bawaan)

Orang chat bot secara pribadi, bot merapikan isinya, menanyakan yang janggal, lalu meneruskannya ke grup. Laporan PO sekaligus menjadi surat jalan dan invoice (lihat [Surat jalan dan invoice](#surat-jalan-dan-invoice)), dan laporan pembayaran melunasi invoicenya (lihat [Pembayaran dan kwitansi](#pembayaran-dan-kwitansi)). Simpan otomatis (dump), stok, dan konsinyasi mati di mode ini. `MODE_BOT=erp` menyalakan lagi alur di bagian-bagian bawah.

**Alur:** kirim teks, foto, voice note, PDF, Excel, video, kontak, atau file apa pun ke chat pribadi bot → pratinjau tampil dengan nomor `LAP-0012` → balas *ok*, atau tulis yang perlu dibetulkan, atau *batal*. Beberapa file beruntun jadi satu laporan (maksimal 10). Kalau dikirim walau masih ada pertanyaan, pertanyaannya ikut tertulis di grup sebagai "Belum dipastikan".

| Jenis | Tujuan | `.env` |
|---|---|---|
| PO | grup PO | `GRUP_PO` |
| Produksi, tanya stok (siapa pun boleh) | grup Produksi | `GRUP_PRODUKSI` |
| Pengiriman | grup Delivery | `GRUP_DELIVERY` |
| Pembayaran, invoice, tukar faktur | grup Payment & Invoice | `GRUP_KEUANGAN` |
| Canvassing | grup Canvassing | `GRUP_CANVASSING` |
| Growth | grup Growth | `GRUP_GROWTH` |
| Kendala | chat pribadi semua operator | - |

- **Balasan dua arah:** balas (reply) laporan bot di grup, isinya diteruskan ke pengirim laporan (ditandai reaksi 📨). Pengirim bisa membalas lagi dari chat pribadi dengan reply pesannya. Kalau tidak di-reply, bot bertanya dulu itu balasan, laporan baru, atau tugas, jadi tidak ada yang masuk grup tanpa sengaja. Pesan grup yang tidak membalas laporan bot tidak dibaca.
- **Salah isi:** bilang ke bot, koreksinya dikirim ulang dengan tanda KOREKSI. **Salah kirim:** "hapus LAP-0012". Lewat 48 jam pesan tidak bisa dihapus, jadi bot mengirim pemberitahuan batal. Yang boleh: pengirimnya atau operator.
- **Hapus pesan bot di grup:** operator membalas (reply) pesannya di grup dengan "hapus", atau lewat chat pribadi: "hapus rekap tadi di grup Canvassing". Berlaku untuk rekap, siaran, jawaban, dan laporan (laporannya ikut tercatat ditarik; pengirimnya sendiri juga boleh). Maksimal 48 jam, dan hanya pesan bot, bukan pesan orang lain.
- **Riwayat:** "PO hari ini apa aja?", "detail LAP-0012". Tiap orang melihat laporannya sendiri dan jenis yang sesuai perannya (pembayaran hanya keuangan dan operator). Di grup, tag bot untuk melihat laporan grup itu.
- **Angka:** angka di hasil rapi dibandingkan dengan pesan asli; yang berbeda diperingatkan di pratinjau.
- **Ringkasan operator:** Senin sampai Jumat 17:00 WIB ke chat pribadi, termasuk tanya stok dan kendala yang belum dibalas (`RINGKASAN_OPERATOR`).
- **Pendaftaran:** hanya nomor terdaftar yang dilayani. Owner atau operator cukup chat "daftarkan 0812xxxx Rani sebagai growth". Peran: operator, sales, produksi, driver, keuangan, growth, purchasing. Orangnya tidak dikabari otomatis, minta dia chat bot duluan.
- **Uji coba:** isi `GRUP_UJI` dengan ID satu grup percobaan, semua laporan masuk ke sana. Kosongkan untuk pindah ke grup asli.

File laporan ada di `data/laporan/`, isinya di tabel `laporan`, `laporan_file`, dan `laporan_pesan`. Batas ukuran file mengikuti `MAX_FILE_MB` (bawaan 10).

### Surat jalan dan invoice

Cara kirim laporannya tetap sama. `DOKUMEN_ERP=off` di `.env` mematikan bagian ini saja.

1. **PO:** kirim PO seperti biasa. Pratinjaunya menampilkan toko, jumlah, harga satuan, dan total yang akan dipakai di dokumen.
   - **Per karton:** "5 karton isi 24 @13.000 per botol" dicatat 120 botol, dan kartonnya ikut tercetak. Kalau tidak jelas harganya per botol atau per karton, bot bertanya.
   - **Sample, bonus, atau gratis** tidak ditanya harganya dan tercetak "Gratis". **Ongkir** ikut ditagih sebagai barisnya sendiri.
2. **Harga dari PO-nya sendiri**, per satuan. Tidak ada daftar harga, dan harga PO lama tidak dipakai. Kalau cuma ada total, tidak ditulis, atau hitungannya tidak cocok, bot bertanya dulu. Laporannya tetap bisa dikirim, tapi PO baru tercatat setelah pertanyaannya dijawab.
3. **Konfirmasi operator:** operator membalas *ok* di chat pribadinya atau di bawah laporannya di grup PO. Langsung bilang *surat jalan* juga boleh, itu sudah termasuk konfirmasi. PO yang dikirim operator sendiri langsung terkonfirmasi.
4. **Driver dan surat jalan:** begitu PO dikonfirmasi, bot menampilkan pilihan driver. Operator membalas angka atau namanya, dan surat jalannya langsung dibuat. Tidak ada surat jalan tanpa driver. Kalau drivernya sudah disebut di PO, atau cuma ada satu driver, cukup balas "surat jalan". PDF-nya sampai ke operator dan driver yang dipilih saja, sales dikabari. Formatnya mengikuti nota surat jalan cetakan Aljabar, termasuk harga dan totalnya, jadi driver melihat harga.
5. **Barang diterima:** driver atau sales mengirim laporan pengiriman dengan foto surat jalan yang sudah ditandatangani, dan menyebut yang jumlahnya beda beserta alasannya ("lemon madu cuma 28, 2 pecah"). Alasan yang belum disebut ditanyakan tapi tidak menahan laporannya, dan bisa menyusul. Diterima lebih dari surat jalan juga bisa, setelah diperingatkan. Operator boleh tanpa foto.
6. **Invoice** terbit dari jumlah yang diterima, bernomor `{DDMM}/{KODE_TOKO}-INV/{YYYY}`, jatuh tempo 7 hari (`TEMPO_HARI` di `erp/nomor.js`), dan dibayar ke rekening BCA Aljabar (`REKENING` di `erp/dokumen.js`). Invoice lama tetap memakai nomor lamanya. Kalau diminta lagi sesudah dicicil atau dipotong retur, PDF-nya memuat sisa tagihan terbaru. PDF-nya sampai ke keuangan dan sales (ke operator kalau belum ada orang keuangan).

- **Mengubah atau membatalkan PO:** koreksi atau tarik laporannya, PO-nya ikut berubah. Koreksi dari sales perlu *ok* operator lagi. Kalau surat jalannya sudah ada, batalkan surat jalannya dulu.
- **Toko dan barang baru** langsung dibuatkan saat PO tercatat, dan ditandai 🆕 di kartu operator. Nama toko yang mirip dengan yang sudah ada ditanyakan dulu.
- **Kiriman tanpa surat jalan dari bot** (nota tulis tangan) tetap laporan biasa, tidak menerbitkan invoice.
- Lainnya: "kirim sisanya", "tutup sisanya", "minta invoice Toko Maju", "PO yang belum dikirim apa aja?", "alamat Toko Maju ...", tukar faktur.
- Stok tidak dicek karena datanya belum ada. Konsinyasi dan retur masih laporan biasa.

### Pembayaran dan kwitansi

Uang yang sudah diterima dari toko dilaporkan seperti biasa ("toko maju udah transfer 300rb" + foto bukti), masuk grup Payment & Invoice. `DOKUMEN_ERP=off` juga mematikan bagian ini.

- **Siapa:** dari keuangan atau operator langsung dihitung. Dari sales atau driver dihitung setelah keuangan membalas *ok* (di chat pribadinya, atau di bawah laporannya di grup). Belum ada orang keuangan: yang dikabari operator.
- **Invoice yang dibayar** dicari sistem: yang disebut nomornya, lalu yang sisa tagihannya pas, lalu mulai dari yang paling lama. Pembagian dan sisanya tampil di pratinjau.
- **Tidak dobel:** transfer yang sudah dilaporkan sales lalu dilaporkan lagi oleh keuangan cukup dikonfirmasi. Yang mirip diperingatkan.
- **Kurang sedikit** (maksimal Rp10.000) ditanya apakah itu biaya admin. **Lebih bayar** dicatat, tapi belum dipasangkan ke invoice mana pun.
- **Cek dan giro** dihitung lunas setelah ada yang bilang gironya sudah cair.
- **Invoice di luar sistem** (invoice lama, nota tulis tangan) tetap laporan biasa, tidak ditanya macam-macam.
- **Kwitansi:** balas "kwitansi" di kabar invoice atau pembayarannya, atau "minta kwitansi Toko Maju". Boleh sebelum dibayar, untuk dibawa saat tukar faktur. Bisa diminta sales, keuangan, dan operator.
- **Salah isi:** koreksi atau tarik laporannya, catatannya ikut berubah. Yang sudah dikonfirmasi cuma bisa dibetulkan keuangan atau operator.
- **Tanya:** "siapa yang belum bayar?", "tagihan Toko Maju berapa?". Driver dan produksi tidak melihat tagihan.

### Bahan baku dan produksi

Semuanya laporan jenis Produksi seperti biasa, masuk grup Produksi. Yang mencatat: purchasing (pembelian), produksi, dan operator. `DOKUMEN_ERP=off` juga mematikan bagian ini.

| Chat | Yang terjadi |
|---|---|
| "beli jeruk medan 120 kg @8.000 di pasar induk" + foto nota | Nomor batch (`B-012`) dibuat otomatis, produksi dikabari. Botol, label, dan kemasan tercatat tanpa nomor batch. |
| "jeruk sudah datang 118 kg, 3 kg busuk" | Batch diterima. Kalau ada yang kurang atau rusak, pembeli dan operator dikabari. |
| "mulai batch 12" | Jam mulai tercatat. |
| "selesai batch 12, jadi 40 liter" | Lama produksi, hasil per kg (dibandingkan produksi sebelumnya), dan tanggal expired dihitung dan ikut ke grup. |

- **Harga beli dan foto nota tidak masuk grup.** Keduanya cuma dikirim ke operator dan keuangan. Purchasing bisa melihat harganya, produksi tidak. Harga yang tertulis di isi laporan ditolak sebelum dikirim.
- **Expired** satu bulan dari tanggal selesai diolah, untuk hasil berupa liter, botol, atau karton. Satu batch yang diolah dua hari punya dua tanggal expired. Pengingatnya ke produksi dan operator, seminggu sebelumnya dan saat harinya (yang jatuh di akhir pekan diingatkan hari Jumat).
- **Barang datang sebelum pembeliannya dilaporkan:** batch dibuat dari laporan penerimaan, lalu yang membeli menyusulkan "untuk B-012".
- **Bahan yang diolah** dianggap semuanya, kecuali disebut ("yang diolah 80 kg").
- **Salah isi:** koreksi atau tarik laporannya, catatannya ikut berubah. Yang sudah dipakai langkah berikutnya tidak bisa ditarik.
- **Tanya:** "batch 12 gimana?", "produksi minggu ini berapa liter?", "apa yang mau expired?".

Datanya di tabel `pembelian`, `pembelian_item`, `produksi`, dan `produksi_hasil`.

### PDF

PDF dibuat dengan Puppeteer, jadi Chrome-nya harus ada di server (`npx puppeteer browsers install chrome`). File-nya di `DIR_DOKUMEN`.

### Tugas dan pengingat (tim Canvassing dan Growth)

Anggota tim = orang dengan peran sales (Canvassing) atau growth (Growth). Perintahnya lewat chat pribadi, atau tag bot di grup timnya.

- **Memberi tugas:** "ingatin Budi kirim laporan besok jam 10", "semua tim isi absen nanti malam", "ingatin aku meeting Jumat sore". Tercatat dengan nomor `des-02`. Tenggat wajib dari pemberi tugas; kalau belum disebut (atau cuma "secepatnya"), bot menanyakan dulu.
- **Nomor tugas:** singkatan bulan tugas dibuat, lalu urutan di bulan itu (`des-02`), mulai lagi dari 01 tiap bulan. Urutannya satu untuk semua tim, jadi nomor di satu grup bisa melompat. Nomornya tetap walaupun tenggatnya mundur ke bulan lain. Kalau bulan yang sama ada di beberapa tahun, yang dipakai yang terbaru. Tugas dari sebelum aturan ini dapat nomor baru, dan nomor lamanya (`T12`) masih dikenali.
- **Persetujuan tenggat:** yang ditugasi langsung ditanya lewat chat pribadi. Dia balas "setuju", atau menolak dengan usulan waktu lain atau alasannya. Pemberi tugas lalu menerima usulan itu, minta tetap, atau menawarkan waktu lain, dan bot menyampaikan bolak-balik sampai sepakat. Selama belum sepakat, tenggat yang lama tetap berlaku. Minta mundur setelah setuju lewat jalur yang sama. Tugas untuk diri sendiri tidak perlu persetujuan.
- **Pengingat pribadi:** satu kali, 1 jam sebelum tenggat, atau 08:00 di hari itu kalau tenggatnya tanpa jam (juga di akhir pekan). Untuk diri sendiri tepat pada jamnya. Bisa diminta jam lain.
- **Siapa ke siapa:** sesama anggota tim; operator ke siapa saja yang terdaftar. Tugas ke orang di luar dua tim itu tidak tampil di grup mana pun. Pengingat urusan pribadi untuk diri sendiri juga tidak tampil di grup.
- **Salah tim:** "des-67 dan des-68 harusnya di grup Growth" memindahkan tugasnya, juga yang sudah selesai. Rekap terakhir yang telanjur memuatnya (maksimal 48 jam) dikirim ulang dengan benar di grup lama dan grup barunya, lalu yang salah dihapus. Yang boleh: pemberi tugas, yang ditugasi, atau operator, dan orang yang ditugasi harus anggota tim tujuannya. Untuk anggota dua tim, tugas baru yang timnya tidak disebut mengikuti tim tugas terakhirnya, dan nama timnya ditulis di kabarnya.
- **Kirim ulang rekap:** operator bilang "kirim ulang rekap sore Growth" lewat chat pribadi, atau men-tag bot di grup timnya. Isinya diperbarui dan yang lama dihapus otomatis. Bisa untuk daftar pagi dan rekap sore dalam 48 jam terakhir.
- **Perkembangan:** balas "selesai", "des-02 dan des-05 selesai", atau "semua selesai" (hanya kena tugas milik yang membalas), atau ceritakan kendalanya; pemberi tugas dikabari dan bisa menanggapi lewat bot. Yang ditugasi boleh menunda pengingatnya, tapi mengubah tenggat atau membatalkan hanya pemberi tugas atau operator.
- **Pagi 08:00, Senin sampai Jumat, chat pribadi:** satu pesan per orang berisi tugasnya hari ini dan yang telat, tenggat dari hari sebelumnya yang menunggu jawabannya, dan tugas darinya yang lewat tenggat tapi tidak tampil di grup mana pun. Pengingat jam 08:00 untuk tugas yang sudah tertulis di sini tidak dikirim lagi.
- **Pagi 08:00, Senin sampai Jumat, grup:** cuma tugas yang sudah lewat tenggat dan belum selesai, per orang dengan tag nama. Tugas hari ini hanya masuk ke chat pribadi orangnya. Bisa dibalas langsung ("des-02 selesai"). Tidak dikirim kalau tidak ada yang lewat, atau kalau bot baru nyala setelah jam 12.
- **Sore 17:00, Senin sampai Jumat, Canvassing:** rekap yang selesai dan belum, plus jumlah laporan yang masuk per orang.
- **Sore 17:00, Senin sampai Jumat, Growth:** per orang, tugas yang belum selesai (tenggatnya sudah lewat atau hari ini), yang selesai sejak rekap sebelumnya, dan jumlah laporan masuknya. Yang ditag cuma yang masih punya tugas belum selesai. Yang paling atas selalu orang di `teratas` (`komunikasi/konfig.js`), lalu yang tugasnya belum selesai. Di akhir bot bertanya mana yang sebenarnya sudah selesai.
- Yang belum selesai muncul lagi di hari kerja berikutnya. Libur nasional tidak dikenali otomatis; owner yang bilang ke bot (lihat Jadwal pesan otomatis).
- **File:** foto, PDF, voice note, video, atau file apa pun di pesan yang sama ikut ke orangnya saat memberi tugas, membalas, melapor kendala, atau selesai. File tugas dikirim lagi saat pengingat dan bisa diminta ("mana foto des-02?"). File yang dikirim lebih dulu, sebelum bilang itu tugas, tetap bisa dipakai. Di grup, file ikut kalau menempel di pesan yang men-tag bot atau kalau men-tag bot sambil membalas file itu.
- Tugas berulang untuk satu orang ("ingatin Budi tiap Senin") belum ada. Yang berulang untuk tim Canvassing ada di [Jadwal canvassing](#jadwal-canvassing). Pengingat yang gagal terkirim dicoba 5 kali, lalu pemberi tugas diberi tahu.

Datanya di tabel `tugas`, `tugas_pesan`, `tugas_file` (filenya di `data/laporan/`), dan `pesan_grup` (semua pesan bot di grup). Jam bawaannya dari `JAM_TUGAS_PAGI` dan `JAM_TUGAS_SORE`.

### Jadwal canvassing

Pesan berulang ke grup Canvassing. Yang mengatur: operator dan tim canvassing, lewat chat pribadi atau tag bot di grup Canvassing. Langsung berlaku, dan bot menampilkan hari, jam, isi, dan tanggal kirim berikutnya.

- **Buat:** "tiap Senin jam 8 ingetin tim canvassing kirim rute mingguan", "jadwal canvassing: Senin Bekasi, Selasa Depok, jam 7.30", "tiap tanggal 1 dan 15 jam 9 cek display". Bisa dibatasi sampai tanggal tertentu.
- **Ubah:** "yang Depok pindah ke Kamis", "J-3 jam 9 aja", "J-3 berhenti dulu", "hapus J-3". Daftarnya: "jadwal canvassing apa aja?".
- **Sabtu dan Minggu** cuma dikirim kalau memang diminta. Tanggal 31 di bulan yang lebih pendek jatuh di hari terakhirnya.
- **Libur dari owner** berlaku juga di sini. Yang terlewat saat libur tidak disusulkan.
- **Bot sempat mati:** masih dikirim kalau telatnya maksimal 3 jam.

Datanya di tabel `pesan_rutin`.

### Siaran (khusus owner)

Hanya nomor `OWNER_JID`, lewat chat pribadi. Contoh: "broadcast ke semua grup besok libur", "umumin ke grup PO ...", "bilangin Budi suruh telpon aku".

- **Tujuan:** semua grup di tabel atas (yang ID-nya sudah diisi), grup tertentu, orang tertentu, satu peran, atau semua orang terdaftar. Isinya boleh beda per grup. Lampiran di pesan yang sama ikut ke semua tujuan.
- **Nama pengirim:** pengumuman tidak menyebut dari siapa, kecuali diminta ("tulis dari Mirza"). Titipan pesan untuk satu orang selalu menyebut nama owner.
- **Persetujuan:** pratinjau tampil persis seperti yang akan diterima, dan baru terkirim setelah *ok*. Kalau ada yang gagal, *ok* berikutnya cuma mengirim ke yang gagal.
- **Salah kirim:** "hapus siaran tadi" menghapusnya dari semua tujuan, maksimal 48 jam setelah dikirim.
- **Balasan:** jawaban lewat chat pribadi, termasuk file, diteruskan ke owner. Balasan di grup tidak diteruskan.

Datanya di tabel `siaran` dan `siaran_pesan`.

### Jadwal pesan otomatis (khusus owner)

Lewat chat pribadi, langsung berlaku tanpa restart. Setelah tiap perubahan bot menampilkan jadwal lengkapnya. Yang diatur: daftar tugas pagi di grup, daftar tugas pagi ke chat pribadi, rekap sore di grup, ringkasan ke operator, pengingat expired, dan jadwal canvassing (cuma jalan atau berhenti; hari dan jamnya diatur di [Jadwal canvassing](#jadwal-canvassing)).

- **Libur:** "besok libur", "libur 25 Des sampai 1 Jan". Semua pesan di atas berhenti di tanggal itu lalu jalan lagi sendiri. "Besok tetap masuk" membatalkannya.
- **Stop:** "stop pesan di grup sampai aku bilang lagi", "grup Growth jangan dikirimi rekap sore". "Nyalakan lagi" mengembalikan jam yang terakhir dipakai.
- **Ganti jam:** "daftar pagi jam 9 aja", "rekap sore Senin depan jam 4", "mulai Senin rekapnya jam 4". Bisa per grup, untuk seterusnya atau tanggal tertentu.
- **Jam yang sudah lewat** hari itu tidak langsung memicu kiriman; perubahannya mulai hari kerja berikutnya.
- **Yang tetap jalan saat libur:** pengingat tenggat tugas ke chat pribadi, sama seperti di akhir pekan. Sabtu dan Minggu tidak pernah ada pesan otomatis lain, kecuali jadwal canvassing yang memang diminta di hari itu.
- Rekap sore dan ringkasan pertama setelah libur mencakup semua yang masuk sejak rekap sebelumnya (paling lama 14 hari).

Datanya di tabel `jadwal_tetap` dan `jadwal_khusus`, mengalahkan nilai di `.env`.

### Catat otomatis ke Google Sheets

Isi `SHEET_DATA_ID` dengan ID (atau link) sheet data bot, dan share sheet-nya sebagai Editor ke `client_email` di file `GOOGLE_SERVICE_ACCOUNT_PATH`. **Isi di satu bot saja** (yang di VPS). Kosong = mati.

- **Yang dicatat:** laporan yang sudah terkirim lewat chat pribadi bot, dan semua tugas kecuali pengingat untuk diri sendiri. Dicek tiap menit. Pesan yang diketik langsung di grup tidak ikut.
- **Pembelian dan produksi per batch** ditulis langsung dari catatannya, tanpa harga beli dan tanpa tautan foto nota.
- **Pembayaran yang melunasi invoice di sistem** juga ditulis langsung dari catatannya. Statusnya "Perlu dicek" sampai dikonfirmasi keuangan.
- **Laporan lain:** AI menyalin isinya ke tab PO, Pengiriman, Pembayaran, Produksi & Stok, Rusak & RB, atau Catatan Lain. Angka, nomor, dan tanggal yang tidak ada di laporannya dikosongkan dan ditulis di Perlu Dicek. Semua laporan punya satu baris di Log Sumber.
- **Koreksi dan tarik:** baris lamanya diganti atau dihapus. Isian orang di baris itu ikut tertimpa kalau laporannya dikoreksi lewat bot.
- **PO dan kiriman** ditautkan otomatis kalau pasangannya pasti satu. Kalau ragu, masuk Perlu Dicek.
- **Dobel:** nomor PO atau surat jalan yang sama untuk toko yang sama tidak ditulis dua kali.
- **Boleh diubah orang:** isi sel, urutan, filter, dan Status di Perlu Dicek. **Jangan diubah:** nama tab, judul kolom, dan kolom Sumber. Kalau berubah, bot berhenti mencatat dan alasannya tertulis di log.
- **Kalau Sheets atau AI bermasalah,** laporan ke grup tetap jalan. Pencatatannya menyusul sendiri.

### Foto dan file di Google Drive

Lampiran laporan yang sudah terkirim, dan file dari dump lama, diunggah ke Google Drive. Tautannya ditulis di kolom **Foto** pada setiap baris laporan itu. File aslinya tetap ada di folder `data`.

Pemasangan, sekali saja:

1. Buka [script.google.com](https://script.google.com) dengan akun yang Drive-nya dipakai menyimpan foto, buat project baru, lalu tempel isi `scripts/penerima-foto.gs`. Ganti `KUNCI` dengan teks acak yang panjang.
2. Klik Deploy > New deployment > Web app. Isi *Execute as: Me* dan *Who has access: Anyone*, lalu izinkan aksesnya.
3. Isi `DRIVE_FOTO_URL` (alamat Web app) dan `DRIVE_FOTO_KUNCI` di `.env`, lalu restart bot. **Isi di satu bot saja** (yang di VPS). Kosong = mati.

- Foto disimpan di folder "Foto Bot Aljabar", dipisah per bulan. Foldernya boleh dipindah atau diganti namanya. Yang bisa membuka foto cuma orang yang diberi akses ke folder itu.
- Diperiksa tiap menit, paling banyak 10 file sekali jalan. Yang gagal dicoba lagi sendiri.
- Tab tanpa kolom Foto dilewati. Kolomnya harus tepat setelah kolom terakhir yang diisi bot.
- Laporan yang ditarik tidak menghapus fotonya di Drive.

### Data lampau

Riwayat grup PO dan Payment dari sebelum laporan dicatat lewat bot bisa ditanyakan di chat pribadi: "Toko Maju pernah order apa aja?", "total Lemon Madu bulan Juli", "transfer Toko Maju bulan lalu", "PO Toko Maju yang Juli sudah dibayar belum?".

- **Siapa:** PO untuk sales, keuangan, dan operator. Pembayaran dan chat aslinya hanya untuk keuangan dan operator. Di grup tidak dijawab.
- **Memuat datanya:** `node scripts/muat-lampau.js <file.json>`. Aman dijalankan ulang dan saat bot menyala, karena isinya diganti seluruhnya. Filenya berisi chat asli, jadi jangan masuk git. Selama belum dimuat, bot tidak menawarkan pencarian ini.
- **Terpisah** dari PO, invoice, dan tagihan yang berjalan (tabel `lampau_*`), jadi tidak mengubah tagihan, stok, atau nomor dokumen. Harganya tidak dipakai untuk PO baru.
- Yang masih meragukan tetap tercatat dengan alasannya. Kiriman yang sengaja dilewati ada di `lampau_dilewati`.
- **PO dan pembayarannya** sudah dipasangkan (tabel `lampau_pasangan`), hanya untuk keuangan dan operator. Isinya sama dengan tab "PO - Pembayaran" di sheet `SHEET_DATA_ID`. Orang mengisi kolom Konfirmasi di sana (Benar / Salah / Selesai), dan bot membacanya sebelum menjawab, paling sering sekali per menit. Kalau sheet tidak terbaca, dipakai jawaban terakhir. Kolom Kunci di tab itu tersembunyi dan jangan diubah.
- "PO belum ketemu pembayaran" bukan berarti belum dibayar: bisa tunai, atau buktinya tidak dikirim ke grup.

---

# Mode ERP dan dump (`MODE_BOT=erp`)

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
| `data/grup.json` | Semua grup WhatsApp yang diikuti bot: ID (`...@g.us`), nama, jumlah anggota. Diperbarui tiap bot tersambung dan saat bot masuk grup baru atau nama grup berubah; daftarnya juga tampil di log saat start |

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

Salin `.env.example` menjadi `.env`, lalu isi variabel yang dibutuhkan (`AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `OWNER_JID`, dll.).

Impor master toko, produk, histori pengiriman, harga, dan stok masuk dari Excel (idempoten, aman dijalankan berulang):

```bash
npm install
node scripts/import-excel.js ./data-source/RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx
```

Hasil impor dan laporan validasi tersimpan di `data/import-report.md`.

### 2. Variabel `.env` Tambahan ERP

```env
ERP_USERS=                               # lama, opsional: nomor yang otomatis dianggap operator
GUDANG_DEFAULT=DEPOK
STOK_CUTOFF=2026-08-08
PENGINGAT_TAGIHAN=senin 08:00            # hari + jam WIB pengingat tagihan mingguan, atau off
PENGINGAT_KONSINYASI=1 09:00             # tanggal (1-28) + jam WIB pengingat laporan konsinyasi bulanan, atau off
KWITANSI_SUFIKS=                         # akhiran nomor kwitansi {NNN}/{DDMM}/{SUFIKS}; kosong = kode toko
KWITANSI_PENANDATANGAN=                  # nama di bawah tanda tangan kwitansi; kosong = "Finance Aljabar Sejahtera Asia" saja
KWITANSI_KOTA=Depok
KWITANSI_METODE=                         # teks metode pembayaran; kosong = transfer BCA Aljabar
GUDANG_PRODUKSI=                         # opsional: gudang tujuan hasil produksi kalau tidak ada permintaan yang menunggu (default GUDANG_DEFAULT)
EXCEL_SUMBER=./data-source/RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx
DIR_DOKUMEN=./data/dokumen
DRAFT_MENIT=30
AUTO_SIMPAN=off                          # bawaan off agar setiap PO melalui draft + konfirmasi
```

### 3. Peran pengguna

Setiap nomor WA punya satu atau beberapa peran: **operator**, **sales**, **produksi**, **driver**, **keuangan**. Owner (`OWNER_JID`) otomatis punya semua peran, dan nomor di `ERP_USERS` (lama) dianggap operator.

- Operator mendaftarkan orang lewat chat: `daftarkan 0812xxxx Fikri sebagai sales, kode FR`, `tambahkan peran keuangan untuk 0813xxxx`, `nonaktifkan 0814xxxx`, `siapa saja yang terdaftar?`. Orang yang didaftarkan langsung dapat sapaan dari bot.
- Kode sales (2-4 huruf) dipakai di nomor PO. Kalau tidak diatur, diambil dari 2 huruf pertama nama.
- Tool yang ditawarkan ke model disaring per peran, dan setiap tool mengecek ulang peran pengirim.

| Aksi | Peran |
|---|---|
| Kirim PO, ubah/batalkan PO sendiri yang masih menunggu konfirmasi, lengkapi master toko | sales, operator |
| Approve, tolak, ubah, batalkan PO apa pun (sebelum ada invoice) | operator |
| Buat / batalkan surat jalan (DO); invoice ikut batal | operator, keuangan |
| Lapor barang diterima toko (foto surat jalan) | driver, sales pemilik PO, operator |
| Tutup sisa PO yang tidak jadi dikirim | operator |
| Ajukan tukar faktur | sales (invoice dari PO miliknya), operator |
| Konfirmasi / kembalikan tukar faktur | keuangan, operator |
| Daftar surat jalan & invoice | semua peran (sales dan driver hanya miliknya) |
| Catat pembayaran | keuangan, operator (langsung resmi); sales (menunggu konfirmasi keuangan) |
| Konfirmasi pembayaran, giro cair, tolak pembayaran; impor & cocokkan mutasi bank; kirim pengingat | keuangan, operator |
| Kwitansi per invoice | keuangan, operator, sales (invoice miliknya) |
| Daftar tagihan & riwayat pembayaran | semua peran (sales hanya miliknya) |
| Laporan penjualan konsinyasi | sales (toko miliknya), operator, keuangan |
| Batalkan laporan konsinyasi | operator, keuangan |
| Catat retur | sales (toko miliknya), driver, operator, keuangan |
| Retur diterima gudang | driver, produksi, operator |
| Lihat titipan & retur | semua peran (sales hanya tokonya) |
| Status dan daftar PO, kirim ulang PDF | semua peran (sales hanya melihat PO miliknya) |
| Cek stok, rekap pengiriman, cari master | siapa saja |
| Atur pengguna, atur buffer produksi & isi per karton | operator |
| Lapor hasil produksi, lihat kebutuhan produksi | produksi, operator |

### 4. Alur PO di WhatsApp

1. **Sales kirim PO** (teks, foto, PDF, atau Excel), contoh:
   `kirim ke gelael mt haryono tgl 21 nov: lemon madu 500 x12, pure lemon 250 x24, po PO-0000-202611-02630`
2. Bot mencocokkan toko & produk ke master, mengambil harga terakhir, mengecek stok teoritis, lalu membalas **Kartu Draft PO** (belum tersimpan). Koreksi bila perlu (`gudang kodau`, `qty pure lemon jadi 12`, `batal`), lalu balas **`ya`**.
3. PO tersimpan dengan nomor dari bot, format standar sales `{KODE}{NNN}-{YYMMDD}` (contoh `FR001-261221`, urut per sales per hari, tidak pernah dipakai ulang). Status **Menunggu konfirmasi**.
4. **Semua operator dapat kartu PO lewat chat pribadi.** Cukup *balas kartu itu*: `ok` untuk approve, `tolak stok habis`, atau tulis perubahannya (`qty jadi 24`, `ok tapi kirim tanggal 23`). Satu operator cukup; operator lain dikabari bahwa PO sudah di-approve, dan approve kedua ditolak dengan menyebut siapa yang sudah approve.
5. **Sales dikabari** setiap kali PO-nya di-approve, ditolak (beserta alasannya), diubah, atau dibatalkan. PO yang dibuat operator langsung disetujui, dan operator lain dikabari.
6. **Surat jalan, barang diterima, invoice**: lihat bagian 4c.
7. Tanya kapan saja: `PO FR001 sampai mana?` (status + riwayat siapa melakukan apa), `PO yang menunggu konfirmasi`, `PO Fikri minggu ini`, `stok lemon madu 250 berapa?`, `rekap september per toko`.

Membalas kartu bot (kartu PO baru, kartu approve, kartu status) selalu dianggap membahas PO di kartu itu, jadi nomor PO tidak perlu diketik ulang. Di grup, draft PO dipisah per pengirim, jadi dua sales bisa membuat draft bersamaan. Bot tetap membaca dan membalas di grup seperti biasa (lewat tag atau balasan ke pesan bot).

### 4b. Stok dan produksi

Produksi tidak 1:1 dengan PO. Bot hanya mengabari produksi kalau stok gudang tidak cukup.

1. Saat PO di-approve (termasuk PO operator yang langsung disetujui), bot menghitung stok tersedia di gudang PO: stok teoritis dikurangi qty PO lain yang sudah di-approve tapi belum keluar gudang (belum ada surat jalannya), ditambah produksi yang masih berjalan.
2. Kalau kurang, bot membuat **permintaan produksi** = kekurangan + buffer produk, lalu mengirimnya ke semua orang berperan **produksi**, contoh: `RTD Lemon Madu 500 · kurang 28 + buffer 24 = 52 botol (4 karton + 4)`. PO tetap jalan; kartu approve diberi catatan `⚠️ Stok DEPOK kurang ...`.
3. PO yang sudah di-approve lalu diubah hanya menambah permintaan sebesar kekurangan tambahan (buffer tidak dihitung dua kali). Produk yang dihapus, gudang yang diganti, atau PO yang dibatalkan membuat permintaan lamanya dibatalkan, dan produksi dikabari.
4. Produksi melapor hasil yang sudah masuk gudang: `sudah produksi lemon madu 500 4 karton`. Stok bertambah (`stok_masuk`, sumber `PRODUKSI`) dan permintaan ditutup urut dari yang paling lama. Operator dikabari stok terbarunya; sales dikabari kalau stok untuk PO-nya sudah siap.
5. Atur per produk: `buffer lemon madu 500 jadi 24`, `isi karton lemon madu 500 12 botol` (operator). Buffer bawaan 0. Tanya: `produksi apa aja yang masih kurang?`, `stok lemon madu 500 berapa?` (menampilkan teoritis, sudah dipesan, sedang diproduksi, dan sisa bebas).

Stok KODAU belum bisa dihitung (tidak ada data barang masuk), jadi PO dari KODAU belum dicek otomatis dan kartunya memberi tahu hal itu.

### 4c. Surat jalan (DO), barang diterima, invoice, tukar faktur

1. **Surat jalan** dibuat dari PO yang sudah di-approve (operator/keuangan): `buat surat jalan PO FR001 pakai Joko`. Nomor `DO/{DDMM}/{KODE_TOKO}/{YYYY}` (contoh `DO/2211/GELAELMT/2026`), tanggal = tanggal kirim PO (atau hari ini kalau sudah lewat). Barang dianggap keluar gudang dan stok terpotong. PO jadi *dalam pengiriman*. Invoice **belum** dibuat.
2. **Kirim sebagian**: `kirim sebagian PO FR001: lemon madu 500 12`. Sisanya tetap tercatat di PO (dan tetap dihitung "dipesan" di stok) sampai dikirim dengan surat jalan berikutnya atau ditutup operator (`tutup sisa PO FR001, toko cukup segini`).
3. **Driver** dapat kartu antar barang + PDF surat jalan lewat chat pribadi. Kalau driver tidak disebut, semua driver dikabari. Setelah barang diterima, driver *membalas kartu itu* dengan foto surat jalan bertanda tangan (wajib foto untuk driver/sales, operator boleh tanpa foto). Barang yang ditolak toko ditulis qty diterimanya: `pure lemon 250 diterima 10, 2 penyok`.
4. **Invoice terbit otomatis** saat barang diterima, dari qty yang diterima (toko konsinyasi juga; skema bayarnya di 4e). Nomor `{DDMM}/{KODE_TOKO}-INV/{YYYY}` dari tanggal terima (invoice lama: `{DDMM}/{KODE_TOKO}/INV{YYYY}`). Barang yang ditolak dianggap kembali ke gudang (stok bertambah lagi) dan jadi sisa PO. Keuangan dan sales dapat kartu invoice + PDF. PO *selesai* kalau semua surat jalan diterima dan tidak ada sisa.
5. **Tukar faktur**: sales/BMA melapor `invoice 2211/GELAELMT-INV/2026 dan 2211/GELAELMT-INV/2026-1 sudah tukar faktur` (boleh dengan foto tanda terima). Keuangan dapat kartu per invoice dan cukup *membalas*: `ok` untuk konfirmasi, atau `tolak belum distempel` untuk mengembalikan ke sales. Tanya: `invoice yang belum tukar faktur`, `tukar faktur yang menunggu konfirmasi`, `DO yang masih di jalan`.
6. **Batal**: `batalkan DO/2211/GELAELMT/2026` membatalkan surat jalan beserta invoicenya kalau sudah terbit. Stok kembali, nomor tidak dipakai ulang, driver dan keuangan dikabari, dan PO bisa dikirim ulang.

Foto bukti terima dan tukar faktur disimpan di `DIR_DOKUMEN/bukti`.

### 4d. Pembayaran, kwitansi, pengingat, mutasi bank

1. **Catat pembayaran**: `Gelael transfer 620rb untuk INV 2311/GELAELMT-INV/2026 dan 2311/GELAELMT-INV/2026-1, dipotong admin 10rb`. Satu pembayaran boleh untuk beberapa invoice. Invoice boleh dibayar beberapa kali, dan potongan (admin, promo) ikut menutup tagihan. Kalau invoice tidak disebut (`toko X bayar 500rb`), uang dialokasikan ke invoice toko itu dari yang paling lama. Lebih bayar dicatat sebagai sisa yang belum dialokasikan. Nomor pembayaran `BYR/{YYMMDD}/{NNN}`.
2. **Status**: dicatat keuangan/operator = diterima. Dicatat sales (mis. terima tunai) = *menunggu konfirmasi*, dan keuangan dapat kartu lalu cukup membalas `ok` atau `tolak ...`. Cek/giro = *belum cair* sampai keuangan bilang `giro BYR/... cair`. Invoice baru lunas dari pembayaran yang diterima. Pembayaran yang dibatalkan (salah catat, giro ditolak) membuka tagihannya lagi.
3. **Kwitansi per invoice** (untuk tukar faktur): `buatkan kwitansi INV 2311/GELAELMT-INV/2026`. PDF A5 segaya dengan invoicenya, dengan terbilang. Nomor `{NNN}/{DDMM}/{SUFIKS}`: NNN urut per tahun, SUFIKS = `KWITANSI_SUFIKS` atau kode toko. Minta lagi = kwitansi yang sama.
4. **Pengingat tagihan** tiap Senin 08:00 WIB (`PENGINGAT_TAGIHAN`). Tiap sales dapat daftar invoice belum lunas di tokonya. Keuangan dapat semua toko, ditambah giro jatuh tempo 7 hari ke depan, pembayaran yang menunggu konfirmasi, dan mutasi bank yang belum dicocokkan. Tidak ada jatuh tempo invoice; yang ditampilkan umur invoice. Tidak terkirim dua kali walau bot restart. Pratinjau: `lihat isi pengingat tagihan`.
5. **Mutasi bank**: bank dan API-nya belum ada, jadi keuangan mengirim file mutasi (CSV/Excel dari internet banking) ke bot. Hanya uang masuk yang dicatat; impor ulang tidak menggandakan. Bot menyarankan invoice dengan sisa yang sama (atau total sisa satu toko), tapi tidak pernah mencatat pembayaran sendiri; keuangan yang memilih. Adapter API bank nanti cukup didaftarkan di `erp/bank.js` (`daftarkanAdapter`, `BANK_ADAPTER`).
6. Tab **TAGIHAN** di Google Sheets ditulis ulang otomatis: invoice, terbayar, sisa, status bayar, tukar faktur, kwitansi. Data lama (impor Excel dan invoice tahap 1) tetap dianggap invoice + surat jalan satu nomor.

### 4e. Konsinyasi dan retur

1. **Invoice tetap terbit saat terima**, sama seperti toko beli putus. Bedanya, barang di toko KONSINYASI dicatat sebagai *titipan* per DO, dan skema bayarnya beda:
   - **Tukar faktur** invoice konsinyasi baru bisa diajukan sales setelah titipan DO itu habis (terjual/rusak semua). Operator boleh memaksa.
   - **Retur memotong invoice**: nomor invoice tetap, tagihannya jadi invoice − nilai retur. Kwitansi dibuat dari nilai setelah potongan; kwitansi lama yang nilainya jadi beda otomatis dibatalkan.
2. **Laporan penjualan** (asumsi: bulanan), hanya untuk memantau titipan, *tidak* membuat invoice: `Raden Sanim 3 November: lemon madu 250 laku 15, rusak 2` atau `sisa di rak 3`. Per produk cukup terjual *atau* sisa; produk yang tidak disebut dianggap tidak berubah. Periode kosong = bulan lalu kalau masih tanggal 1-10, selain itu bulan berjalan. Nomor laporan `KNS/{KODE_TOKO}/{YYYYMM}`.
   - Terjual dihitung FIFO: titipan dari DO paling lama habis dulu. DO yang titipannya habis disebut di kartu, dan invoicenya *siap tukar faktur*.
   - Yang rusak otomatis jadi **retur** (memotong invoice DO asalnya) dan driver/operator dapat kartu untuk mengambilnya. Keuangan dikabari potongan dan invoice yang siap tukar faktur.
   - Laporan kedua untuk periode yang sama ditolak kecuali disebut *tambahan*. Laporan yang salah dibatalkan operator/keuangan (retur rusaknya ikut batal kalau belum sampai gudang), lalu lapor ulang.
3. **Retur di luar laporan** (kedaluwarsa, ditarik karena tidak laku): `retur dari Raden Sanim 3 lemon madu 250 5 botol, masih bagus`. Nomor `RTR/{YYMMDD}/{NNN}`. Titipan langsung berkurang dan invoice DO asalnya (paling lama dulu) dipotong. Driver *membalas kartu retur* `sudah sampai gudang`; barang **layak** masuk stok gudang lagi, barang **rusak** hanya tercatat. Retur yang belum sampai gudang bisa dibatalkan (potongannya kembali). Retur hanya untuk barang titipan.
4. **Tanya**: `titipan di Raden Sanim 3`, `siapa yang belum lapor konsinyasi November`, `invoice konsinyasi yang siap tukar faktur`, `retur yang belum sampai gudang`. Daftar tagihan menandai invoice konsinyasi (titipan sisa / siap tukar faktur) dan potongan returnya.
5. **Pengingat bulanan** tanggal 1 jam 09:00 WIB (`PENGINGAT_KONSINYASI`): tiap sales dapat daftar toko konsinyasinya yang belum lapor bulan lalu beserta sisa titipannya, plus invoice yang siap tukar faktur. Operator dan keuangan dapat ringkasan semua toko dan retur yang belum sampai gudang. Kalau bot mati di tanggal itu, pengingat menyusul saat bot nyala lagi di bulan yang sama.
6. **Pengaman**: DO konsinyasi yang titipannya sudah terjual atau diretur tidak bisa dibatalkan sebelum laporan/returnya dibatalkan.
7. Tab **TITIPAN** (per toko & produk: diterima, terjual, retur, sisa, nilai, umur) dan **RETUR** (dengan nilai dan invoice yang dipotong) di Google Sheets ditulis ulang otomatis. Tab TAGIHAN punya kolom Jenis dan Retur.

Riwayat status tersimpan di tabel `pesanan_event`, isi PO di `pesanan` dan `pesanan_item`, dan kartu WA yang membahas PO di `pesanan_pesan`. Tab **PESANAN** di Google Sheets ditulis ulang otomatis (500 PO terbaru) setiap ada perubahan.

### 5. Uji Tanpa WhatsApp & Tanpa Kunci AI (`scripts/simulate.js`)

```bash
node scripts/simulate.js buat_draft_po '{"toko":"gelael mt haryono","tanggal":"21 nov","no_po_toko":"PO-0000-202611-02630","item":[{"produk":"lemon madu 500","qty":12},{"produk":"pure lemon 250","qty":24}]}'
node scripts/simulate.js ubah_draft '{"gudang":"KODAU"}'
node scripts/simulate.js ubah_draft '{"gudang":"DEPOK"}'
node scripts/simulate.js konfirmasi_draft '{}'
node scripts/simulate.js buat_do '{"no_po":"<nomor PO dari langkah sebelumnya>"}'
node scripts/simulate.js lapor_terima '{"no_do":"<nomor DO dari langkah sebelumnya>"}'
node scripts/simulate.js catat_pembayaran '{"jumlah":420000,"invoice":[{"no_inv":"<nomor invoice>"}]}'
node scripts/simulate.js daftar_tagihan '{}'
node scripts/simulate.js titipan_konsinyasi '{}'
node scripts/simulate.js lapor_konsinyasi '{"toko":"pm raden sanim 3","periode":"november","item":[{"produk":"lemon madu 250","terjual":15,"rusak":2}]}'
node scripts/simulate.js cek_stok '{"produk":"lemon madu 250"}'
node scripts/simulate.js rekap_pengiriman '{"toko":"gelael mt haryono"}'
node scripts/simulate.js batalkan_pengiriman '{"no_inv":"<nomor DO atau invoice>","alasan":"uji demo"}'
```

### 6. Menjalankan Unit Test

```bash
npm test
```

### 7. Cermin Google Sheets ERP (Opsional)

Jika `GOOGLE_SERVICE_ACCOUNT_PATH` dan `GOOGLE_SPREADSHEET_ID` diisi, bot otomatis menyinkronkan 4 tab cermin (`Pengiriman`, `Master Toko`, `Master Produk`, `Stok`) dengan jeda debounce 5 detik. Jika kredensial kosong, sinkronisasi dilewati tanpa error.

