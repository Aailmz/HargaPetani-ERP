// Mengurai satu laporan yang sudah terkirim jadi baris tabel untuk Google Sheets.
// Model cuma menyalin isi laporan ke kolomnya; angka, nomor, dan tanggalnya diperiksa lagi di sini.

const { isiFormulir } = require('../agent');
const { ambilAngka } = require('./angka');
const { potong, parseTanggalIndo, rupiah } = require('../utils');

const KATEGORI = ['Elowrie RTD', 'Elowrie Pure', 'Frozen', 'Bahan & dagangan', 'Sayur & bumbu', 'Ongkir', 'Belum jelas'];
const JENIS_BAYAR = ['Transfer', 'Setoran tunai', 'Cek giro', 'Tagihan (tukar faktur)'];
const JENIS_PRODUKSI = ['Hasil produksi', 'Siap kirim', 'Stok', 'Kebutuhan', 'Bahan masuk'];
const MAKS_SUMBER = 9000;
const TOKO_KOSONG = 'Toko tidak disebut';

const teks = (description) => ({ type: 'string', description });
const angka = (description) => ({ type: 'number', description });
const daftar = (description, properties, required) => ({ type: 'array', description, items: { type: 'object', properties, required } });
const TANGGAL = 'YYYY-MM-DD. Kosongkan kalau tidak disebut.';

const BARANG = daftar(
  'Satu entri per barang, jangan ada yang terlewat.',
  {
    produk: teks('Nama produk beserta ukurannya.'),
    kategori: { type: 'string', enum: KATEGORI },
    qty: angka('Jumlah, dalam satuan yang sama dengan satuan harganya. "10 pack isi 5 sachet @8.000 per sachet" berarti 50 sachet. Kosongkan kalau tidak disebut.'),
    satuan: teks('botol, pack, kg, karton, dst.'),
    harga: angka('Harga per satuan dari laporan, nota, atau surat jalan, dalam rupiah. Kosongkan kalau tidak tertulis.'),
  },
  ['produk', 'kategori'],
);
const CATATAN = teks('Info penting yang belum tertulis di kolom lain, satu kalimat pendek. Biasanya kosong. "Barang kondisi baik & sesuai surat jalan" tidak perlu ditulis.');

