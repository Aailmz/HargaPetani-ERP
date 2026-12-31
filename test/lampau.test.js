// Data lampau: memuat file, mencari dan merekap, dan siapa yang boleh melihat apa lewat chat (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, db, chat, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../erp/lampau');

const pesan = (sumber, waktu, teks, pengirim = 'Rani') => ({ sumber, grup: sumber.startsWith('WAPAY') ? 'PAYMENT' : 'PO', waktu, pengirim, teks, file: null });
const po = (sumber, tanggal, toko, barang, lain = {}) => ({ sumber, pesan: sumber, no_po: null, tanggal, toko, toko_chat: toko, sales: 'Budi', cek: null, catatan: null, barang, ...lain });
const brg = (produk, qty, satuan, harga = null, kategori = 'Elowrie RTD') => ({ produk, kategori, qty, satuan, harga, asli: null, catatan: null });
const bayar = (sumber, tanggal, toko, jenis, nominal, lain = {}) => ({ sumber, pesan: sumber, tanggal, toko, toko_chat: toko, jenis, nominal, ...lain });

const data = () => ({
  po: [
    po('WAPO-260110-0900', '2026-01-10', 'Toko Maju', [brg('Lemon Madu 250 ml', 30, 'botol')]),
    po('WAPO-260705-1000', '2026-07-05', 'Toko Maju', [brg('Lemon Madu 250 ml', 20, 'botol', 10000), brg('Ongkir', 1, 'kirim', 15000, 'Ongkir')], { no_po: 'FR004-260705' }),
    po('WAPO-260706-1000', '2026-07-06', 'Warung Sari', [brg('Pure Lemon 500 ml', 2.5, 'karton', 200000, 'Elowrie Pure'), brg('Lemon Madu 250 ml', 10, 'botol')], { toko_chat: 'warung sari 100%', cek: 'Harga tidak jelas', sudah_ada: 'DUMP-0009' }),
  ],
  bayar: [
    bayar('WAPAY-260706-1100', '2026-07-06', 'Toko Maju', 'Transfer', 215000, { bank: 'BCA', nama: 'PT MAJU JAYA', tautan: 'https://drive.google.com/x' }),
    bayar('WAPAY-260707-1100', '2026-07-07', 'Toko Maju', 'Cek giro', 900000),
    bayar('WAPAY-260708-1100', '2026-07-08', 'Warung Sari', 'Setoran tunai', null, { cek: 'Nominal tidak terbaca' }),
  ],
  dilewati: [{ sumber: 'WAPAY-260709-1100', alasan: 'Bukti yang sama', isi: 'Toko Maju' }],
  pesan: [
    pesan('WAPO-260110-0900', '2026-01-10 09:00', 'PO toko maju 30 botol'), pesan('WAPO-260705-1000', '2026-07-05 10:00', 'FR004'), pesan('WAPO-260706-1000', '2026-07-06 10:00', 'warung sari'),
    pesan('WAPAY-260706-1100', '2026-07-06 11:00', 'tf maju'), pesan('WAPAY-260707-1100', '2026-07-07 11:00', 'giro'), pesan('WAPAY-260708-1100', '2026-07-08 11:00', 'setor'),
    pesan('WAPAY-260709-1100', '2026-07-09 11:00', 'Rekening baru 123456'),
  ],
});
const kosongkan = () => { for (const t of ['lampau_po_item', 'lampau_po', 'lampau_pembayaran', 'lampau_dilewati', 'lampau_pesan']) db.prepare(`DELETE FROM ${t}`).run(); };
const tanya = async (dari, args, lain = {}) => {
  await chat({ dari, teks: 'cek data lama', ...lain }, [['cari_data_lampau', args]], 'Ini.');
  return JSON.parse(S.permintaan.at(-1).messages.at(-1).content);
};
const punyaTool = () => S.permintaan.at(-1).tools.find((t) => t.function.name === 'cari_data_lampau')?.function;

beforeEach(() => { siapkan(); kosongkan(); });
after(bereskan);

describe('Memuat', () => {
  it('dimuat dua kali tidak dobel, dan yang hilang dari file ikut hilang', () => {
    assert.deepEqual(L.muat(db, data()), { po: 3, barang: 5, pembayaran: 3, dilewati: 1, chat: 7 });
    assert.deepEqual(L.muat(db, data()), { po: 3, barang: 5, pembayaran: 3, dilewati: 1, chat: 7 });
    const d = data();
    d.po.pop();
    assert.equal(L.muat(db, d).po, 2);
    assert.deepEqual(L.rentang(db), { dari: '2026-01-10', sampai: '2026-07-09' });
  });

  it('file rusak ditolak dan data yang sudah ada tidak berubah', () => {
    L.muat(db, data());
    const awal = L.jumlah(db);
    const rusak = [{}, { ...data(), po: [] }, { ...data(), bayar: [...data().bayar, data().bayar[0]] }];
    rusak.push({ ...data(), po: [{ ...data().po[0], barang: [] }] });
    rusak.push({ ...data(), pesan: data().pesan.slice(1) }); // PO tanpa pesan asalnya
    rusak.push({ ...data(), po: [{ ...data().po[0], tanggal: null }] });
    for (const d of rusak) assert.throws(() => L.muat(db, d));
    assert.deepEqual(L.jumlah(db), awal);
  });
});

