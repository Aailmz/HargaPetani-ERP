const { db, FIKRI, SUGENG, siapkan, bereskan } = require('./bantu-wa');
const { buatSheetTiruan } = require('./bantu-sheets');
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const lapLib = require('../komunikasi/laporan');
const T = require('../komunikasi/tugas');
const { buatPencatat } = require('../komunikasi/catat-sheets');
const { serial } = require('../komunikasi/lembar');
const { periksa, tanpaFotoRak } = require('../komunikasi/urai');

const KINI = new Date('2026-12-29T03:00:00Z');
const RTD = 'Elowrie RTD Lemon Madu 250 ml';
const kosong = { po: [], kiriman: [], pembayaran: [], produksi: [], rusak: [], catatan: [], cek: [] };
const brg = (produk, qty, harga = null, satuan = 'botol') => ({ produk, kategori: 'Elowrie RTD', qty, satuan, harga });
const po = (x) => ({ no_po: 'FR001-261228', tanggal_po: '2026-12-28', toko: 'Toko Maju', sales: 'Fikri', tanggal_kirim: '2026-12-30', barang: [brg(RTD, 12, 15000)], pic: null, no_wa: null, alamat: null, catatan: null, ...x });
const sj = (x) => ({ no_sj: '001050', tanggal: '2026-12-29', toko: 'Toko Maju', pengirim: 'Heri', penerima: 'Budi', no_po: null, barang: [brg(RTD, 12)], catatan: null, ...x });
const bayar = (x) => ({ tanggal: '2026-12-29', dari: 'Mang Kabayan', arah: 'MASUK', jenis: 'Transfer', bank: 'BCA', nominal: 5000000, jatuh_tempo: null, untuk: null, catatan: null, ...x });

let sheet;
let hasilUrai; // judul laporan -> hasil urai, fungsi, atau error
let panggilan;
let bot;
const botBaru = (api = sheet.api) => buatPencatat({
  db, api, refDate: () => KINI,
  urai: async (lap) => {
    panggilan.push(lap.judul);
    const h = hasilUrai[lap.judul];
    if (h instanceof Error) throw h;
    return { ...kosong, ...h };
  },
});
beforeEach(() => {
  siapkan();
  sheet = buatSheetTiruan();
  hasilUrai = {};
  panggilan = [];
  bot = botBaru();
});
after(bereskan);

let jam = 0;
const stempel = (id) => db.prepare("UPDATE laporan SET updated_at = datetime('2026-12-29 01:00:00', ?) WHERE id = ?").run(`+${++jam} seconds`, id);
function kirim(judul, hasil, { jenis = 'PO', isi = 'isi', pertanyaan = [], nomor = FIKRI } = {}) {
  hasilUrai[judul] = hasil;
  const { id } = lapLib.buatLaporan(db, { jenis, judul, isi, teksAsli: '', pertanyaan, pengirim: { nomor, nama: 'x' } });
  lapLib.tandaiTerkirim(db, id, 'g');
  db.prepare("UPDATE laporan SET dikirim_at = '2026-12-29 01:00:00' WHERE id = ?").run(id);
  stempel(id);
  return id;
}
const LAP = (id) => lapLib.formatId(id);
function status(id, s) {
  db.prepare('UPDATE laporan SET status = ? WHERE id = ?').run(s, id);
  stempel(id);
}
function koreksi(id, hasil) {
  const lap = lapLib.ubahLaporan(db, id, { isi: 'isi baru' });
  hasilUrai[lap.judul] = hasil;
  lapLib.tandaiTerkirim(db, id, 'g');
  stempel(id);
}
const terbuka = () => sheet.lihat('Perlu Dicek').filter((x) => x.Status === 'Belum').map((x) => x.Hal);

