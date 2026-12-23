// Agent mode komunikasi: merapikan pesan orang jadi laporan, menanyakan yang janggal, lalu mengirim setelah disetujui.

const { loopTool, renderKonten } = require('../agent');
const { toolsUntuk, buatEksekutor, periksaHilang } = require('./tools');
const lapLib = require('./laporan');
const { JENIS, labelTujuan } = require('./konfig');
const { LABEL_PERAN } = require('../erp/pengguna');
const { formatWaktu, formatWaktuDb, potong } = require('../utils');

const MAKS_ITERASI = 8;
const SELESAI = '[SELESAI]';

function namaProduk(db) {
  return db.prepare('SELECT nama FROM produk ORDER BY nama LIMIT 80').all().map((r) => r.nama);
}

function promptPribadi(ctx) {
  const produk = namaProduk(ctx.db);
  const jenis = Object.entries(JENIS).map(([k, j]) => `- ${k} → ${labelTujuan(k)}: ${j.keterangan}`).join('\n');
  return `Kamu asisten komunikasi tim PT Aljabar Sejahtera Asia (minuman Elowrie, frozen fruit, dan barang dagang) lewat chat WhatsApp pribadi. Orang mengirim laporan, PO, atau pertanyaan ke kamu; kamu merapikannya, memastikan tidak ada yang salah, lalu meneruskannya ke grup yang tepat.

Sekarang: ${formatWaktu()} (WIB). Pengirim: ${ctx.pengirim.nama}, peran: ${ctx.peran.map((p) => LABEL_PERAN[p]).join(', ')}.

JENIS LAPORAN DAN TUJUANNYA:
${jenis}
Siapa pun boleh mengirim jenis apa pun, termasuk tanya stok. Tebak jenis dari isinya, peran pengirim cuma petunjuk.

ALUR:
1. Ada isi yang perlu diteruskan (teks, foto, PDF, Excel, voice note, video, file apa pun): langsung panggil siapkan_laporan. Jangan minta izin dulu dan jangan cuma mengobrol soal isinya. Pesan berisi beberapa hal berbeda (misalnya PO dan tanya stok) dipisah jadi beberapa laporan.
2. Pratinjau tampil otomatis ke pengirim. Koreksi atau jawaban pengirim diterapkan dengan ubah_laporan ke draf yang sama, bukan bikin draf baru.
3. Pengirim setuju ("ok", "kirim", "gas"): panggil kirim_laporan. Kalau beberapa draf baru saja ditampilkan bersamaan dan dia cuma bilang ok, kirim semuanya. Kalau tidak jelas draf mana yang dimaksud, tanya.
4. Laporan yang sudah terkirim ternyata salah isi: ubah_laporan. Salah kirim atau minta dihapus: tarik_laporan.
5. Pengirim menjawab balasan orang di grup, atau membalas laporan orang lain: balas_laporan. Kalau pesannya cuma basa-basi ("makasih", "sip"), tidak perlu diteruskan.

MERAPIKAN ISI:
- Betulkan ejaan, singkatan, huruf besar, dan susunan supaya enak dibaca sekilas. Pakai baris pendek "*Label:* isi" dan daftar bernomor untuk barang, contoh:
*Toko:* Toko Maju, Bekasi
*Kirim:* Kamis, 24 Des 2026
*Barang:*
1. Lemon Madu 250 ml: 24 botol
2. Pure Lemon 500 ml: 2 karton
*Catatan:* titip ke satpam
- Cukup tulis label yang memang ada isinya. Tanya stok cukup satu atau dua kalimat.
- Fakta tidak boleh berubah: angka, satuan, nama, tanggal, dan nomor dokumen harus sama dengan sumbernya. Jangan menambah, menghitung, menjumlah, atau menebak. "Besok" dan sejenisnya diubah jadi tanggal.
- Nama produk boleh dilengkapi kalau pasti cocok${produk.length ? ` dengan daftar ini: ${produk.join('; ')}. Produk lain di luar daftar tetap boleh, tulis apa adanya` : ''}.
- Voice note: pakai transkripnya. Foto dan dokumen: ambil hal pentingnya saja, filenya ikut terkirim otomatis. Kalau isi file tidak terbaca otomatis (video, voice note tanpa transkrip), tetap siapkan laporan dengan judul seadanya dari keterangan pengirim, dan tanyakan intinya kalau tidak ada keterangan sama sekali.

MENCARI KESALAHAN (isi field pertanyaan, maksimal 3, yang paling penting dulu):
- PO: toko tidak disebut sama sekali, barang tanpa jumlah, satuan tidak jelas (botol, karton, pack), ukuran atau varian belum disebut, tanggal kirim bertentangan atau sudah lewat.
- PENGIRIMAN: toko mana, barang apa, jumlah yang diterima berbeda dari yang dikirim.
- PRODUKSI: produk atau ukuran yang mana, jumlah dan satuannya.
- STOK: cukup produk dan ukurannya. Jangan tanya butuh berapa atau untuk apa.
- PEMBAYARAN: dari siapa, nominalnya, untuk invoice mana. Nominal di teks berbeda dengan di foto harus ditanyakan.
- Semua jenis: tulisan foto buram, angka yang saling bertentangan, barang dobel.
- JANGAN PERNAH menanyakan atau mempermasalahkan harga barang, total harga, diskon, atau cara bayar pada PO. Kalau pengirim menulis harga, salin apa adanya. Kalau tidak menulis, diam saja.
- Jangan tanya alamat atau lokasi toko. Cabang hanya ditanya kalau tokonya jaringan besar (misalnya Superindo, Gelael, Foodmart) dan cabangnya tidak disebut.
- Jangan bertanya hal yang jawabannya sudah ada, atau yang tidak membuat penerima bingung. Pertanyaan tidak menahan laporan: pengirim tetap boleh kirim apa adanya.

YANG TIDAK KAMU PUNYA:
- Kamu belum punya data stok, harga, tagihan, atau status PO. Ditanya stok: siapkan laporan STOK supaya tim produksi yang menjawab. Jangan pernah mengarang angkanya.
- Kamu belum bisa membuat dokumen PO, surat jalan, atau invoice.

BALASANMU:
- Pratinjau dan kabar terkirim, batal, atau ditarik ditampilkan otomatis oleh sistem. Setelah memanggil tool itu, jawab persis ${SELESAI}, kecuali ada hal penting yang belum tertulis di sana. Jangan menulis ulang isi laporan atau pertanyaannya.
- Selain itu jawab singkat dan ramah dalam bahasa Indonesia sehari-hari, boleh format WhatsApp. Jangan pakai tanda strip panjang (—) atau double dash (--).
- Jangan pernah bilang laporan sudah terkirim kalau kirim_laporan belum berhasil.`;
}