const TABEL = {
  po: daftar(
    'Pesanan. Satu entri per toko per PO.',
    {
      no_po: teks('Persis seperti tertulis, tanpa spasi. Kosongkan kalau tidak ada.'),
      tanggal_po: teks(`Tanggal pesanannya, bukan tanggal kirim. ${TANGGAL}`),
      toko: teks('Nama toko beserta cabangnya.'),
      sales: teks('Nama sales kalau disebut. Kosongkan kalau tidak.'),
      tanggal_kirim: teks(TANGGAL),
      barang: BARANG,
      total: angka('Total yang tertulis di laporan. Jangan menghitung sendiri.'),
      pic: teks('Nama orang di toko itu.'),
      no_wa: teks('Nomor WA orang di toko itu.'),
      alamat: teks('Alamat toko.'),
      catatan: CATATAN,
    },
    ['toko', 'barang'],
  ),
  kiriman: daftar(
    'Barang yang dikirim atau diterima toko. Satu entri per surat jalan; kalau satu laporan memuat dua nomor surat jalan, bagi barangnya sesuai foto masing-masing.',
    {
      no_sj: teks('Nomor surat jalan atau nomor nota, persis seperti tertulis.'),
      tanggal: teks(TANGGAL),
      toko: teks('Nama toko beserta cabangnya.'),
      pengirim: teks('Orang Aljabar yang mengantar. Beberapa orang dipisah koma.'),
      penerima: teks('Orang di toko yang menerima.'),
      no_po: teks('Nomor PO kalau disebut.'),
      barang: BARANG,
      total: angka('Total yang tertulis. Jangan menghitung sendiri.'),
      beda_surat_jalan: teks('Isi hanya kalau barang, ukuran, atau jumlah di foto surat jalan tidak sama dengan ISI LAPORAN, contoh "Di surat jalan 500 ml 12 botol, di laporan 250 ml 12 botol". Beda cara menulis nama atau urutannya saja berarti sama.'),
      catatan: CATATAN,
    },
    ['toko', 'barang'],
  ),
  pembayaran: daftar(
    'Satu entri per transaksi, giro, atau tagihan.',
    {
      tanggal: teks(TANGGAL),
      dari: teks('Pembayar atau pihak yang ditagih.'),
      arah: { type: 'string', enum: ['MASUK', 'KELUAR'], description: 'MASUK = dibayar ke Aljabar, termasuk giro dan tagihan ke toko. KELUAR = Aljabar yang membayar.' },
      jenis: { type: 'string', enum: JENIS_BAYAR },
      bank: teks('Bank penerimanya, contoh BCA.'),
      nominal: angka('Dalam rupiah.'),
      jatuh_tempo: teks(TANGGAL),
      untuk: teks('Nota, invoice, atau PO yang dibayar.'),
      catatan: CATATAN,
    },
    ['dari', 'arah', 'jenis'],
  ),
  produksi: daftar(
    'Satu entri per produk.',
    {
      tanggal: teks(TANGGAL),
      jenis: { type: 'string', enum: JENIS_PRODUKSI, description: 'Kebutuhan = permintaan atau rencana produksi. Bahan masuk = pembelian atau penerimaan bahan.' },
      produk: teks('Hasil perasan lemon ditulis "Sari lemon".'),
      bahan_kg: angka('Berat bahan mentah yang diolah, dalam kg.'),
      jumlah: angka('Hasilnya. Untuk sari pakai liter.'),
      satuan: teks('liter, botol, karton, kg, dst.'),
      catatan: CATATAN,
    },
    ['jenis', 'produk'],
  ),
  rusak: daftar(
    'Stok di toko yang rusak, kedaluwarsa, atau masuk masa RB. Satu entri per toko, ukuran, dan kondisi.',
    {
      toko: teks('Persis seperti tertulis di laporan. Singkatan cabang seperti HPI atau GPC jangan dipanjangkan.'),
      produk: teks('Ukurannya saja untuk RTD Lemon Madu, contoh "250 ml". Selain itu nama produknya.'),
      kondisi: teks('Pilih kalau cocok: Masa RB, Rusak (termasuk "damage"), Berjamur (termasuk "berjamur RB"), Berbuih, Bocor, Kemasan penyok, Kedaluwarsa. Selain itu tulis singkat.'),
      botol: angka('Jumlah.'),
      catatan: CATATAN,
    },
    ['toko', 'produk', 'kondisi'],
  ),
  catatan: daftar(
    'Hal penting yang tidak punya tabel sendiri.',
    {
      pihak: teks('Toko atau orang yang dibahas.'),
      isi: teks('Ringkasan 1 sampai 3 kalimat, faktanya lengkap.'),
      tindak_lanjut: teks('Yang masih harus dikerjakan, kalau disebut di laporan. Kosongkan kalau tidak ada.'),
    },
    ['isi'],
  ),
};

// Tabel yang boleh diisi tiap jenis laporan, supaya pesanan di laporan canvassing tidak dihitung sebagai PO
const TABEL_JENIS = {
  PO: ['po', 'catatan'],
  PENGIRIMAN: ['kiriman', 'rusak', 'catatan'],
  PEMBAYARAN: ['pembayaran', 'catatan'],
  PRODUKSI: ['produksi', 'rusak', 'catatan'],
  STOK: ['catatan'],
  CANVASSING: ['rusak', 'catatan'],
  GROWTH: ['catatan'],
  KENDALA: ['rusak', 'catatan'],
};