test('PO terkirim masuk ke tab PO, Toko, dan Log Sumber sekali saja', async () => {
  const id = kirim('PO Maju', { po: [po({ pic: 'Bu Ani', barang: [brg(RTD, 12, 15000), brg('Elowrie Jeruk Nipis 500 ml', 6)] })] });
  await bot.cek();
  await bot.cek();
  const baris = sheet.lihat('PO');
  assert.equal(baris.length, 2);
  assert.deepEqual([baris[0].Sumber, baris[0]['No. PO'], baris[0].Toko, baris[0].Qty, baris[0]['Status kirim']], [LAP(id), 'FR001-261228', 'Toko Maju', 12, 'Menunggu kirim']);
  assert.equal(baris[0]['Tgl PO'], serial('2026-12-28'));
  assert.match(sheet.tab.get('PO')[2][11], /^=IF\(OR\(I3="";K3=""\);"";I3\*K3\)$/);
  assert.deepEqual(sheet.lihat('Toko').map((t) => [t.Toko, t.PIC]), [['Toko Maju', 'Bu Ani']]);
  assert.deepEqual(sheet.lihat('Log Sumber').map((l) => [l.Sumber, l.Pengirim, l['Masuk ke tab']]), [[LAP(id), 'Fikri', 'PO']]);
  assert.equal(panggilan.length, 1);
  assert.equal(sheet.tab.get('Ringkasan')[2][1], serial('2026-12-29'));
});

test('teks dari chat tidak pernah jadi rumus', async () => {
  kirim('=HYPERLINK("x")', { catatan: [{ pihak: '+62812', isi: '=IMPORTXML("http://x")', tindak_lanjut: null }] }, { jenis: 'GROWTH' });
  await bot.cek();
  const sel = sheet.S.permintaan.flat().filter((q) => q.updateCells).flatMap((q) => q.updateCells.rows[0].values.map((v) => v.userEnteredValue || {}));
  assert.ok(sel.some((v) => v.stringValue === '=IMPORTXML("http://x")'));
  assert.ok(!sel.some((v) => /HYPERLINK|IMPORTXML/.test(v.formulaValue || '')));
});

test('kiriman menandai PO-nya terkirim, dan jumlah yang beda masuk Perlu Dicek', async () => {
  kirim('PO Maju', { po: [po()] });
  kirim('PO Jaya', { po: [po({ no_po: 'FR002-261228', toko: 'Toko Jaya' })] });
  await bot.cek();
  const s1 = kirim('SJ Maju', { kiriman: [sj()] }, { jenis: 'PENGIRIMAN', nomor: SUGENG });
  kirim('SJ Jaya', { kiriman: [sj({ no_sj: null, toko: 'Toko Jaya', barang: [brg(RTD, 10)] })] }, { jenis: 'PENGIRIMAN', nomor: SUGENG });
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => [p['Status kirim'], p['Bukti kirim']]), [['Terkirim', 'SJ 001050'], ['Terkirim, jumlah beda', LAP(s1 + 1)]]);
  assert.deepEqual(sheet.lihat('Pengiriman').map((k) => [k['PO terkait'], k['Qty di PO']]), [['FR001-261228', 12], ['FR002-261228', 12]]);
  assert.deepEqual(terbuka(), ['Kiriman Toko Jaya beda dengan PO']);
  assert.match(sheet.lihat('Perlu Dicek')[0]['Yang ditemukan'], /^PO FR002-261228\. .*PO 12 botol, dikirim 10 botol/);
});

test('PO yang baru masuk setelah kirimannya tetap tertaut, tanpa menimpa isian orang di sheet', async () => {
  kirim('SJ Maju', { kiriman: [sj({ barang: [brg(RTD, null)] })] }, { jenis: 'PENGIRIMAN' });
  await bot.cek();
  assert.equal(sheet.lihat('Pengiriman')[0]['PO terkait'], 'Tidak ada PO');
  sheet.tab.get('Pengiriman')[1][8] = 12; // orang mengisi jumlahnya di sheet
  kirim('PO Maju', { po: [po()] });
  await bot.cek();
  await bot.cek();
  const [k] = sheet.lihat('Pengiriman');
  assert.deepEqual([k.Qty, k['PO terkait'], k['Qty di PO']], [12, 'FR001-261228', 12]);
  assert.equal(sheet.lihat('PO')[0]['Status kirim'], 'Terkirim');
  assert.equal(panggilan.length, 2);
});

