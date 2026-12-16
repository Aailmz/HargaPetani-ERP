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