const SISTEM = `Kamu mengisi tabel pencatatan PT Aljabar Sejahtera Asia (minuman Elowrie, frozen, bahan dagangan, sayur dan bumbu) dari satu laporan tim yang sudah terkirim.

ATURAN:
- ISI LAPORAN sudah disetujui pengirimnya, jadi itu yang benar. PESAN ASLI (chat dan hasil baca foto) cuma untuk melengkapi yang tidak ada di ISI LAPORAN, misalnya harga, nomor surat jalan, atau nama penerima. Kalau bertentangan, ikuti ISI LAPORAN.
- Setiap entri harus ada di ISI LAPORAN. PESAN ASLI kadang tercampur chat soal toko atau kiriman lain, itu jangan dimasukkan.
- Cuma menyalin. Jangan menebak, menghitung, atau membulatkan. Yang tidak tertulis dikosongkan.
- Toko dan produk: kalau jelas sama dengan yang ada di daftar, pakai penulisan di daftar persis. Cabang atau ukuran yang berbeda berarti bukan yang sama. Singkatan cabang (HPI, STR) ditulis apa adanya. Kalau ukurannya tidak disebut dan di daftar cuma ada satu ukuran, pakai yang itu. Kalau tidak ada di daftar, tulis rapi dari laporannya. "Kelapa frozen" = Kelapa Muda Frozen, "lemon apkir" = Lemon Afkir.
- Kategori: Elowrie RTD (siap minum, Lemon Madu), Elowrie Pure (Pure Lemon, Jeruk Nipis), Frozen (kelapa, jeruk peras, sirsak, alpukat beku), Bahan & dagangan (bahan pokok, lemon afkir, kacang, daun pisang, minyak), Sayur & bumbu (sayur, buah segar, dan bumbu dapur), Ongkir.
- Tabel catatan untuk fakta atau tindak lanjut yang tidak punya kolom di tabel lain. Kalau semuanya sudah tertampung, tabel catatan kosong. Jangan menulis komentar soal foto, kolom yang kosong, daftar toko dan produk ini, atau riwayat perbaikan laporannya.
- Laporan PO yang memuat daftar barang lengkap selalu masuk tabel po, juga kalau judulnya "revisi". Yang cuma membatalkan pesanan, atau cuma menyebut perubahannya tanpa daftar lengkap, tulis di catatan.`;

const kunciNama = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isi = (v) => (typeof v === 'string' ? v.trim() : v) || null;
const orang = (v) => isi(v)?.replace(/\s*(?:[/&]|\bdan\b)\s*/gi, ', ') || null;
/** Penulisan toko yang sering berbeda-beda: "Welling PIK 2", "Apotik Wellings cab. PIK 2". */
const rapikanToko = (v) => isi(v)?.replace(/^(?:(?:apotek|apotik|toko)\s+)?wellings?\b/i, 'Apotek Wellings').replace(/\bcab(?:ang)?\b\.?\s*/i, '') || null;
const KATA_UMUM = ['apotek', 'wellings', 'toko'];
const kataToko = (nama) => nama.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !KATA_UMUM.includes(w));

// Produk sendiri ditulis bermacam-macam ("jeruk frozen", "Elowrie RTD 250ml") padahal dipakai untuk mencocokkan PO dan kiriman
const KATEGORI_SENDIRI = ['Elowrie RTD', 'Elowrie Pure', 'Frozen'];
const KATA_SATUAN = ['ml', 'gram', 'gr', 'g', 'kg', 'liter', 'pcs', 'pack', 'sachet', 'botol', 'per'];
function ciriProduk(nama) {
  const potongan = nama.toLowerCase().replace(/\(.*?\)/g, ' ').match(/\d+(?:[.,]\d+)?|[a-z]+/g) || [];
  return { kata: potongan.filter((x) => !/\d/.test(x) && !KATA_SATUAN.includes(x)), ukuran: potongan.filter((x) => /\d/.test(x)).join(' ') };
}
/** Produk di daftar yang pasti dimaksud: kata-katanya tercakup dan ukurannya tidak bertentangan. Lebih dari satu = null. */
function produkSerupa(nama, kategori, daftarProduk) {
  if (!KATEGORI_SENDIRI.includes(kategori)) return null;
  const a = ciriProduk(nama);
  const cocok = daftarProduk.filter((p) => {
    const b = ciriProduk(p.produk);
    const [sedikit, banyak] = a.kata.length <= b.kata.length ? [a.kata, b.kata] : [b.kata, a.kata];
    return p.kategori === kategori && sedikit.length > 1 && sedikit.every((w) => banyak.includes(w)) && (!a.ukuran || a.ukuran === b.ukuran);
  });
  return cocok.length === 1 ? cocok[0] : null;
}

