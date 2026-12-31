// Data lampau: memuat file, mencari dan merekap, dan siapa yang boleh melihat apa lewat chat (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, db, chat, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../erp/lampau');
const { _setSheet } = require('../komunikasi/lampau');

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
// Satu transfer untuk dua PO, satu PO dan satu transfer yang belum ketemu pasangannya, dan satu pembayar tanpa PO
const psg = (po, bayar, status, lain = {}) => ({ kunci: `${po || ''}~${bayar || ''}`, po, bayar, toko: 'Toko Maju', nilai_po: null, dibayar: null, selisih: null, lama: null, keyakinan: null, status, alasan: null, hitung_po: po ? 1 : 0, hitung_bayar: bayar ? 1 : 0, ...lain });
const dataPasangan = () => {
  const d = data();
  d.bayar.push(bayar('WAPAY-260710-1100', '2026-07-10', 'Dapur Umum', 'Transfer', 700000), bayar('WAPAY-260711-1100', '2026-07-11', 'Warung Sari', 'Transfer', 80000));
  d.pesan.push(pesan('WAPAY-260710-1100', '2026-07-10 11:00', 'dapur'), pesan('WAPAY-260711-1100', '2026-07-11 11:00', 'sari'));
  d.bayar[0].nominal = 515000;
  d.pasangan = [
    psg('WAPO-260110-0900', 'WAPAY-260706-1100', 'Perlu konfirmasi', { dibayar: 300000, lama: 177, keyakinan: 'Perkiraan', alasan: 'Harga di PO tidak tertulis' }),
    psg('WAPO-260705-1000', 'WAPAY-260706-1100', 'Cocok', { nilai_po: 215000, dibayar: 215000, selisih: 0, lama: 1, keyakinan: 'Pasti', hitung_bayar: 0 }),
    psg('WAPO-260706-1000', null, 'PO belum ketemu pembayaran', { toko: 'Warung Sari' }),
    psg(null, 'WAPAY-260711-1100', 'Pembayaran belum ketemu PO', { toko: 'Warung Sari', dibayar: 80000 }),
    psg(null, 'WAPAY-260710-1100', 'Pembayaran tanpa PO di grup', { toko: 'Dapur Umum', dibayar: 700000 }),
  ];
  return d;
};
const RAGU = 'WAPO-260110-0900~WAPAY-260706-1100';
const YAKIN = 'WAPO-260705-1000~WAPAY-260706-1100';
const kosongkan = () => { for (const t of ['lampau_konfirmasi', 'lampau_pasangan', 'lampau_po_item', 'lampau_po', 'lampau_pembayaran', 'lampau_dilewati', 'lampau_pesan']) db.prepare(`DELETE FROM ${t}`).run(); };
const tanya = async (dari, args, lain = {}) => {
  await chat({ dari, teks: 'cek data lama', ...lain }, [['cari_data_lampau', args]], 'Ini.');
  return JSON.parse(S.permintaan.at(-1).messages.at(-1).content);
};
const punyaTool = () => S.permintaan.at(-1).tools.find((t) => t.function.name === 'cari_data_lampau')?.function;

beforeEach(() => { siapkan(); kosongkan(); process.env.SHEET_DATA_ID = ''; _setSheet(null); });
after(bereskan);

