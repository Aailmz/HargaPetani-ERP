// Pembayaran dan kwitansi di mode komunikasi (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, db, aturPengguna, kutip, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const kirimLib = require('../erp/pengiriman');
const { infoBayar } = require('../erp/pembayaran');
const { KWITANSI, uraiBayar } = require('../komunikasi/bayar');
const { DITERIMA } = require('../erp/pembayaran').STATUS_BAYAR;
const lapLib = require('../komunikasi/laporan');
const { tutupBrowser } = require('../erp/dokumen');
const { hariIniWIB, geserHari } = require('../utils');

const DRIVER = '6284444444444';
const UANG = '6287777777777';
const LEMON = { produk: 'Lemon Madu 250 ml', qty: 24, satuan: 'botol', harga: 12500 }; // Rp300.000
const TOKO = 'Toko Maju Bekasi';

const ok = (dari, teks = 'ok', lain = {}) => chat({ dari, teks, ...lain });
const lap = () => db.prepare('SELECT * FROM laporan ORDER BY id DESC LIMIT 1').get();
const idLap = () => lapLib.formatId(lap().id);
const hasilTool = (n = -1) => S.permintaan.at(n).messages.at(-1).content;
const bayarRows = () => db.prepare('SELECT * FROM pembayaran ORDER BY id').all();
const inv = () => db.prepare('SELECT * FROM invoice ORDER BY id').all();
const sisa = (iv = inv()[0]) => infoBayar(db, iv.id).sisa_tagih;
const pdfKe = (n) => ke(n).filter((k) => k.isi.document).map((k) => k.isi.fileName);

/** PO dari sales sampai invoicenya terbit, tanpa PDF. */
async function invoice({ toko = TOKO, item = [LEMON] } = {}) {
  await chat({ dari: FIKRI, teks: `PO ${toko} 24 lemon madu 250 @12500` }, [['siapkan_laporan', { jenis: 'PO', judul: `PO ${toko}`, isi: `PO ${toko}`, po: { toko, item } }]], '[SELESAI]');
  await ok(FIKRI);
  await ok(ADMIN, 'surat jalan');
  const { no_sj } = db.prepare("SELECT no_sj FROM pengiriman WHERE status_kirim = 'DIKIRIM' ORDER BY id DESC").get();
  const r = await kirimLib.laporTerima(db, no_sj, {}, { nomor: DRIVER, nama: 'Danu', peran: ['OPERATOR'], dirDokumen: process.env.DIR_DOKUMEN }, { skipPdf: true, foto: [__filename] });
  assert.equal(r.ok, true, r.pesan);
  S.kiriman = [];
  return { iv: inv().at(-1) };
}
const lapor = (dari, bayar, teks = 'toko maju udah transfer 300rb, 300000') => chat({ dari, teks }, [['siapkan_laporan', { jenis: 'PEMBAYARAN', judul: `Bayar ${bayar.toko}`, isi: `${bayar.toko} bayar.`, bayar }]], '[SELESAI]');
const TF = { toko: TOKO, jumlah: 300000, metode: 'TRANSFER' };

beforeEach(() => {
  siapkan();
  process.env.DOKUMEN_ERP = 'on';
  aturPengguna(db, { nomor: DRIVER, nama: 'Danu', tambah_peran: ['DRIVER'] });
  aturPengguna(db, { nomor: UANG, nama: 'Uli', tambah_peran: ['KEUANGAN'] });
});
after(async () => { await tutupBrowser(); bereskan(); });