test('dua PO yang sama-sama cocok tidak ditebak; tautan yang sudah ada tidak lepas karena PO baru', async () => {
  kirim('PO A', { po: [po()] });
  await bot.cek();
  kirim('SJ 1', { kiriman: [sj()] }, { jenis: 'PENGIRIMAN' });
  await bot.cek();
  kirim('PO B', { po: [po({ no_po: 'FR003-261229', tanggal_po: '2026-12-29' })] });
  kirim('PO C', { po: [po({ no_po: 'FR004-261229', tanggal_po: '2026-12-29' })] });
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => p['Status kirim']), ['Terkirim', 'Menunggu kirim', 'Menunggu kirim']);
  kirim('SJ 2', { kiriman: [sj({ no_sj: '001051' })] }, { jenis: 'PENGIRIMAN' });
  await bot.cek();
  assert.equal(sheet.lihat('Pengiriman')[1]['PO terkait'], 'Tidak ada PO');
  assert.deepEqual(terbuka(), ['Kiriman Toko Maju untuk PO yang mana?']);
});

test('koreksi mengubah barisnya sendiri, membuang sisanya, dan menutup hal yang sudah beres', async () => {
  kirim('PO Lain', { po: [po({ no_po: 'FR009-261228', toko: 'Toko Lain' })] });
  const id = kirim('PO Maju', { po: [po({ barang: [brg(RTD, 12), brg('Lemon', 1), brg('Kacang', 2)] })], cek: [{ hal: 'Angka meragukan', temuan: 'x', tindakan: 'y' }] });
  kirim('PO Akhir', { po: [po({ no_po: 'FR010-261228', toko: 'Toko Akhir' })] });
  kirim('SJ Maju', { kiriman: [sj({ barang: [brg(RTD, 12), brg('Lemon', 1), brg('Kacang', 2)] })] }, { jenis: 'PENGIRIMAN' });
  await bot.cek();
  assert.deepEqual(terbuka(), ['Angka meragukan']);
  koreksi(id, { po: [po({ barang: [brg(RTD, 24)] })] });
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => [p.Toko, p.Produk, p.Qty]), [['Toko Lain', RTD, 12], ['Toko Maju', RTD, 24], ['Toko Akhir', RTD, 12]]);
  assert.equal(sheet.lihat('PO')[1]['Status kirim'], 'Terkirim, jumlah beda');
  assert.deepEqual(terbuka(), ['Kiriman Toko Maju beda dengan PO']);
  assert.match(sheet.lihat('Log Sumber')[1].Keterangan, /versi 2/);
});

test('laporan ditarik: barisnya hilang, PO kembali menunggu, jejaknya tetap di Log Sumber', async () => {
  const p = kirim('PO Maju', { po: [po()] });
  const k = kirim('SJ Maju', { kiriman: [sj()] }, { jenis: 'PENGIRIMAN' });
  await bot.cek();
  status(k, 'DITARIK');
  await bot.cek();
  assert.equal(sheet.lihat('Pengiriman').length, 0);
  assert.deepEqual([sheet.lihat('PO')[0]['Status kirim'], sheet.lihat('PO')[0]['Bukti kirim']], ['Menunggu kirim', '']);
  status(p, 'DITARIK');
  await bot.cek();
  assert.equal(sheet.lihat('PO').length, 0);
  assert.deepEqual(sheet.lihat('Log Sumber').map((l) => l['Masuk ke tab']), ['Tidak dihitung', 'Tidak dihitung']);
});