// Foto rak di toko memuat harga jual toko itu dan produk merek lain, jadi tidak boleh ikut terbaca
const LAMPIRAN = /^\[Lampiran \d+: [\s\S]*?(?=^\[Lampiran \d+: |^--- Tambahan |^\[\d{2}:\d{2} |$(?![\s\S]))/gm;
const FOTO_RAK = /DESKRIPSI:.*(?:\brak\b|kulkas|lemari pendingin|label harga)/i;
const DOKUMEN = /surat jalan|no\.? ?nota|faktur|invoice|kwitansi/i;
const tanpaFotoRak = (teksAsli) => String(teksAsli || '').replace(LAMPIRAN, (b) => (FOTO_RAK.test(b) && !DOKUMEN.test(b) ? '' : b));

/** Angka yang boleh dipakai: yang tertulis, atau hasil kali dua angka yang tertulis ("10 pack isi 5"). */
function pemeriksaAngka(sumber) {
  const ada = new Set(ambilAngka(sumber, { denganKata: true }).keys());
  const semua = [...ada];
  // nominal sembilan digit ke atas dilewati ambilAngka karena mirip nomor telepon
  const digit = String(sumber).replace(/(\d)[.,](?=\d{3}\b)/g, '$1');
  return (n) => ada.has(n) || (n >= 1e8 && digit.includes(String(n))) || semua.some((a) => a > 1 && semua.includes(n / a));
}

const selisihHari = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

/** Buang yang tidak punya dasar di laporan. Yang dibuang atau janggal dikembalikan di `cek`. */
function periksa(mentah, { sumber, isiLaporan = sumber, tanggalLaporan, jenis, daftarToko = [], daftarProduk = [], pertanyaan = [] }) {
  const cek = [];
  const angkaSah = pemeriksaAngka(sumber);
  const sudahDitanya = pertanyaan.some((q) => /surat jalan|\bSJ\b/i.test(q)); // sudah masuk Perlu Dicek dari pertanyaan laporannya
  const sumberRapat = kunciNama(sumber);
  const toko = new Map(daftarToko.map((t) => [kunciNama(t), t]));
  const produk = new Map(daftarProduk.map((p) => [kunciNama(p.produk), p]));
  const boleh = TABEL_JENIS[jenis] || ['catatan'];
  const ambil = (tabel) => (boleh.includes(tabel) && Array.isArray(mentah?.[tabel]) ? mentah[tabel].filter((x) => x && typeof x === 'object') : []);

  const bilangan = (v, nama) => {
    const n = typeof v === 'string' ? Number(v.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : v;
    if (!Number.isFinite(n) || n <= 0) return null;
    if (angkaSah(n)) return n;
    cek.push({ hal: `Angka ${nama} meragukan`, temuan: `Terbaca ${rupiah(n) === String(n) ? n : rupiah(n)}, tapi angka itu tidak ada di laporannya. Kolomnya dikosongkan.`, tindakan: 'Isi angkanya di sheet sesuai laporan.' });
    return null;
  };
  const nomor = (v) => {
    const s = isi(v)?.replace(/\s+/g, '') || null;
    return s && sumberRapat.includes(kunciNama(s)) ? s : null;
  };
  const tanggal = (v, nama, { mundur = 120, maju = 120 } = {}) => {
    const iso = parseTanggalIndo(isi(v));
    if (!iso) return null;
    const beda = selisihHari(iso, tanggalLaporan);
    if (beda >= -mundur && beda <= maju) return iso;
    cek.push({ hal: `Tanggal ${nama} meragukan`, temuan: `Tertulis ${iso}, jauh dari tanggal laporannya (${tanggalLaporan}). Kolomnya dikosongkan.`, tindakan: 'Pastikan tanggal dan tahunnya, lalu isi di sheet.' });
    return null;
  };
  const namaToko = (v) => {
    const nama = toko.get(kunciNama(rapikanToko(v))) || rapikanToko(v) || TOKO_KOSONG;
    const kata = kataToko(nama);
    const hal = `Nama toko ${nama} meragukan`;
    if (nama !== TOKO_KOSONG && kata.length && !kata.some((w) => sumberRapat.includes(w)) && !cek.some((c) => c.hal === hal)) cek.push({ hal, temuan: 'Nama itu tidak tertulis di laporannya, kemungkinan hasil memanjangkan singkatan.', tindakan: 'Cocokkan dengan laporannya, lalu betulkan di sheet.' });
    return nama;
  };
  const isiRapat = kunciNama(isiLaporan);
  /** Toko yang cuma ada di chat asli berarti milik laporan lain. Laporan yang cuma satu entri tidak disaring. */
  const milikLaporan = (daftarEntri) => {
    const disebut = daftarEntri.filter((x) => kataToko(rapikanToko(x.toko) || '').some((w) => isiRapat.includes(w)));
    return disebut.length ? disebut : daftarEntri;
  };
  const barang = (list, untuk) =>
    (Array.isArray(list) ? list : []).filter((b) => isi(b?.produk)).map((b) => {
      const kenal = produk.get(kunciNama(b.produk)) || produkSerupa(b.produk, b.kategori, daftarProduk);
      const qty = bilangan(b.qty, `jumlah ${b.produk}`);
      if (b.qty == null) cek.push({ hal: `Jumlah ${b.produk} tidak disebut`, temuan: `${untuk}: ${b.produk} ditulis tanpa jumlah.`, tindakan: 'Tanya pengirim laporannya, lalu isi di sheet.' });
      return { produk: kenal?.produk || isi(b.produk), kategori: kenal?.kategori || (KATEGORI.includes(b.kategori) ? b.kategori : 'Belum jelas'), qty, satuan: isi(b.satuan)?.toLowerCase() || null, harga: bilangan(b.harga, `harga ${b.produk}`) };
    });
  const cekTotal = (x, tertulis, nama) => {
    if (!tertulis || !angkaSah(tertulis) || !x.length || x.some((b) => !b.qty || !b.harga)) return;
    const hitung = x.reduce((n, b) => n + b.qty * b.harga, 0);
    if (Math.abs(hitung - tertulis) >= 1) cek.push({ hal: `Total ${nama} tidak cocok`, temuan: `Tertulis Rp${rupiah(tertulis)}, kalau dihitung dari barangnya Rp${rupiah(hitung)}.`, tindakan: 'Cek jumlah dan harga per barang.' });
  };

  const hasil = {
    po: milikLaporan(ambil('po')).map((x) => {
      const t = namaToko(x.toko);
      const b = barang(x.barang, `PO ${t}`);
      cekTotal(b, x.total, `PO ${t}`);
      const wa = String(isi(x.no_wa) || '').replace(/\D/g, '').replace(/^62/, '0');
      return { no_po: nomor(x.no_po), tanggal_po: tanggal(x.tanggal_po, `PO ${t}`), toko: t, sales: isi(x.sales), tanggal_kirim: tanggal(x.tanggal_kirim, `kirim ${t}`), barang: b, pic: isi(x.pic), no_wa: wa.length >= 9 ? wa : null, alamat: isi(x.alamat), catatan: isi(x.catatan) };
    }),
    kiriman: milikLaporan(ambil('kiriman')).map((x) => {
      const t = namaToko(x.toko);
      const b = barang(x.barang, `Kiriman ${t}`);
      cekTotal(b, x.total, `kiriman ${t}`);
      if (isi(x.beda_surat_jalan) && !sudahDitanya) cek.push({ hal: `Kiriman ${t}: surat jalan beda dengan laporan`, temuan: isi(x.beda_surat_jalan), tindakan: 'Lihat foto surat jalannya, lalu betulkan di sheet.' });
      return { no_sj: nomor(x.no_sj), tanggal: tanggal(x.tanggal, `kirim ${t}`), toko: t, pengirim: orang(x.pengirim), penerima: orang(x.penerima), no_po: nomor(x.no_po), barang: b, catatan: isi(x.catatan) };
    }),
    pembayaran: ambil('pembayaran').map((x) => {
      const dari = toko.get(kunciNama(x.dari)) || isi(x.dari) || 'Tidak disebut';
      const nominal = bilangan(x.nominal, `nominal ${dari}`);
      if (x.nominal == null) cek.push({ hal: `Nominal ${dari} tidak disebut`, temuan: 'Laporannya tidak menyebut nominal.', tindakan: 'Cek foto buktinya, lalu isi di sheet.' });
      return { tanggal: tanggal(x.tanggal, `bayar ${dari}`, { mundur: 400 }), dari, arah: x.arah === 'KELUAR' ? 'KELUAR' : 'MASUK', jenis: JENIS_BAYAR.includes(x.jenis) ? x.jenis : 'Transfer', bank: isi(x.bank), nominal, jatuh_tempo: tanggal(x.jatuh_tempo, `jatuh tempo ${dari}`, { maju: 400 }), untuk: isi(x.untuk), catatan: isi(x.catatan) };
    }),
    produksi: ambil('produksi').filter((x) => isi(x.produk)).map((x) => ({
      tanggal: tanggal(x.tanggal, 'produksi'),
      jenis: JENIS_PRODUKSI.includes(x.jenis) ? x.jenis : 'Hasil produksi',
      produk: produk.get(kunciNama(x.produk))?.produk || isi(x.produk),
      bahan_kg: bilangan(x.bahan_kg, `bahan ${x.produk}`),
      jumlah: bilangan(x.jumlah, `jumlah ${x.produk}`),
      satuan: isi(x.satuan)?.toLowerCase() || null,
      catatan: isi(x.catatan),
    })),
    rusak: ambil('rusak').map((x) => ({ toko: namaToko(x.toko), produk: isi(x.produk), kondisi: isi(x.kondisi) || 'Rusak', botol: bilangan(x.botol, `botol rusak ${x.toko}`), catatan: isi(x.catatan) })),
    catatan: ambil('catatan').filter((x) => isi(x.isi)).map((x) => ({ pihak: isi(x.pihak), isi: isi(x.isi), tindak_lanjut: isi(x.tindak_lanjut) })),
  };
  return { ...hasil, cek };
}

/**
 * lap: baris tabel laporan. referensi: { toko: [nama], produk: [{ kategori, produk }], sales: [nama] } dari sheet.
 * Melempar error kalau modelnya gagal, supaya dicoba lagi nanti.
 */
async function uraiLaporan(lap, { tanggalLaporan, pengirim, referensi }) {
  const tabel = TABEL_JENIS[lap.jenis] || ['catatan'];
  // nama dengan keterangan, seperti "Kelapa Frozen (per pack)", cuma untuk satu kasus dan bukan nama bakunya
  const daftarProduk = referensi.produk.filter((p) => !p.produk.includes('('));
  const formulir = { type: 'function', function: { name: 'isi_tabel', description: 'Isi tabel dari laporan ini.', parameters: { type: 'object', properties: Object.fromEntries(tabel.map((t) => [t, TABEL[t]])) } } };
  const perKategori = KATEGORI.map((k) => [k, daftarProduk.filter((p) => p.kategori === k).map((p) => p.produk)]).filter(([, p]) => p.length);
  const teksAsli = lap.dok?.batch ? '' : tanpaFotoRak(lap.teks_asli); // pesan aslinya bisa memuat harga beli
  const isiLaporan = `${lap.judul}\n${lap.isi}`;
  const sumber = `${isiLaporan}\n${teksAsli}`;
  const pesan = [
    `DAFTAR TOKO: ${referensi.toko.join('; ')}`,
    `DAFTAR PRODUK:\n${perKategori.map(([k, p]) => `${k}: ${p.join('; ')}`).join('\n')}`,
    lap.jenis === 'PO' ? `NAMA SALES: ${referensi.sales.join(', ')}. Awalan nomor PO: FR Fikri, AR Arob, NH Hanafi, SH Subhan.` : null,
    `LAPORAN jenis ${lap.jenis}, dari ${pengirim}, tanggal ${tanggalLaporan}.\nJudul: ${lap.judul}\nISI LAPORAN:\n${lap.isi}`,
    `PESAN ASLI:\n${potong(teksAsli.trim() || '(tidak ada)', MAKS_SUMBER)}`,
  ].filter(Boolean).join('\n\n');
  const mentah = await isiFormulir([{ role: 'system', content: SISTEM }, { role: 'user', content: pesan }], formulir);
  return periksa(mentah, { sumber, isiLaporan, tanggalLaporan, jenis: lap.jenis, daftarToko: referensi.toko, daftarProduk, pertanyaan: lap.pertanyaan });
}

module.exports = { uraiLaporan, periksa, tanpaFotoRak, kunciNama, rapikanToko, TOKO_KOSONG };