describe('Laporan pembayaran', () => {
  it('keuangan: satu ok, invoice lunas, sales pemiliknya dikabari, "kwitansi" langsung jadi', async () => {
    const { iv } = await invoice();
    await lapor(UANG, TF);
    assert.match(teksKe(UANG), new RegExp(`Untuk catatan pembayaran\\*\\n${TOKO} · Transfer · \\*Rp300\\.000\\*[\\s\\S]*• ${iv.no_inv}: Rp300\\.000, lunas`));
    assert.equal(bayarRows().length, 0, 'pratinjau tidak mencatat apa pun');
    assert.equal(sisa(), 300000);
    S.kiriman = [];
    await ok(UANG);
    const [b, lain] = bayarRows();
    assert.deepEqual([b.status, b.jumlah, b.laporan_id, lain, sisa()], [DITERIMA, 300000, lap().id, undefined, 0]);
    assert.equal(ke(G.KEUANGAN).length, 1);
    assert.doesNotMatch(teksKe(G.KEUANGAN), /catatan pembayaran/);
    assert.match(teksKe(UANG), /tercatat\. .* lunas\.\nBalas \*kwitansi\*/);
    assert.match(teksKe(FIKRI), /Rp300\.000 sudah masuk \(dicatat Uli\)\. .* lunas/);
    assert.equal(ke(ADMIN).length, 0, 'operator tidak perlu dikabari');

    const panggilan = S.permintaan.length;
    await ok(UANG, 'kwitansi');
    assert.equal(S.permintaan.length, panggilan, 'tanpa model');
    assert.equal(pdfKe(UANG).length, 1);
    await ok(FIKRI, 'bikinin kwitansinya dong', { balas: kutip(ke(FIKRI)[0]) });
    assert.equal(pdfKe(FIKRI).length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM kwitansi').get().n, 1, 'kwitansi yang sama dikirim ulang');
  });

  it('sales: menunggu keuangan; ok keuangan mengesahkan dan sales dikabari', async () => {
    await invoice();
    await lapor(FIKRI, TF);
    assert.match(teksKe(FIKRI), /Dihitung setelah keuangan memastikan uangnya masuk/);
    await ok(FIKRI);
    assert.equal(bayarRows()[0].status, 'MENUNGGU_KONFIRMASI');
    assert.equal(sisa(), 0, 'sudah dipesan pembayaran ini, supaya tidak tercatat dua kali');
    assert.match(teksKe(UANG), /PEMBAYARAN dari Fikri/);
    assert.match(teksKe(FIKRI), /keuangan sudah kukabari/);
    await ok(UANG);
    assert.equal(bayarRows()[0].status, DITERIMA);
    assert.match(teksKe(UANG), /dikonfirmasi\. .* lunas/);
    assert.match(teksKe(FIKRI), /sudah dikonfirmasi Uli/);
  });

  it('keuangan cukup balas ok di grup; ditolak harus ada alasannya, dan tagihannya terbuka lagi', async () => {
    await invoice();
    await lapor(FIKRI, TF);
    await ok(FIKRI);
    const no = bayarRows()[0].no_bayar;
    await chat({ dari: UANG, teks: 'belum masuk' }, [['konfirmasi_pembayaran', { no_bayar: no, aksi: 'TOLAK' }]], [['konfirmasi_pembayaran', { no_bayar: no, aksi: 'TOLAK', alasan: 'uangnya belum masuk' }]], '[SELESAI]');
    assert.match(hasilTool(-2), /Tanya alasannya/);
    assert.equal(bayarRows()[0].status, 'DIBATALKAN');
    assert.equal(sisa(), 300000);
    assert.match(teksKe(FIKRI), /dibatalkan Uli: uangnya belum masuk/);

    await lapor(FIKRI, TF);
    await ok(FIKRI);
    await ok(UANG, 'ok', { grup: G.KEUANGAN, balas: kutip(ke(G.KEUANGAN).at(-1)) });
    assert.equal(bayarRows()[1].status, DITERIMA);
  });

  it('keuangan melaporkan transfer yang sudah dilaporkan sales: disahkan, tidak dobel', async () => {
    await invoice();
    await lapor(FIKRI, TF);
    await ok(FIKRI);
    S.kiriman = [];
    await lapor(UANG, TF);
    assert.match(teksKe(UANG), /Sama dengan .*dicatat Fikri\. Kalau ini dikirim, pembayaran itu sekaligus dikonfirmasi/);
    await ok(UANG);
    assert.deepEqual(bayarRows().map((b) => b.status), [DITERIMA]);
  });

  it('beberapa invoice: yang jumlahnya pas dipilih; kalau tidak ada, dari yang paling lama dan dibilang', async () => {
    const { iv: a } = await invoice();
    const { iv: b } = await invoice({ item: [{ ...LEMON, qty: 12 }] });
    await lapor(UANG, { ...TF, jumlah: 150000 }, 'masuk 150000 dari toko maju');
    assert.match(teksKe(UANG), new RegExp(`• ${b.no_inv}: Rp150\\.000, lunas`));
    assert.doesNotMatch(teksKe(UANG), /paling lama/);
    await ok(UANG, 'batal');
    S.kiriman = [];
    await lapor(UANG, { ...TF, jumlah: 350000 }, 'masuk 350000 dari toko maju');
    assert.match(teksKe(UANG), new RegExp(`• ${a.no_inv}: Rp300\\.000, lunas\\n• ${b.no_inv}: Rp50\\.000, masih sisa Rp100\\.000[\\s\\S]*mulai dari yang paling lama`));
    await ok(UANG);
    assert.deepEqual([sisa(a), sisa(b)], [0, 100000]);
  });

  it('kurang sedikit: ditanya potongan admin; koreksinya mengganti catatan yang lama', async () => {
    await invoice();
    await lapor(UANG, { ...TF, jumlah: 297500 }, 'masuk 297500 dari toko maju');
    assert.match(teksKe(UANG), /Kurang Rp2\.500 dari tagihannya\. Kalau itu potongan admin/);
    await ok(UANG);
    assert.equal(sisa(), 2500);
    await chat({ dari: UANG, teks: 'iya itu admin 2500' }, [['ubah_laporan', { id: idLap(), isi: 'Toko maju bayar, potongan admin 2.500', bayar: { ...TF, jumlah: 297500, potongan: 2500, ket_potongan: 'biaya admin' } }]], '[SELESAI]');
    await ok(UANG);
    assert.deepEqual(bayarRows().map((b) => [b.status, b.potongan]), [['DIBATALKAN', 0], [DITERIMA, 2500]]);
    assert.equal(sisa(), 0);
  });

  it('sudah dikonfirmasi: koreksi atau tarikan dari sales tidak mengubah catatannya', async () => {
    await invoice();
    await lapor(FIKRI, TF);
    await ok(FIKRI);
    await ok(UANG);
    await chat({ dari: FIKRI, teks: 'eh 200000' }, [['ubah_laporan', { id: idLap(), isi: 'Bayar 200.000', bayar: { ...TF, jumlah: 200000 } }]], '[SELESAI]');
    await ok(FIKRI);
    assert.match(teksKe(FIKRI), /sudah dikonfirmasi keuangan, jadi catatannya tidak ikut berubah/);
    await chat({ dari: FIKRI, teks: 'tarik' }, [['tarik_laporan', { id: idLap() }]], '[SELESAI]');
    assert.match(teksKe(FIKRI), /tetap tercatat/);
    assert.deepEqual(bayarRows().map((b) => [b.status, b.jumlah]), [[DITERIMA, 300000]]);
  });

  it('ditarik sebelum dikonfirmasi: ikut batal', async () => {
    await invoice();
    await lapor(FIKRI, TF);
    await ok(FIKRI);
    await chat({ dari: FIKRI, teks: 'tarik' }, [['tarik_laporan', { id: idLap() }]], '[SELESAI]');
    assert.equal(bayarRows()[0].status, 'DIBATALKAN');
    assert.equal(sisa(), 300000);
    assert.match(teksKe(FIKRI), /ikut dibatalkan, tagihannya terbuka lagi/);
  });

  it('giro: dihitung setelah cair', async () => {
    await invoice();
    await lapor(UANG, { ...TF, metode: 'CEK_GIRO', giro_jatuh_tempo: geserHari(hariIniWIB(), 14), referensi: 'BG 123' });
    assert.match(teksKe(UANG), /Giro bisa cair[\s\S]*Dihitung setelah gironya cair/);
    await ok(UANG);
    assert.equal(bayarRows()[0].status, 'MENUNGGU_CAIR');
    await chat({ dari: UANG, teks: 'gironya udah cair' }, [['konfirmasi_pembayaran', { no_bayar: bayarRows()[0].no_bayar, aksi: 'CAIR' }]], '[SELESAI]');
    assert.equal(bayarRows()[0].status, DITERIMA);
    assert.match(teksKe(FIKRI), /gironya sudah cair/);
  });

  it('toko tanpa tagihan di sistem: laporan biasa, tidak ditanya apa-apa', async () => {
    await lapor(UANG, { ...TF, toko: 'Toko Lama Depok' });
    assert.match(teksKe(UANG), /Belum ada invoice Toko Lama Depok di sistem, jadi dikirim sebagai laporan biasa/);
    await ok(UANG);
    assert.equal(ke(G.KEUANGAN).length, 1);
    assert.equal(bayarRows().length, 0);
    assert.equal(uraiBayar(db, lapLib.getLaporan(db, lap().id)), null, 'sheet tetap dibaca AI');
  });

  it('yang kurang ditanya; dikirim juga: laporannya sampai, pembayarannya belum dicatat dan bilang kenapa', async () => {
    await invoice();
    await lapor(UANG, { toko: TOKO }, 'toko maju udah bayar');
    assert.match(teksKe(UANG), /Uang yang diterima berapa\?/);
    await ok(UANG, 'kirim');
    assert.equal(ke(G.KEUANGAN).length, 1);
    assert.equal(bayarRows().length, 0);
    assert.match(teksKe(UANG), /belum dicatat ke invoicenya[\s\S]*Uang yang diterima berapa/);
  });

  it('nomor invoice asing atau milik toko lain ditanyakan', async () => {
    await invoice();
    const { iv } = await invoice({ toko: 'Sinar Jaya Depok' });
    await lapor(UANG, { ...TF, invoice: [iv.no_inv] }, `toko maju bayar 300000 ${iv.no_inv}`);
    assert.match(teksKe(UANG), new RegExp(`${iv.no_inv} itu tagihan Sinar Jaya Depok, bukan ${TOKO}`));
    await ok(UANG, 'batal');
    await lapor(UANG, { ...TF, invoice: ['9999/LAMA/INV2020'] }, 'toko maju bayar 300000 invoice 9999/LAMA/INV2020');
    assert.match(teksKe(UANG), /9999\/LAMA\/INV2020 tidak ada di sistem\. Yang belum lunas/);
  });

  it('driver membawa tunai: tidak melihat sisa tagihan; produksi tidak bisa mencatat', async () => {
    await invoice();
    await lapor(DRIVER, { ...TF, jumlah: 100000, metode: 'TUNAI' }, 'toko maju bayar tunai 100000');
    assert.doesNotMatch(teksKe(DRIVER), /sisa|200\.000/);
    await ok(DRIVER);
    assert.equal(bayarRows()[0].status, 'MENUNGGU_KONFIRMASI');
    await chat({ dari: SUGENG, teks: 'tagihan toko maju?' }, 'Tanya keuangan ya.');
    assert.ok(!S.permintaan.at(-1).tools.some((t) => /pembayaran|tagihan|kwitansi/.test(t.function.name)));
  });

  it('sheet diisi dari catatannya', async () => {
    const { iv } = await invoice();
    await lapor(FIKRI, TF);
    await ok(FIKRI);
    const isi = () => uraiBayar(db, { id: lap().id, dok: { bayar: TF } });
    assert.deepEqual([isi().pembayaran[0].status, isi().pembayaran[0].nominal, isi().pembayaran[0].untuk], ['Perlu dicek', 300000, iv.no_inv]);
    await ok(UANG);
    assert.equal(isi().pembayaran[0].status, 'Masuk');
  });

  it('kata kwitansi', () => {
    for (const x of ['kwitansi', 'Kwitansinya dong', 'ok bikinin kwitansinya ya', 'tolong buatkan kuitansi']) assert.ok(KWITANSI.test(x), x);
    for (const x of ['kwitansi toko maju mana?', 'kwitansinya salah', 'jangan kwitansi dulu']) assert.ok(!KWITANSI.test(x), x);
  });
});