describe('Memuat', () => {
  it('dimuat dua kali tidak dobel, dan yang hilang dari file ikut hilang', () => {
    assert.deepEqual(L.muat(db, data()), { po: 3, barang: 5, pembayaran: 3, dilewati: 1, chat: 7, pasangan: 0 });
    assert.deepEqual(L.muat(db, data()), { po: 3, barang: 5, pembayaran: 3, dilewati: 1, chat: 7, pasangan: 0 });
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
    rusak.push({ ...data(), pasangan: [psg('WAPO-260110-0900', null, 'Entah')] }, { ...data(), pasangan: [psg(null, null, 'Cocok')] }, { ...data(), pasangan: [psg('WAPO-250101-0000', null, 'Cocok')] });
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

describe('Pasangan PO dan pembayaran', () => {
  const status = (f = {}) => Object.fromEntries(L.cariPasangan(db, f).rows.map((x) => [x.kunci, x.status_akhir]));
  const jawab = (...isi) => L.simpanKonfirmasi(db, isi.map(([kunci, jawaban, catatan]) => ({ kunci, jawaban, catatan })));
  /** Sheet palsu: isi tab dengan urutan kolom yang berbeda dari aslinya. */
  const sheet = (isi) => {
    const s = { isi: [['Status', 'Kunci', 'Catatan konfirmasi', 'Konfirmasi'], ...isi], dibaca: 0, rusak: false };
    process.env.SHEET_DATA_ID = 'sheet-uji';
    _setSheet(() => ({ async baca() { s.dibaca++; if (s.rusak) throw new Error('kuota habis'); return [s.isi]; } }));
    return s;
  };

  it('jawaban orang mengubah status, dan tidak hilang waktu data dimuat ulang', () => {
    assert.equal(L.muat(db, dataPasangan()).pasangan, 5);
    assert.equal(status()[RAGU], 'Perlu konfirmasi');
    jawab([RAGU, ' benar '], [YAKIN, 'Salah', 'untuk PO lain'], ['WAPO-260706-1000~', 'Selesai'], ['~WAPAY-260711-1100', 'Benar'], ['tidak-ada', 'Benar'], [null, 'Benar']);
    L.muat(db, dataPasangan());
    assert.deepEqual(status(), { [RAGU]: 'Cocok', [YAKIN]: 'Salah pasangan', 'WAPO-260706-1000~': 'Selesai', '~WAPAY-260711-1100': 'Pembayaran belum ketemu PO', '~WAPAY-260710-1100': 'Pembayaran tanpa PO di grup' });
    jawab([RAGU, 'mungkin', 'tanya Budi']);
    const [x] = L.cariPasangan(db, { status: 'Perlu konfirmasi' }).rows;
    assert.deepEqual([x.kunci, x.jawaban, x.catatan_konfirmasi], [RAGU, null, 'tanya Budi'], 'jawaban di luar pilihan diabaikan, catatannya tetap');
  });

  it('dicari per toko, barang, nominal, dan tanggal', () => {
    L.muat(db, dataPasangan());
    const kunci = (f) => Object.keys(status(f));
    assert.deepEqual(kunci({ toko: 'maju' }), [YAKIN, RAGU]);
    assert.deepEqual(kunci({ produk: 'pure lemon' }), ['WAPO-260706-1000~']);
    assert.deepEqual(kunci({ nominal: 515000 }), [YAKIN, RAGU], 'nominal di bukti, bukan cuma bagiannya');
    assert.deepEqual(kunci({ nominal: 300000 }), [RAGU]);
    assert.deepEqual(kunci({ kata: 'fr004' }), [YAKIN]);
    assert.deepEqual(kunci({ dari: '2026-07-10' }), ['~WAPAY-260711-1100', '~WAPAY-260710-1100']);
  });

  it('rekap selalu habis terbagi, apa pun jawabannya', () => {
    L.muat(db, dataPasangan());
    const total = () => L.rekapPasangan(db, {}).rows[0];
    const cek = (r) => assert.equal(r.beres + r.ragu_rp + r.bayar_belum + r.tanpa_po, r.uang_masuk);
    let r = total();
    cek(r);
    assert.deepEqual([r.po, r.nilai_po, r.tanpa_harga, r.uang_masuk, r.beres, r.ragu, r.po_belum, r.bayar_belum, r.lama], [3, 215000, 2, 1295000, 215000, 1, 1, 80000, 1]);
    jawab([RAGU, 'Benar'], [YAKIN, 'Salah']);
    r = total();
    cek(r);
    assert.deepEqual([r.beres, r.ragu, r.po_belum, r.po_belum_rp, r.bayar_belum, r.lama], [300000, 0, 2, 215000, 295000, 177]);
    jawab([RAGU, 'Selesai'], ['WAPO-260706-1000~', 'Selesai']);
    cek(total());
    assert.equal(total().po_belum, 0);
    assert.deepEqual(L.rekapPasangan(db, {}, 'TOKO').rows.map((x) => [x.nama, x.uang_masuk]), [['Dapur Umum', 700000], ['Toko Maju', 515000], ['Warung Sari', 80000]]);
  });

  it('lewat chat: konfirmasi dibaca dari sheet, sekali per menit, dan yang dihapus di sheet ikut hilang', async () => {
    L.muat(db, dataPasangan());
    const s = sheet([['', RAGU, 'sudah ditanya', 'Benar']]);
    const r = await tanya(ADMIN, { apa: 'PASANGAN', toko: 'maju' });
    assert.match(S.permintaan.at(-1).messages[0].content, /BUKAN berarti belum dibayar/);
    assert.deepEqual(r.hasil.map((x) => [x.status, x.po.tanggal, x.pembayaran.untuk_po_ini, x.pembayaran.nominal_di_bukti]), [['Cocok', '2026-07-05', 'Rp215.000', 'Rp515.000'], ['Cocok', '2026-01-10', 'Rp300.000', 'Rp515.000']]);
    assert.deepEqual([r.hasil[1].catatan_konfirmasi, r.hasil[1].po.nilai, r.peringatan], ['sudah ditanya', 'harga tidak tertulis', undefined]);
    s.isi.pop();
    assert.equal((await tanya(ADMIN, { apa: 'PASANGAN', status: 'PERLU_KONFIRMASI' })).jumlah, 0);
    assert.equal(s.dibaca, 1);
    _setSheet(() => ({ baca: async () => [s.isi] }));
    assert.equal((await tanya(ADMIN, { apa: 'PASANGAN', status: 'PERLU_KONFIRMASI' })).jumlah, 1);
  });

  it('lewat chat: sheet tidak terbaca atau kolomnya hilang tetap dijawab dari konfirmasi terakhir, dengan peringatan', async () => {
    L.muat(db, dataPasangan());
    jawab([RAGU, 'Benar']);
    const s = sheet([]);
    s.rusak = true;
    let r = await tanya(ADMIN, { apa: 'PASANGAN', rekap: 'TOTAL' });
    assert.match(r.peringatan, /tidak terbaca/);
    assert.equal(r.hasil[0].sudah_cocok_atau_selesai, 'Rp515.000');
    Object.assign(s, { rusak: false, isi: [['Status', 'Kunci']] });
    r = await tanya(ADMIN, { apa: 'PASANGAN', status: 'COCOK' });
    assert.match(r.peringatan, /tidak terbaca/);
    assert.equal(r.jumlah, 2);
  });

  it('hanya untuk keuangan dan operator, dan tidak ditawarkan kalau filenya belum punya pasangan', async () => {
    L.muat(db, data());
    assert.match((await tanya(ADMIN, { apa: 'PASANGAN' })).error, /belum dimuat/);
    assert.deepEqual(punyaTool().parameters.properties.apa.enum, ['PO', 'PEMBAYARAN', 'CHAT']);
    L.muat(db, dataPasangan());
    assert.match((await tanya(FIKRI, { apa: 'PASANGAN' })).error, /keuangan dan operator/);
    assert.deepEqual(punyaTool().parameters.properties.apa.enum, ['PO']);
    assert.doesNotMatch(S.permintaan.at(-1).messages[0].content, /PASANGAN/);
    assert.match((await tanya(ADMIN, { apa: 'PASANGAN', status: 'LUNAS' })).error, /Pilihannya/);
  });
});