test('laporan kembar tidak dihitung dua kali, dan menggantikan kalau yang pertama ditarik', async () => {
  const a = kirim('PO A', { po: [po()] });
  const b = kirim('PO B', { po: [po()] });
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => p.Sumber), [LAP(a)]);
  assert.match(sheet.lihat('Log Sumber')[1].Keterangan, new RegExp(`sudah tercatat di ${LAP(a)}`));
  assert.deepEqual(terbuka(), []);
  status(a, 'DITARIK');
  await bot.cek();
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => p.Sumber), [LAP(b)]);
  assert.equal(panggilan.length, 2);
});

test('PO bernomor sama dengan isi berbeda ditanyakan, bukan ditimpa', async () => {
  kirim('PO A', { po: [po()] });
  kirim('PO B', { po: [po({ barang: [brg(RTD, 99)] })] });
  await bot.cek();
  assert.deepEqual(sheet.lihat('PO').map((p) => p.Qty), [12]);
  assert.deepEqual(terbuka(), ['PO FR001-261228 dikirim ulang dengan isi berbeda']);
});

test('transfer melunasi giro yang nominalnya sama; uang keluar tidak dihitung sebagai uang masuk', async () => {
  kirim('Giro', { pembayaran: [bayar({ dari: 'Mang Kabayan Pusat', jenis: 'Cek giro', jatuh_tempo: '2026-12-20' })] }, { jenis: 'PEMBAYARAN' });
  await bot.cek();
  assert.equal(sheet.lihat('Pembayaran')[0].Status, 'Belum ada bukti masuk');
  const id = kirim('Transfer', { pembayaran: [bayar(), bayar({ dari: 'Pasar Induk', arah: 'KELUAR', nominal: 750000 })] }, { jenis: 'PEMBAYARAN' });
  await bot.cek();
  assert.deepEqual(sheet.lihat('Pembayaran').map((b) => b.Status), [`Lunas lewat ${LAP(id)}`, 'Masuk']);
  assert.match(sheet.lihat('Catatan Lain')[0].Isi, /keluar Rp750\.000/);
  status(id, 'DITARIK');
  await bot.cek();
  assert.deepEqual(sheet.lihat('Pembayaran').map((b) => b.Status), ['Belum ada bukti masuk']);
});