describe('Mencari dan merekap', () => {
  beforeEach(() => L.muat(db, data()));

  it('dicari per toko, barang, nomor PO, dan tanggal; barang lain di PO itu tetap tampil', () => {
    const sumber = (f) => L.cariPo(db, f).rows.map((p) => p.sumber.slice(5, 11));
    assert.deepEqual(sumber({ toko: 'toko maju' }), ['260705', '260110']);
    assert.deepEqual(sumber({ toko: 'MAJU', dari: '2026-02-01' }), ['260705']);
    assert.deepEqual(sumber({ kata: 'fr004-260705' }), ['260705']);
    assert.deepEqual(sumber({ perluCek: true }), ['260706']);
    assert.deepEqual(sumber({ toko: 'arung' }), [], 'harus dari awal kata');
    assert.deepEqual(sumber({ toko: '%' }), [], 'tanda persen bukan "semua"');
    assert.deepEqual(L.cariPo(db, { produk: 'pure 500' }).rows[0].barang.map((b) => b.produk), ['Pure Lemon 500 ml', 'Lemon Madu 250 ml']);
    assert.equal(L.cariPo(db, {}, 1).total, 3);
  });

  it('rekap: jumlah per satuan, nilai hanya dari yang ada harganya, ongkir tidak dihitung sebagai barang', () => {
    const [r] = L.rekapPo(db, { produk: 'lemon madu' }).rows;
    assert.deepEqual([r.po, r.nilai, r.tanpa_harga, r.qty], [3, 200000, 2, [{ satuan: 'botol', qty: 60 }]]);
    const toko = L.rekapPo(db, {}, 'TOKO').rows;
    assert.deepEqual(toko.map((x) => [x.nama, x.po, x.nilai, x.qty.length]), [['Toko Maju', 2, 215000, 1], ['Warung Sari', 1, 500000, 2]]);
    assert.deepEqual(L.rekapPo(db, {}, 'BULAN').rows.map((x) => x.nama), ['2026-07', '2026-01']);
  });

  it('rekap pembayaran: giro terpisah dari uang masuk, yang tanpa nominal disebut', () => {
    const [r] = L.rekapBayar(db, {}).rows;
    assert.deepEqual([r.pembayaran, r.uang_masuk, r.cek_giro, r.tanpa_nominal], [2, 215000, 900000, 1]);
  });
});

describe('Lewat chat', () => {
  it('belum dimuat: tool dan aturannya tidak ada sama sekali', async () => {
    await chat({ dari: ADMIN, teks: 'halo' }, 'Halo.');
    assert.equal(punyaTool(), undefined);
    assert.doesNotMatch(S.permintaan.at(-1).messages[0].content, /DATA LAMPAU/);
  });

  it('operator: PO dengan nilai, tanda perlu dicek, dan nomor yang sudah tercatat', async () => {
    L.muat(db, data());
    const r = await tanya(ADMIN, { apa: 'PO' });
    assert.match(S.permintaan.at(-1).messages[0].content, /DATA LAMPAU[\s\S]*JANGAN dipakai mengisi harga/);
    assert.match(punyaTool().description, /2026-01-10 sampai 2026-07-09/);
    assert.equal(r.jumlah, 3);
    assert.deepEqual([r.hasil[0].barang[0], r.hasil[0].nilai, r.hasil[0].perlu_dicek, r.hasil[0].juga_tercatat_sebagai], ['2,5 karton Pure Lemon 500 ml @Rp200.000', 'harga tidak tertulis lengkap', 'Harga tidak jelas', 'DUMP-0009']);
    assert.equal(r.hasil[1].nilai, 'Rp215.000');
  });

  it('operator: pembayaran dengan foto, chat asli, dan rekap', async () => {
    L.muat(db, data());
    const b = await tanya(ADMIN, { apa: 'PEMBAYARAN', nominal: 215000 });
    assert.deepEqual([b.jumlah, b.hasil[0].nominal, b.hasil[0].foto], [1, 'Rp215.000', 'https://drive.google.com/x']);
    assert.match((await tanya(ADMIN, { apa: 'CHAT', kata_kunci: 'rekening' })).hasil[0].teks, /123456/);
    assert.equal((await tanya(ADMIN, { apa: 'PEMBAYARAN', rekap: 'TOKO', toko: 'maju' })).hasil[0].cek_giro, 'Rp900.000');
    assert.match((await tanya(ADMIN, { apa: 'PEMBAYARAN', rekap: 'PRODUK' })).error, /tidak ada/);
    assert.equal((await tanya(ADMIN, { apa: 'PO', toko: 'warteg' })).jumlah, 0);
  });

  it('sales hanya PO; produksi dan grup tidak sama sekali, walaupun modelnya tetap memanggil', async () => {
    L.muat(db, data());
    assert.equal((await tanya(FIKRI, { apa: 'PO', toko: 'maju' })).jumlah, 2);
    assert.deepEqual(punyaTool().parameters.properties.apa.enum, ['PO']);
    assert.equal(punyaTool().parameters.properties.nominal, undefined);
    for (const apa of ['PEMBAYARAN', 'CHAT']) assert.match((await tanya(FIKRI, { apa })).error, /keuangan dan operator/);
    assert.match((await tanya(SUGENG, { apa: 'PO' })).error, /tidak dikenali/);
    assert.equal(punyaTool(), undefined);
    assert.match((await tanya(ADMIN, { apa: 'PO' }, { grup: G.PO, tag: true })).error, /tidak dikenali/);
    assert.equal(punyaTool(), undefined);
  });
});