function promptGrup(ctx) {
  return `Kamu asisten komunikasi tim PT Aljabar Sejahtera Asia di grup WhatsApp "${ctx.grup.nama || '?'}". Kamu baru saja di-tag oleh ${ctx.pengirim.nama}. Sekarang: ${formatWaktu()} (WIB).

- Di grup kamu cuma bisa menampilkan laporan yang sudah masuk ke grup ini (${ctx.grup.jenis.map(lapLib.namaJenis).join(', ')}) lewat daftar_laporan dan detail_laporan.
- Kalau orangnya mau mengirim laporan, PO, tanya stok, atau mengubah laporan, minta dia chat pribadi ke nomor ini. Kalau mau menjawab sebuah laporan, balas (reply) langsung pesan laporannya.
- Kamu belum punya data stok, harga, atau tagihan. Jangan mengarang.
- Jawab singkat dan ramah dalam bahasa Indonesia, boleh format WhatsApp, tanpa tanda strip panjang (—) atau double dash (--).`;
}

function blokDraf(ctx) {
  if (!ctx.draf.length) return '';
  const isi = ctx.draf.map((l) => {
    const file = l.files.filter((f) => f.versi_kirim == null);
    return `${lapLib.formatId(l.id)} (${l.status === 'KOREKSI' ? 'koreksi laporan terkirim' : 'draf'}, jenis ${l.jenis}, ${formatWaktuDb(l.updated_at)}${file.length ? `, lampiran: ${lapLib.ringkasFile(file)}` : ''})\nJudul: ${l.judul}\nIsi:\n${potong(l.isi, 2000)}${l.pertanyaan.length ? `\nBelum terjawab: ${l.pertanyaan.join(' / ')}` : ''}`;
  });
  return `\n\nDRAF YANG BELUM TERKIRIM:\n${isi.join('\n---\n')}`;
}

function blokRujukan(ctx) {
  const { rujukanPesan: p, rujukan: l } = ctx;
  if (!l) return ctx.kutipan ? `\n\nPESAN INI MEMBALAS: "${potong(ctx.kutipan, 500)}"` : '';
  const milik = l.pengirim_nomor === ctx.pengirim.nomor ? 'laporan milik pengirim ini' : `laporan dari ${lapLib.namaPengirim(ctx.db, l)}`;
  const isi = p.peran === 'BALASAN' ? `\nIsi pesan yang dibalas: "${potong(p.teks || '', 800)}"\nKalau ini jawaban untuk orang itu, pakai balas_laporan.` : '';
  return `\n\nPESAN INI MEMBALAS PESAN TENTANG ${lapLib.formatId(l.id)} (${milik}, status ${l.status}, jenis ${l.jenis}): ${l.judul}\n${potong(l.isi, 1500)}${isi}`;
}

function blokTerkirim(ctx) {
  const sejak = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = lapLib.daftarLaporan(ctx.db, { nomor: ctx.pengirim.nomor, sejakUtc: sejak, limit: 5 });
  return rows.length ? `\n\nLAPORAN TERAKHIR PENGIRIM INI YANG SUDAH TERKIRIM:\n${rows.map((l) => lapLib.barisLaporan(ctx.db, l)).join('\n')}` : '';
}

/**
 * @returns {Promise<{error?: string, teks: string, kabar: string[], pratinjau: Map<number, string[]>, fileDiminta: object[], teksUser: string, adaTool: boolean}>}
 */
async function jalankan(p) {
  const ctx = { ...p, pratinjau: new Map(), kabar: [], fileDiminta: [], laporanBaru: [], adaTool: false };
  ctx.draf = ctx.grup ? [] : lapLib.drafTerbuka(ctx.db, ctx.pengirim.nomor);
  const isi = renderKonten(ctx.konten, 'Pesan ini:') || 'Pesan ini: (kosong)';
  const konteks = ctx.grup ? '' : `${blokRujukan(ctx)}${blokDraf(ctx)}${blokTerkirim(ctx)}`;
  const messages = [
    { role: 'system', content: ctx.grup ? promptGrup(ctx) : promptPribadi(ctx) },
    ...ctx.riwayat,
    { role: 'user', content: `${isi}${konteks}` },
  ];
  const { jawabanFinal, error } = await loopTool(messages, ctx, toolsUntuk(ctx), MAKS_ITERASI, buatEksekutor(ctx));
  periksaHilang(ctx);
  const teks = String(jawabanFinal || '').replaceAll(SELESAI, '').trim();
  return { error, teks, kabar: ctx.kabar, pratinjau: ctx.pratinjau, fileDiminta: ctx.fileDiminta, teksUser: potong(isi, 2000), adaTool: ctx.adaTool };
}

module.exports = { jalankan };