test('AI mati: tidak ada yang ditulis setengah, tidak dihitung gagal, tugas tetap tercatat', async () => {
  T.buatTugas(db, { isi: 'Kunjungi toko', untuk: { nomor: FIKRI, nama: 'Fikri' }, dari: { nomor: SUGENG, nama: 'Sugeng' }, tim: 'CANVASSING', tenggat: '2026-12-30 10:00' }, KINI);
  kirim('PO A', Object.assign(new Error('ExceededBudget'), { status: 422 }));
  await bot.cek();
  assert.equal(sheet.lihat('Log Sumber').length, 0);
  assert.equal(sheet.lihat('Tugas').length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM catat_sheets WHERE gagal > 0").get().n, 0);
  hasilUrai['PO A'] = { po: [po()] };
  await bot.cek(); // masih jeda
  assert.equal(sheet.lihat('PO').length, 0);
  await botBaru().cek();
  assert.equal(sheet.lihat('PO').length, 1);
});

test('satu laporan yang gagal terus tidak menahan yang lain, lalu masuk Catatan Lain', async () => {
  const id = kirim('Aneh', new Error('bukan JSON'), { isi: 'isi *aneh*' });
  kirim('PO A', { po: [po()] });
  for (let i = 0; i < 6; i++) {
    await bot.cek();
    db.prepare('UPDATE catat_sheets SET coba_lagi_at = NULL').run();
  }
  assert.equal(sheet.lihat('PO').length, 1);
  assert.equal(panggilan.filter((j) => j === 'Aneh').length, 5);
  assert.deepEqual(sheet.lihat('Catatan Lain').map((c) => [c.Sumber, c.Isi]), [[LAP(id), 'Aneh. isi aneh']]);
  assert.deepEqual(terbuka(), ['Belum terurai: Aneh']);
});

test('sheet gagal ditulis: dicoba lagi tanpa memanggil AI ulang', async () => {
  kirim('PO A', { po: [po()] });
  sheet.S.gagalTulis = Object.assign(new Error('The caller does not have permission'), { status: 403 });
  await bot.cek();
  sheet.S.gagalTulis = null;
  await botBaru().cek();
  assert.equal(sheet.lihat('PO').length, 1);
  assert.equal(panggilan.length, 1);
});

test('nyala pertama: laporan yang sudah ada di sheet tidak ditulis ulang, yang berubah sesudah ekspor diperbarui', async () => {
  const lama = kirim('Lama', { po: [po()] });
  const berubah = kirim('Berubah', { po: [po({ no_po: 'FR002-261228' })] });
  const batal = kirim('Batal', {});
  db.prepare("UPDATE laporan SET updated_at = '2026-12-28 03:03:30' WHERE id = ?").run(lama);
  db.prepare("UPDATE laporan SET status = 'BATAL' WHERE id = ?").run(batal);
  const log = (id, judul) => [LAP(id), 1, 'Lewat bot', 'Fikri', 'po', judul, 'PO', ''];
  const baris = (id, no) => [LAP(id), no, 46384, '', 'Toko Maju', 'Fikri', 'Elowrie RTD', RTD, 1, 'botol', '', '', '', 'Draf', '', '', ''];
  sheet = buatSheetTiruan({ PO: [baris(lama, 'X1'), baris(berubah, 'X2'), baris(batal, 'X3')], 'Log Sumber': [log(lama, 'Lama'), log(berubah, 'Berubah'), log(batal, 'Batal')] });
  await botBaru().cek();
  assert.deepEqual(panggilan, ['Berubah']);
  assert.deepEqual(sheet.lihat('PO').map((p) => [p['No. PO'], p.Qty, p['Status kirim']]), [['X1', 1, 'Draf'], ['FR002-261228', 12, 'Menunggu kirim']]);
});

test('sheet yang berisi data database lain tidak disentuh', async () => {
  kirim('PO A', { po: [po()] });
  sheet = buatSheetTiruan({ 'Log Sumber': [['LAP-0001', 1, '', '', '', 'Judul dari bot lain', '', '']] });
  bot = botBaru();
  await bot.cek();
  await bot.cek();
  assert.match(bot.alasanMati(), /database/);
  assert.equal(sheet.S.tulis, 0);
});

test('judul kolom yang diubah menghentikan pencatatan', async () => {
  kirim('PO A', { po: [po()] });
  sheet.tab.get('PO')[0][8] = 'Jumlah';
  await bot.cek();
  assert.equal(sheet.S.tulis, 0);
});

test('tab yang penuh ditambah barisnya', async () => {
  sheet = buatSheetTiruan({}, { jumlahBaris: 3 });
  for (const n of [1, 2, 3, 4]) kirim(`PO ${n}`, { po: [po({ no_po: `FR00${n}-261228` })] });
  await botBaru().cek();
  assert.equal(sheet.lihat('PO').length, 4);
  assert.equal(sheet.grid.PO, 203);
});

test('tugas: yang baru ditambah, yang berubah diperbarui, kolom Jenis dari orang tetap, urusan pribadi tidak ditulis', async () => {
  const f = { nomor: FIKRI, nama: 'Fikri' };
  const t = T.buatTugas(db, { isi: 'Kunjungi toko', untuk: f, dari: { nomor: SUGENG, nama: 'Sugeng' }, tim: 'CANVASSING', tenggat: '2026-12-30 10:00' }, KINI);
  T.buatTugas(db, { isi: 'Beli susu anak', untuk: f, dari: f }, KINI);
  await bot.cek();
  assert.deepEqual(sheet.lihat('Tugas').map((x) => [x['No.'], x.Tugas, x.Status, x.Jenis, x.Catatan]), [['des-01', 'Kunjungi toko', 'Belum', 'Kerja', 'Tenggat jam 10.00']]);
  const tulis = sheet.S.tulis;
  await bot.cek();
  assert.equal(sheet.S.tulis, tulis);
  sheet.tab.get('Tugas')[1][9] = 'Tes / pribadi';
  T.perbarui(db, t.id, { status: 'SELESAI', selesai_at: '2026-12-29 11:00' });
  await bot.cek();
  assert.deepEqual(sheet.lihat('Tugas').map((x) => [x.Status, x.Selesai, x.Jenis]), [['Selesai', serial('2026-12-29'), 'Tes / pribadi']]);
});

test('pertanyaan yang belum terjawab masuk Perlu Dicek, dan status dari orang tidak diubah', async () => {
  const id = kirim('PO A', { po: [po()] }, { pertanyaan: ['Kirim ke cabang mana?'] });
  await bot.cek();
  assert.deepEqual(sheet.lihat('Perlu Dicek').map((x) => [x['No.'], x['Yang ditemukan'], x.Sumber, x.Status]), [[1, 'Kirim ke cabang mana?', LAP(id), 'Belum']]);
  sheet.tab.get('Perlu Dicek')[1][6] = 'Selesai';
  db.prepare('UPDATE laporan SET versi = 2 WHERE id = ?').run(id);
  await bot.cek();
  assert.deepEqual(sheet.lihat('Perlu Dicek').map((x) => x.Status), ['Selesai']);
});

// ========== PEMERIKSAAN HASIL MODEL ==========

const opsi = { sumber: 'PO FR 001-261228 Toko Maju\nLemon Madu 250 ml 10 pack isi 5 @8.000\nTotal 500.000', tanggalLaporan: '2026-12-28', jenis: 'PO', daftarToko: ['Toko Maju'], daftarProduk: [{ kategori: 'Elowrie RTD', produk: RTD }] };

test('angka, nomor, dan tanggal yang tidak ada dasarnya dikosongkan dan ditandai', () => {
  const h = periksa({ po: [{ toko: 'toko maju', no_po: 'FR001-261228', tanggal_kirim: '2028-01-02', total: 500000, barang: [{ produk: RTD.toLowerCase(), kategori: 'Frozen', qty: 50, harga: 8000 }, { produk: 'Kacang', kategori: 'Ngawur', qty: 777 }] }] }, opsi);
  const [p] = h.po;
  assert.deepEqual([p.toko, p.no_po, p.tanggal_kirim], ['Toko Maju', 'FR001-261228', null]);
  assert.deepEqual(p.barang.map((b) => [b.produk, b.kategori, b.qty, b.harga]), [[RTD, 'Elowrie RTD', 50, 8000], ['Kacang', 'Belum jelas', null, null]]);
  assert.deepEqual(h.cek.map((c) => c.hal).sort(), ['Angka jumlah Kacang meragukan', 'Tanggal kirim Toko Maju meragukan']);
});

test('total yang tidak cocok ditandai, harga yang kosong tidak dipertanyakan', () => {
  const isi = (barang) => periksa({ po: [{ toko: 'Toko Maju', total: 500000, barang }] }, opsi).cek.map((c) => c.hal);
  assert.deepEqual(isi([{ produk: RTD, kategori: 'Elowrie RTD', qty: 10, harga: 8000 }]), ['Total PO Toko Maju tidak cocok']);
  assert.deepEqual(isi([{ produk: RTD, kategori: 'Elowrie RTD', qty: 10 }]), []);
});

test('tabel di luar jenis laporannya diabaikan, isian rusak tidak membuat error', () => {
  assert.equal(periksa({ po: [{ toko: 'X', barang: [] }] }, { ...opsi, jenis: 'CANVASSING' }).po.length, 0);
  assert.deepEqual(periksa(null, opsi).po, []);
  assert.deepEqual(periksa({ po: 'x', catatan: [null, {}] }, opsi).catatan, []);
});

test('foto rak toko dibuang, surat jalan dan chat di sekitarnya tetap', () => {
  const asli = [
    '[12:11 Fikri]: RTD 250ml : 38 botol [lampiran 2: gambar]', '',
    '[Lampiran 1: gambar]', 'DESKRIPSI: Dokumen surat jalan untuk Wellings.', 'TEKS:', 'NO NOTA 001042', '',
    '[Lampiran 2: gambar]', 'DESKRIPSI: Foto rak kulkas dengan label harga.', 'TEKS:', 'ELOWRIE 250 ML / Rp. 25.000 / BTL',
    '--- Tambahan 24 Des 2026, 13:00 ---', 'Tambahin harganya 15.000',
  ].join('\n');
  const h = tanpaFotoRak(asli);
  assert.doesNotMatch(h, /25\.000/);
  assert.match(h, /38 botol[\s\S]*001042[\s\S]*Tambahan[\s\S]*15\.000/);
  assert.match(tanpaFotoRak('[Lampiran 1: gambar]\nDESKRIPSI: Surat jalan ditempel di kulkas.\nTEKS:\nSURAT JALAN 001'), /001/);
});

test('nama produk sendiri disamakan ke daftar kalau pasti satu', () => {
  const daftarProduk = [['Frozen', 'Jeruk Peras Frozen 500 ml'], ['Frozen', 'Kelapa Muda Frozen'], ['Elowrie RTD', RTD], ['Elowrie RTD', 'Elowrie RTD Lemon Madu 500 ml'], ['Elowrie RTD', 'Elowrie RTD (ukuran tidak disebut)'], ['Elowrie Pure', 'Elowrie Pure Lemon 250 ml']].map(([kategori, produk]) => ({ kategori, produk }));
  const nama = (produk, kategori) => periksa({ po: [{ toko: 'Toko Maju', barang: [{ produk, kategori, qty: 10 }] }] }, { ...opsi, daftarProduk }).po[0].barang[0].produk;
  assert.equal(nama('Jeruk Peras Frozen 500 gram', 'Frozen'), 'Jeruk Peras Frozen 500 ml');
  assert.equal(nama('Jeruk frozen', 'Frozen'), 'Jeruk Peras Frozen 500 ml');
  assert.equal(nama('Kelapa Frozen (per pack)', 'Frozen'), 'Kelapa Muda Frozen');
  assert.equal(nama('Elowrie RTD 250ml', 'Elowrie RTD'), RTD);
  assert.equal(nama('Elowrie RTD 330 ml', 'Elowrie RTD'), 'Elowrie RTD 330 ml');
  assert.equal(nama('Elowrie RTD Lemon Madu', 'Elowrie RTD'), 'Elowrie RTD Lemon Madu');
  assert.equal(nama('Jeruk peras', 'Sayur & bumbu'), 'Jeruk peras');
});

test('nama toko yang tidak tertulis di laporan ditandai', () => {
  const h = periksa({ rusak: [{ toko: 'Wellings Harapan Indah', produk: '250 ml', kondisi: 'Masa RB', botol: 5 }, { toko: 'Wellings STR', produk: '250 ml', kondisi: 'Masa RB', botol: 5 }] }, { ...opsi, jenis: 'PENGIRIMAN', sumber: 'Wellings HPI 250 ml 5 botol. Wellings STR 250 ml 5 botol' });
  assert.deepEqual(h.rusak.map((x) => x.toko), ['Apotek Wellings Harapan Indah', 'Apotek Wellings STR']);
  assert.deepEqual(h.cek.map((c) => c.hal), ['Nama toko Apotek Wellings Harapan Indah meragukan']);
});

test('kiriman toko lain yang cuma ada di chat asli tidak ikut, beda dengan surat jalan ditandai', () => {
  const kiriman = [
    { toko: 'Bing Kambing JGC', pengirim: 'Fikri & Arob', beda_surat_jalan: 'Di surat jalan 3 kg, di laporan 2 kg', barang: [{ produk: 'Kol', qty: 10 }] },
    { toko: 'Welling cab. Meruya Utara', barang: [{ produk: RTD, qty: 10 }] },
  ];
  const o = { ...opsi, jenis: 'PENGIRIMAN', daftarToko: ['Apotek Wellings Meruya Utara'], sumber: 'Bing Kambing JGC kol 10 kg. Chat: Wellings Meruya Utara 10 botol', isiLaporan: 'Bing Kambing JGC kol 10 kg' };
  const h = periksa({ kiriman }, o);
  assert.deepEqual(h.kiriman.map((k) => [k.toko, k.pengirim]), [['Bing Kambing JGC', 'Fikri, Arob']]);
  assert.deepEqual(h.cek.map((c) => c.hal), ['Kiriman Bing Kambing JGC: surat jalan beda dengan laporan']);
  assert.deepEqual(periksa({ kiriman }, { ...o, pertanyaan: ['Di surat jalan 3 kg, yang benar mana?'] }).cek, []);
  assert.deepEqual(periksa({ kiriman: [kiriman[1]] }, o).kiriman.map((k) => k.toko), ['Apotek Wellings Meruya Utara']);
});

test('sheet diganti: yang belum ada di sheet baru disusulkan tanpa memanggil AI lagi', async () => {
  const a = kirim('PO Maju', { po: [po()] });
  await bot.cek();
  const lama = Object.fromEntries(['PO', 'Toko', 'Log Sumber'].map((t) => [t, sheet.tab.get(t).slice(1).map((b) => [...b])]));
  const b = kirim('SJ Maju', { kiriman: [sj()] }, { jenis: 'PENGIRIMAN', pertanyaan: ['Yang terima siapa?'] });
  T.buatTugas(db, { isi: 'Cek stok', untuk: { nomor: SUGENG, nama: 'Sugeng' }, dari: { nomor: FIKRI, nama: 'Fikri' } }, KINI);
  await bot.cek();
  assert.equal(panggilan.length, 2);
  const isiTugas = sheet.lihat('Tugas').length;

  const baru = buatSheetTiruan(lama); // disalin sebelum SJ dan tugasnya masuk
  process.env.SHEET_DATA_ID = 'sheet-baru';
  try {
    const botPindah = botBaru(baru.api);
    await botPindah.cek();
    await botPindah.cek();
    assert.equal(panggilan.length, 2);
    assert.deepEqual(baru.lihat('Log Sumber').map((x) => x.Sumber), [LAP(a), LAP(b)]);
    assert.deepEqual(baru.lihat('PO').map((x) => x['Status kirim']), ['Terkirim']);
    assert.equal(baru.lihat('Pengiriman').length, 1);
    assert.deepEqual(baru.lihat('Perlu Dicek').map((x) => x['Yang ditemukan']), ['Yang terima siapa?']);
    assert.equal(baru.lihat('Tugas').length, isiTugas);
    const tulis = baru.S.tulis;
    await botBaru(baru.api).cek();
    assert.equal(baru.S.tulis, tulis);
  } finally {
    process.env.SHEET_DATA_ID = '';
  }
});

test('baris baru meniru format baris pertama tanpa copyPaste, yang ditolak Google di tab berfilter', async () => {
  kirim('PO Maju', { po: [po({ barang: [brg(RTD, 12), brg('Jeruk', 6)] })] });
  await bot.cek();
  const sel = sheet.S.permintaan.flat().filter((q) => q.updateCells?.start.columnIndex === 0 && q.updateCells.fields.includes('userEnteredFormat')).map((q) => q.updateCells.rows[0].values);
  assert.ok(sel.some((v) => v[7].userEnteredFormat.contoh === 'PO/Produk' && v[7].userEnteredValue.stringValue === 'Jeruk'));
  assert.ok(!sheet.S.permintaan.flat().some((q) => q.copyPaste));
});
