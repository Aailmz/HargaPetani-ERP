// Surat jalan dan invoice di mode komunikasi: laporan PO dan barang diterima yang memicu dokumennya (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, db, index, aturPengguna, kutip, masuk, reda, foto, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const PO = require('../erp/pesanan');
const { cekPo, pilihDriver, SURAT_JALAN } = require('../komunikasi/dokumen');
const { tutupBrowser } = require('../erp/dokumen');

const DRIVER = '6284444444444';
const UANG = '6287777777777';
const MEGAN2 = '6288888888888';

const po = (item, lain = {}) => ({ toko: 'Toko Maju Bekasi', item, ...lain });
const LEMON = { produk: 'Lemon Madu 250 ml', qty: 24, satuan: 'botol', harga: 12500 };
const STROBERI = { produk: 'Strawberry Frozen 1 kg', qty: 0.5, satuan: 'kg', harga: 60000 };
const laporanPo = (p, isi = '*Toko:* Toko Maju Bekasi\n1. Lemon Madu 250 ml: 24 botol') => [['siapkan_laporan', { jenis: 'PO', judul: 'PO Toko Maju Bekasi', isi, po: p }]];
const ok = (dari, teks = 'ok') => chat({ dari, teks });
const semuaPo = () => db.prepare('SELECT * FROM pesanan ORDER BY id').all();
const satuPo = () => { const [p, lain] = semuaPo(); assert.ok(p && !lain, 'tepat satu PO'); return PO.getPesanan(db, p.id); };
const lap = () => db.prepare('SELECT * FROM laporan ORDER BY id DESC LIMIT 1').get();
const idLap = () => `LAP-${String(lap().id).padStart(4, '0')}`;
const pdfKe = (n) => ke(n).filter((k) => k.isi.document).map((k) => k.isi.fileName);
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const kirimPo = async (dari = FIKRI, p = po([LEMON])) => { await chat({ dari, teks: 'PO toko maju bekasi 24 lemon madu 250 @12500' }, laporanPo(p), '[SELESAI]'); await ok(dari); return satuPo(); };
const sj = () => db.prepare("SELECT * FROM pengiriman WHERE status = 'AKTIF'").get();

beforeEach(() => {
  siapkan();
  process.env.DOKUMEN_ERP = 'on';
  aturPengguna(db, { nomor: DRIVER, nama: 'Danu', tambah_peran: ['DRIVER'] });
  aturPengguna(db, { nomor: UANG, nama: 'Uli', tambah_peran: ['KEUANGAN'] });
});
after(async () => { await tutupBrowser(); bereskan(); });

describe('PO dari laporan', () => {
  it('sales: ok di pratinjau, laporan ke grup, PO menunggu operator; operator cukup balas ok', async () => {
    await chat({ dari: FIKRI, teks: 'PO toko maju bekasi 24 lemon madu 250 @12500, stroberi frozen setengah kilo 60rb/kg, 0.5 kg 60000' }, laporanPo(po([LEMON, STROBERI])), '[SELESAI]');
    assert.match(teksKe(FIKRI), /Untuk surat jalan & invoice[\s\S]*Toko Maju Bekasi \(baru\)[\s\S]*24 Botol × Rp12\.500 = Rp300\.000[\s\S]*0,5 Kg × Rp60\.000 = Rp30\.000[\s\S]*Total: Rp330\.000/);
    assert.equal(semuaPo().length, 0, 'belum disetujui pengirimnya');

    await ok(FIKRI);
    const p = satuPo();
    assert.deepEqual([p.status, p.subtotal, p.sales_nomor, lap().pesanan_id], ['MENUNGGU_APPROVAL', 330000, FIKRI, p.id]);
    assert.equal(ke(G.PO).length, 1);
    assert.doesNotMatch(teksKe(G.PO), /Untuk surat jalan/, 'pesan grup tetap seperti biasa');
    assert.match(teksKe(FIKRI), /tercatat dan operator sudah kukabari/);
    assert.match(teksKe(ADMIN), /PO dari Fikri[\s\S]*Baru di daftar: toko Toko Maju Bekasi, Lemon Madu 250 ml, Strawberry Frozen 1 kg[\s\S]*Balas \*ok\*/);

    await ok(ADMIN, 'gas');
    assert.equal(satuPo().status, 'DISETUJUI');
    assert.match(teksKe(FIKRI), /dikonfirmasi/i);
    assert.match(teksKe(ADMIN), /dikonfirmasi, total Rp330\.000\.\nDriver: \*Danu\*\. Balas \*surat jalan\* kalau mau langsung dibuatkan/);

    // model keliru mengirim ulang laporannya: ditolak tanpa membingungkan operator
    S.kiriman = [];
    await chat({ dari: ADMIN, teks: 'gas kirim sekarang' }, [['kirim_laporan', { id: idLap() }]], [['buat_do', { no_po: p.no_po }]], '[SELESAI]');
    assert.doesNotMatch(teksKe(ADMIN), /sudah dikirim atau/);
    assert.equal(satuPo().status, 'DIKIRIM');
  });

  it('laporan PO dihapus dari grup: PO-nya ikut batal', async () => {
    const p = await kirimPo();
    await chat({ dari: ADMIN, grup: G.PO, teks: 'hapus', balas: kutip(ke(G.PO).at(-1)) });
    assert.equal(PO.getPesanan(db, p.id).status, 'DIBATALKAN');
    assert.match(teksKe(ADMIN), new RegExp(`PO ${p.no_po} ikut dibatalkan`));
  });

  it('operator: satu ok saja, langsung terkonfirmasi', async () => {
    aturPengguna(db, { nomor: MEGAN2, nama: 'Dewi', tambah_peran: ['OPERATOR'] });
    const p = await kirimPo(ADMIN);
    assert.equal(p.status, 'DISETUJUI');
    assert.equal(ke(MEGAN2).length, 0);
    await ok(ADMIN, 'surat jalan');
    assert.equal(sj().status_kirim, 'DIKIRIM');
  });

  it('harga cuma total: ditanya, "gas" belum mengirim, setelah dijawab baru tercatat', async () => {
    const total = { produk: 'Lemon Madu 250 ml', qty: 24, satuan: 'botol', total: 300000 };
    await chat({ dari: FIKRI, teks: 'PO toko maju 24 lemon madu 250 total 300rb' }, laporanPo(po([total])), '[SELESAI]');
    assert.match(hasilTool(), /sudah_ditanyakan_sistem/);
    assert.match(teksKe(FIKRI), /cuma ada total Rp300\.000\. Harga satuannya berapa\? Kalau dibagi rata Rp12\.500 per botol/);

    const isiBaru = '*Toko:* Toko Maju Bekasi\n1. Lemon Madu 250 ml: 24 botol, Rp12.500';
    await chat({ dari: FIKRI, teks: 'iya 12500' }, [['ubah_laporan', { id: idLap(), isi: isiBaru }]], [['ubah_laporan', { id: idLap(), isi: isiBaru, po: po([LEMON]) }]], '[SELESAI]');
    const ditolak = S.permintaan.at(-2).messages.at(-1).content;
    assert.match(ditolak, /sertakan juga po[\s\S]*300000/, 'isi tanpa po ditolak, data lamanya disebut');
    await ok(FIKRI);
    assert.equal(satuPo().items[0].harga, 12500);
  });

  it('dikirim padahal harga belum dijawab: laporan tetap sampai, PO belum dicatat dan bilang kenapa', async () => {
    await chat({ dari: FIKRI, teks: 'PO toko maju 24 lemon madu 250' }, laporanPo(po([{ ...LEMON, harga: undefined }])), '[SELESAI]');
    await ok(FIKRI, 'kirim');
    assert.equal(ke(G.PO).length, 1);
    assert.equal(semuaPo().length, 0);
    assert.match(teksKe(FIKRI), /belum bisa dibuatkan surat jalan dan invoice[\s\S]*Harga satuan Lemon Madu 250 ml berapa\?/);

    // dijawab belakangan lewat koreksi laporan yang sama
    await chat({ dari: FIKRI, teks: '12500' }, [['ubah_laporan', { id: idLap(), isi: '1. Lemon Madu 250 ml: 24 botol, Rp12.500', po: po([LEMON]) }]], '[SELESAI]');
    await ok(FIKRI);
    assert.equal(satuPo().subtotal, 300000);
  });

  it('koreksi laporan mengubah PO-nya; yang sudah dikonfirmasi menunggu ok lagi, dan operator boleh membetulkan sendiri', async () => {
    const p = await kirimPo();
    await ok(ADMIN);
    const id = idLap();
    await chat({ dari: FIKRI, teks: 'eh jadi 30' }, [['ubah_laporan', { id, isi: '1. Lemon Madu 250 ml: 30 botol', po: po([{ ...LEMON, qty: 30 }]) }]], '[SELESAI]');
    await ok(FIKRI);
    assert.deepEqual([satuPo().id, satuPo().items[0].qty, satuPo().status], [p.id, 30, 'MENUNGGU_APPROVAL']);
    assert.match(teksKe(ADMIN), /PO diubah Fikri/);

    const kartu = ke(ADMIN).at(-1);
    await chat({ dari: ADMIN, teks: 'harganya 13000', balas: kutip(kartu) }, [['ubah_laporan', { id, isi: '1. Lemon Madu 250 ml: 30 botol, Rp13.000', po: po([{ ...LEMON, qty: 30, harga: 13000 }]) }]], '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, new RegExp(`MEMBALAS KARTU PO[\\s\\S]*Laporannya ${id}`));
    await ok(ADMIN);
    assert.deepEqual([satuPo().subtotal, satuPo().status], [390000, 'DISETUJUI']);
    assert.match(teksKe(FIKRI), /PO kamu dibetulkan dan dikonfirmasi/);
  });

  it('batal koreksi: data PO kembali seperti yang terkirim', async () => {
    await kirimPo();
    const awal = lap().dok_json;
    await chat({ dari: FIKRI, teks: 'jadi 30' }, [['ubah_laporan', { id: idLap(), isi: '1. Lemon Madu 250 ml: 30 botol', po: po([{ ...LEMON, qty: 30 }]) }]], '[SELESAI]');
    await ok(FIKRI, 'batal');
    assert.equal(lap().dok_json, awal);
    assert.equal(satuPo().items[0].qty, 24);
  });

  it('laporan ditarik: PO ikut batal', async () => {
    await kirimPo();
    await chat({ dari: FIKRI, teks: 'batalin PO tadi' }, [['tarik_laporan', { id: idLap() }]], '[SELESAI]');
    assert.equal(satuPo().status, 'DIBATALKAN');
    assert.match(teksKe(FIKRI), /ikut dibatalkan/);
  });

  it('operator menolak lewat chat, sales dikabari alasannya', async () => {
    const p = await kirimPo();
    await chat({ dari: ADMIN, teks: 'ga jadi, tokonya tutup' }, [['tolak_pesanan', { no_po: p.no_po, alasan: 'toko tutup' }]], '[SELESAI]');
    assert.equal(satuPo().status, 'DITOLAK');
    assert.match(teksKe(FIKRI), /toko tutup/);
  });

  it('operator balas ok di grup sudah cukup; ok dari orang lain tetap diteruskan sebagai balasan', async () => {
    await kirimPo();
    const pesan = ke(G.PO)[0];
    masuk({ dari: SUGENG, grup: G.PO, teks: 'ok', balas: kutip(pesan) });
    await reda();
    assert.equal(satuPo().status, 'MENUNGGU_APPROVAL');
    masuk({ dari: ADMIN, grup: G.PO, teks: 'ok', balas: kutip(pesan) });
    await reda();
    assert.equal(satuPo().status, 'DISETUJUI');
    assert.equal(ke(G.PO).filter((k) => k.isi.react?.text === '✅').length >= 1, true);
  });

  it('PO sales tidak bisa dikonfirmasi atau dibuatkan surat jalan oleh salesnya', async () => {
    const p = await kirimPo();
    await chat({ dari: FIKRI, teks: 'surat jalan' }, 'Yang membuat surat jalan operator.');
    const alat = S.permintaan.at(-1).tools.map((t) => t.function.name);
    assert.ok(!alat.includes('buat_do') && !alat.includes('setujui_pesanan'));
    await chat({ dari: FIKRI, teks: 'setujui aja' }, [['setujui_pesanan', { no_po: p.no_po }]], 'Itu bagian operator.');
    assert.equal(satuPo().status, 'MENUNGGU_APPROVAL');
  });

  it('toko mirip ditanyakan; toko dan barang yang sama persis tidak dibuat dobel', async () => {
    await kirimPo();
    assert.match(cekPo(db, po([LEMON], { toko: 'Toko Maju Bekas' })).kurang.join(), /sama dengan Toko Maju Bekasi yang sudah tercatat, atau toko baru/);
    assert.deepEqual(cekPo(db, po([LEMON], { toko: 'Toko Maju Bekas', toko_baru: true })).kurang, []);
    const sama = cekPo(db, po([{ ...LEMON, produk: 'lemon madu 250ml' }], { toko: 'toko maju  bekasi' }));
    assert.ok(sama.toko && sama.items[0].produk, 'dikenali walau penulisannya beda');
    assert.equal(cekPo(db, po([{ ...LEMON, produk: 'Lemon Madu 500 ml' }])).items[0].produk, null, 'ukuran lain bukan barang yang sama');
  });

  it('PO yang sama dikirim dua kali diperingatkan', async () => {
    await kirimPo();
    S.kiriman = [];
    await chat({ dari: FIKRI, teks: 'PO toko maju bekasi 24 lemon madu 250 @12500' }, laporanPo(po([LEMON])), '[SELESAI]');
    assert.match(teksKe(FIKRI), /Mirip PO .* yang sudah tercatat/);
  });
});

describe('Yang ditanyakan dari PO', () => {
  const kurang = (item, lain) => cekPo(db, po(item, lain)).kurang.join('\n');
  it('tidak menebak jumlah, satuan, harga, toko, atau total yang bertentangan', () => {
    assert.match(kurang([{ ...LEMON, qty: null }]), /Jumlah Lemon Madu 250 ml berapa/);
    assert.match(kurang([{ produk: 'Mangga', qty: 3, harga: 20000 }]), /Satuan Mangga apa/);
    assert.match(kurang([{ ...LEMON, total: 250000 }]), /24 × Rp12\.500 = Rp300\.000, tapi totalnya tertulis Rp250\.000/);
    assert.match(kurang([LEMON], { toko: '' }), /toko mana/);
    assert.match(kurang([]), /Barang apa saja/);
    assert.match(kurang([{ ...LEMON, qty: 2.5 }]), /Jumlah/, 'botol tidak bisa pecahan');
    assert.match(kurang([LEMON], { tanggal_kirim: 'entah' }), /Tanggal kirim/);
  });
  it('yang lengkap tidak ditanya: minuman tanpa satuan berarti botol, kg boleh pecahan', () => {
    assert.equal(kurang([{ ...LEMON, satuan: undefined }, STROBERI, { ...LEMON, produk: 'Pure Lemon 500 ml', total: 300000 }]), '');
  });
  it('per karton dengan harga per botol dicatat per botol; harga per karton tetap per karton; yang tidak jelas ditanya', () => {
    const KARTON = { ...LEMON, qty: 5, satuan: 'carton', isi_kemasan: 24, harga: 13000, total: 1560000 };
    const satu = (item) => { const c = cekPo(db, po([item])); const { qty, satuan, harga, kemasan } = c.items[0]; return [qty, satuan, harga, kemasan, c.kurang.join()]; };
    assert.deepEqual(satu(KARTON), [120, 'Botol', 13000, 'Karton', '']);
    assert.deepEqual(satu({ ...KARTON, harga: 312000 }), [5, 'Karton', 312000, undefined, '']);
    assert.deepEqual(satu({ ...KARTON, total: undefined, harga_per: 'ISI' }), [120, 'Botol', 13000, 'Karton', '']);
    assert.match(satu({ ...KARTON, total: undefined })[4], /Rp13\.000 itu per botol atau per karton isi 24\?/);
    assert.match(satu({ ...KARTON, total: 1500000 })[4], /120 × Rp13\.000 = Rp1\.560\.000, tapi totalnya tertulis Rp1\.500\.000/);
    assert.deepEqual(satu({ ...KARTON, qty: 120, satuan: 'pcs' }), [120, 'Pcs', 13000, undefined, ''], 'jumlahnya sudah per pcs');
  });
  it('sample dan ongkir tidak ditanya; gratis tapi ada harganya ditanya', () => {
    const c = cekPo(db, po([LEMON, { produk: 'Sample RTD 80 ml', qty: 3 }, { ...LEMON, qty: 2, harga: undefined, gratis: true }, { produk: 'ongkos kirim', total: 20000 }]));
    assert.deepEqual([c.kurang, c.items.map((it) => [it.nama, it.qty, it.satuan, it.harga, it.gratis])], [[], [['Lemon Madu 250 ml', 24, 'Botol', 12500, false], ['Sample RTD 80 ml', 3, 'Botol', null, true], ['Lemon Madu 250 ml (gratis)', 2, 'Botol', null, true], ['Ongkir', 1, 'Resi', 20000, false]]]);
    assert.match(kurang([{ ...LEMON, gratis: true }]), /tertulis gratis, tapi ada harganya Rp12\.500/);
  });
  it('kata surat jalan', () => {
    for (const x of ['surat jalan', 'Surat jalannya dong', 'ok, buatin surat jalannya ya', 'bikin SJ', 'gas surat jalan', 'tolong buatkan surat jalan']) assert.ok(SURAT_JALAN.test(x), x);
    for (const x of ['surat jalan toko maju mana?', 'surat jalan salah', 'jangan surat jalan dulu', 'batalin surat jalan', 'surat jalannya belum ada']) assert.ok(!SURAT_JALAN.test(x), x);
  });
});

describe('Surat jalan dan invoice', () => {
  it('"surat jalan" sekaligus mengonfirmasi; barang diterima sebagian; invoice dari jumlah yang diterima', async () => {
    await kirimPo(FIKRI, po([LEMON, STROBERI]));
    await ok(ADMIN, 'buatin surat jalannya');
    const { no_sj } = sj();
    assert.equal(satuPo().status, 'DIKIRIM');
    assert.equal(pdfKe(ADMIN).length, 1, 'PDF surat jalan ke operator');
    assert.match(teksKe(ADMIN), /Alamat Toko Maju Bekasi belum ada/);
    assert.doesNotMatch(teksKe(DRIVER), /Rp/, 'harganya cukup di PDF surat jalannya');

    // tanpa foto dari driver: laporan masuk, invoice belum
    const terima = { no_do: no_sj, item: [{ produk: 'lemon madu', qty: 22 }], penerima: 'Bu Sri' };
    const lapor = [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima Toko Maju', isi: 'Barang sampai, lemon madu 22 dari 24.', terima }]];
    db.prepare('UPDATE pengiriman SET driver_nomor = ?').run(DRIVER);
    await chat({ dari: DRIVER, teks: 'toko maju sampai, lemon madu cuma 22 dari 24' }, lapor, '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /MASIH DI JALAN:\n.*Lemon Madu 250 ml 24 Botol/);
    assert.match(teksKe(DRIVER), /22 Botol \(dikirim 24\)[\s\S]*ditandatangani belum ada/);
    assert.doesNotMatch(teksKe(DRIVER), /tidak ada di pesanmu/, 'angka dari surat jalannya bukan karangan');

    await chat({ dari: DRIVER, isi: foto('ini suratnya') }, [['ubah_laporan', { id: idLap(), tambah_lampiran: true }]], '[SELESAI]');
    S.kiriman = [];
    await ok(DRIVER);
    const inv = db.prepare('SELECT * FROM invoice').get();
    assert.equal(inv.subtotal, 22 * 12500 + 30000);
    assert.equal(sj().status_kirim, 'DITERIMA');
    assert.equal(ke(G.DELIVERY).length > 0, true, 'laporannya tetap ke grup');
    assert.match(teksKe(DRIVER), /Invoice .* terbit, keuangan sudah kukabari[\s\S]*Tidak diterima: Lemon Madu 250 ml 2/);
    assert.doesNotMatch(teksKe(DRIVER), /Rp/);
    assert.deepEqual([pdfKe(DRIVER).length, pdfKe(UANG).length], [0, 1]);
    assert.ok(fs.existsSync(db.prepare('SELECT pdf FROM invoice').get().pdf));
    assert.match(teksKe(ADMIN), /Sisa PO belum terkirim: Lemon Madu 250 ml 2\. Bilang "kirim sisanya"/);

    // cuma minta filenya: tidak ada "belum nangkep", dan hanya yang diminta
    S.kiriman = [];
    await chat({ dari: ADMIN, teks: 'minta invoice toko maju' }, [['kirim_ulang_dokumen', { no_inv: inv.no_inv, jenis: 'INVOICE' }]], '[SELESAI]');
    assert.deepEqual([ke(ADMIN).length, pdfKe(ADMIN).length], [1, 1]);
    assert.match(pdfKe(ADMIN)[0], /^INV-/);
  });

  it('karton, sample gratis, dan ongkir: tampil benar dari pratinjau sampai invoice, dan bisa dikoreksi', async () => {
    const KARTON = { ...LEMON, qty: 5, satuan: 'karton', isi_kemasan: 24, harga: 13000, total: 1560000 };
    const isi = (karton) => po([karton, { produk: 'Sample RTD 80 ml', qty: 3 }, { produk: 'Ongkir', harga: 20000 }]);
    await kirimPo(ADMIN, isi({ ...KARTON, qty: 6, total: 1872000 }));
    assert.match(teksKe(ADMIN), /1\. Lemon Madu 250 ml: 144 Botol \(6 Karton isi 24\) × Rp13\.000 = Rp1\.872\.000\n2\. Sample RTD 80 ml: 3 Botol, gratis\n3\. Ongkir: 1 Resi × Rp20\.000 = Rp20\.000\n\*Total: Rp1\.892\.000/);
    await chat({ dari: ADMIN, teks: 'eh 5 karton' }, [['ubah_laporan', { id: idLap(), isi: '1. Lemon Madu 250 ml: 5 karton isi 24', po: isi(KARTON) }]], '[SELESAI]');
    await ok(ADMIN);
    assert.deepEqual([satuPo().subtotal, satuPo().items.map((it) => it.harga)], [1580000, [13000, 0, 20000]]);

    await ok(ADMIN, 'surat jalan');
    assert.match(teksKe(DRIVER), /Lemon Madu 250 ml · 120 Botol \(5 Karton isi 24\)/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM harga WHERE harga = 0').get().n, 0, 'sample bukan riwayat harga jual');
    await chat({ dari: FIKRI, isi: foto('toko maju terima 4 karton, 1 karton ditolak') }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima', isi: 'Diterima 4 karton.', terima: { no_do: sj().no_sj, item: [{ produk: 'lemon madu', qty: 96, alasan: 'DITOLAK' }] } }]], '[SELESAI]');
    await ok(FIKRI);
    const inv = db.prepare('SELECT * FROM invoice').get();
    assert.deepEqual([inv.subtotal, (Date.parse(inv.jatuh_tempo) - Date.parse(inv.tanggal)) / 86400000], [96 * 13000 + 20000, 7]);
    assert.match(inv.no_inv, /^\d{4}\/[A-Z0-9]+-INV\/\d{4}$/);
    assert.match(teksKe(FIKRI), /total Rp1\.268\.000, jatuh tempo \d\d\/\d\d\/\d{4}/);
  });

  it('kirim sebagian: ongkir ikut yang pertama; sample dan ongkir bukan titipan; invoice lama tetap ketemu, yang baru dicetak ulang kalau sudah dicicil', async () => {
    const kirim = require('../erp/pengiriman');
    const { getInvoice } = require('../erp/invoice');
    const p = await kirimPo(ADMIN, po([LEMON, { produk: 'Sample RTD 80 ml', qty: 3 }, { produk: 'Ongkir', harga: 20000 }]));
    db.prepare("UPDATE toko SET jenis = 'KONSINYASI' WHERE id = ?").run(p.toko_id);
    const ctx = { peran: ['OPERATOR'], pengirimNama: 'Ani' };
    const d = await kirim.buatDo(db, p.no_po, { driver: 'Danu', item: [{ produk: 'Lemon Madu 250 ml', qty: 10 }, { produk: 'Sample RTD 80 ml', qty: 3 }] }, ctx, { skipPdf: true });
    assert.deepEqual(d.items.map((it) => [it.produk, it.qty]), [['Lemon Madu 250 ml', 10], ['Sample RTD 80 ml', 3], ['Ongkir', 1]]);
    const { invoice } = await kirim.laporTerima(db, d.pengiriman.no_sj, {}, ctx);
    assert.equal(require('../erp/konsinyasi').sisaTitipanDo(db, d.pengiriman.id), 10);

    const cetak = async () => { const { pdf_inv } = await kirim.ambilDokumenPengiriman(db, invoice.no_inv); return fs.statSync(pdf_inv).mtimeMs; };
    const pertama = await cetak();
    assert.equal(await cetak(), pertama, 'belum ada yang berubah: file yang sama');
    db.prepare('UPDATE invoice SET terbayar = 50000 WHERE id = ?').run(invoice.id);
    const kedua = await cetak();
    assert.ok(kedua > pertama, 'sisa tagihannya berubah: dicetak ulang');

    db.prepare("UPDATE invoice SET no_inv = '2111/TOKOMAJU/INV2026', jatuh_tempo = NULL WHERE id = ?").run(invoice.id);
    assert.equal(getInvoice(db, 'inv 2111/tokomaju/inv2026').id, invoice.id);
    const { pdf_inv } = await kirim.ambilDokumenPengiriman(db, d.pengiriman.no_sj);
    assert.equal(fs.statSync(pdf_inv).mtimeMs, kedua, 'invoice format lama tidak dicetak ulang');
  });

  it('semua barangnya ditolak: ongkirnya tidak ditagih; semuanya sample: tidak ada invoice dan alasannya jelas', async () => {
    const terima = async (item) => { await chat({ dari: FIKRI, isi: foto('sampai') }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima', isi: 'Sampai.', terima: { no_do: db.prepare('SELECT no_sj FROM pengiriman ORDER BY id DESC').get().no_sj, item } }]], '[SELESAI]'); await ok(FIKRI); };
    await kirimPo(ADMIN, po([LEMON, { produk: 'Ongkir', harga: 20000 }]));
    await ok(ADMIN, 'surat jalan');
    await terima([{ produk: 'lemon madu', qty: 0, alasan: 'DITOLAK' }]);
    assert.match(teksKe(FIKRI), /tidak ada barang yang diterima, jadi tidak ada invoice/);

    S.kiriman = [];
    await chat({ dari: ADMIN, teks: 'sample 3 rtd 80 ml ke sinar jaya' }, laporanPo(po([{ produk: 'Sample RTD 80 ml', qty: 3 }], { toko: 'Sinar Jaya Depok' })), '[SELESAI]');
    await ok(ADMIN);
    await ok(ADMIN, 'surat jalan');
    await terima();
    assert.match(teksKe(FIKRI), /semua barangnya gratis, jadi tidak ada invoice/);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice').get().n, 0);
  });

  it('PO dari operator: sales lain boleh melaporkan barangnya diterima, asal ada fotonya', async () => {
    await kirimPo(ADMIN);
    await ok(ADMIN, 'surat jalan');
    await chat({ dari: FIKRI, isi: foto('toko maju udah terima semua') }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima', isi: 'Barang sampai.', terima: { no_do: sj().no_sj } }]], '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /SURAT JALAN YANG MASIH DI JALAN/);
    await ok(FIKRI);
    assert.equal(db.prepare('SELECT subtotal FROM invoice').get().subtotal, 300000);
    assert.equal(pdfKe(FIKRI).length, 1);
  });

  it('driver tanpa foto yang tetap mengirim: laporan sampai, invoice belum terbit dan bilang kenapa', async () => {
    await kirimPo(ADMIN);
    await ok(ADMIN, 'surat jalan');
    await chat({ dari: DRIVER, teks: 'toko maju sampai' }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima', isi: 'Barang sampai.', terima: { no_do: sj().no_sj } }]], '[SELESAI]');
    await ok(DRIVER);
    assert.equal(ke(G.DELIVERY).length, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice').get().n, 0);
    assert.match(teksKe(DRIVER), /Invoice belum terbit/);
  });

  it('alamat yang menyusul dicatat dan ikut di surat jalan yang dikirim ulang', async () => {
    await kirimPo(ADMIN);
    await ok(ADMIN, 'surat jalan');
    await chat({ dari: ADMIN, teks: 'alamatnya Jl Margonda 88' }, [['lengkapi_master_toko', { toko: 'Toko Maju Bekasi', alamat: 'Jl Margonda 88' }]], '[SELESAI]');
    assert.match(teksKe(ADMIN), /Toko Maju Bekasi\*: alamat Jl Margonda 88 sudah dicatat\.[\s\S]*kirim ulang DO\//);
    assert.equal(sj().pdf_sj, null);
    await chat({ dari: ADMIN, teks: 'kirim ulang' }, [['kirim_ulang_dokumen', { no_inv: sj().no_sj }]], '[SELESAI]');
    assert.ok(fs.existsSync(sj().pdf_sj));
  });

  it('surat jalan tulis tangan tetap laporan biasa; nomor yang tidak dikenal ditolak dari data dokumen', async () => {
    await chat({ dari: DRIVER, isi: foto('SJ 001068 sampai') }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'SJ 001068', isi: 'SJ 001068 sampai.', terima: { no_do: '001068' } }]], [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'SJ 001068', isi: 'SJ 001068 sampai.' }]], '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /tidak ada di sistem/);
    await ok(DRIVER);
    assert.equal(ke(G.DELIVERY).length, 1);
    assert.doesNotMatch(teksKe(DRIVER), /invoice/i);
  });

  it('PO yang sudah punya surat jalan tidak ikut berubah atau batal diam-diam', async () => {
    await kirimPo(ADMIN);
    await ok(ADMIN, 'surat jalan');
    await chat({ dari: ADMIN, teks: 'jadi 30' }, [['ubah_laporan', { id: idLap(), isi: '1. Lemon Madu 250 ml: 30 botol', po: po([{ ...LEMON, qty: 30 }]) }]], '[SELESAI]');
    await ok(ADMIN);
    assert.equal(satuPo().items[0].qty, 24);
    assert.match(teksKe(ADMIN), /sudah punya surat jalan, jadi isinya di sistem tidak ikut berubah/);
    await chat({ dari: ADMIN, teks: 'tarik' }, [['tarik_laporan', { id: idLap() }]], '[SELESAI]');
    assert.equal(satuPo().status, 'DIKIRIM');
  });

  it('dua PO menunggu: "ok" berlaku untuk kartu yang dibalas, dan surat jalan untuk PO yang terakhir dibahas', async () => {
    await kirimPo();
    const kartu = ke(ADMIN).at(-1);
    await chat({ dari: FIKRI, teks: 'PO toko sinar jaya 12 lemon madu 250 @12500' }, laporanPo(po([{ ...LEMON, qty: 12 }], { toko: 'Sinar Jaya Depok' })), '[SELESAI]');
    await ok(FIKRI);
    await chat({ dari: ADMIN, teks: 'ok', balas: kutip(kartu) });
    assert.deepEqual(semuaPo().map((p) => p.status), ['DISETUJUI', 'MENUNGGU_APPROVAL']);
    assert.match(teksKe(ADMIN), /Masih menunggu konfirmasi: .*Sinar Jaya/);
    await ok(ADMIN, 'surat jalan');
    assert.deepEqual(semuaPo().map((p) => p.status), ['DIKIRIM', 'MENUNGGU_APPROVAL']);
  });
});

describe('Jumlah diterima beda dengan surat jalan', () => {
  const inv = () => db.prepare('SELECT * FROM invoice').all();
  const dikirim = async () => { await kirimPo(); await ok(ADMIN, 'surat jalan'); S.kiriman = []; return sj().no_sj; };
  const sampai = (no_do, item, teks) => chat({ dari: DRIVER, isi: foto(teks) }, [['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Diterima', isi: teks, terima: { no_do, item } }]], '[SELESAI]');

  it('alasannya disebut: ikut di pratinjau, kabar operator, dan riwayat PO', async () => {
    const no_sj = await dikirim();
    await sampai(no_sj, [{ produk: 'lemon madu', qty: 22, alasan: 'PECAH', ket: '2 botol pecah di jalan' }], 'toko maju terima 22 dari 24, 2 pecah');
    assert.match(teksKe(DRIVER), /22 Botol \(dikirim 24[^\n]*pecah/);
    assert.doesNotMatch(teksKe(DRIVER), /kenapa/i);
    S.kiriman = [];
    await ok(DRIVER);
    assert.equal(inv()[0].subtotal, 22 * 12500);
    assert.match(teksKe(ADMIN), /Tidak diterima: Lemon Madu 250 ml 2 \(pecah atau rusak, 2 botol pecah di jalan\)/);
    assert.equal(satuPo().items[0].sisa, 2, 'sisanya masih bisa dikirim');
  });

  it('alasannya tidak disebut: ditanya tapi tidak menahan, dan bisa menyusul', async () => {
    const no_sj = await dikirim();
    await sampai(no_sj, [{ produk: 'lemon madu', qty: 22 }], 'toko maju terima 22 dari 24');
    assert.match(teksKe(DRIVER), /kenapa/i);
    await ok(DRIVER);
    assert.equal(inv().length, 1);
    await chat({ dari: DRIVER, teks: 'ditolak, labelnya sobek' }, [['ubah_laporan', { id: idLap(), isi: 'Terima 22, 2 ditolak karena label sobek', terima: { no_do: no_sj, item: [{ produk: 'lemon madu', qty: 22, alasan: 'DITOLAK', ket: 'labelnya sobek' }] } }]], '[SELESAI]');
    await ok(DRIVER);
    assert.match(teksKe(DRIVER), /Alasan selisih .* sudah dicatat/);
    const it = db.prepare('SELECT alasan_selisih, ket_selisih FROM pengiriman_item').get();
    assert.deepEqual([it.alasan_selisih, it.ket_selisih], ['DITOLAK', 'labelnya sobek']);
    assert.equal(inv().length, 1);
  });

  it('diterima lebih: diperingatkan dulu, lalu invoice mengikuti yang diterima', async () => {
    const no_sj = await dikirim();
    await sampai(no_sj, [{ produk: 'lemon madu', qty: 25 }], 'toko maju terima 25');
    assert.match(teksKe(DRIVER), /25 Botol[\s\S]*⚠️[\s\S]*lebih/i);
    S.kiriman = [];
    await ok(DRIVER);
    assert.equal(inv()[0].subtotal, 25 * 12500);
    assert.match(teksKe(ADMIN), /Lebih dari surat jalan: Lemon Madu 250 ml 1/);
  });
});

describe('Memilih driver', () => {
  const BUDI = '6289999999991';
  const pilihan = /Siapa yang antar\?\* Balas angka atau namanya.*\n1\. Budi Santoso\n2\. Danu/;
  beforeEach(() => aturPengguna(db, { nomor: BUDI, nama: 'Budi Santoso', tambah_peran: ['DRIVER'] }));

  it('pilihannya muncul begitu PO dikonfirmasi; balas angka, dan hanya driver itu yang dikabari', async () => {
    await kirimPo(ADMIN);
    assert.match(teksKe(ADMIN), pilihan);
    await ok(ADMIN, '2');
    assert.equal(sj().driver_nomor, DRIVER);
    assert.match(teksKe(DRIVER), /ANTAR BARANG/);
    assert.equal(ke(BUDI).length, 0, 'driver lain tidak dikabari');
    assert.equal(ke(ADMIN).filter((k) => /ANTAR BARANG/.test(k.isi.text || '')).length, 0);
  });

  it('"surat jalan" tanpa driver: PO sales terkonfirmasi, surat jalan menunggu pilihan; balas nama juga bisa', async () => {
    await kirimPo();
    await ok(ADMIN, 'surat jalan');
    assert.equal(satuPo().status, 'DISETUJUI');
    assert.equal(sj(), undefined);
    assert.match(teksKe(ADMIN), pilihan);
    await ok(ADMIN, 'budi aja ya');
    assert.equal(sj().driver_nomor, BUDI);
    assert.equal(ke(DRIVER).length, 0);
  });

  it('kirim sebagian lewat model: jumlahnya tetap diingat sampai driver dipilih', async () => {
    const p = await kirimPo(ADMIN);
    await chat({ dari: ADMIN, teks: 'surat jalannya 10 dulu' }, [['buat_do', { no_po: p.no_po, item: [{ produk: 'Lemon Madu 250 ml', qty: 10 }] }]], '[SELESAI]');
    assert.match(hasilTool(), /Surat jalan BELUM dibuat/);
    assert.equal(sj(), undefined);
    await ok(ADMIN, '1');
    assert.equal(db.prepare('SELECT qty FROM pengiriman_item').get().qty, 10);
    assert.equal(sj().driver_nomor, BUDI);
  });

  it('driver sudah disebut di PO: tidak ditanya lagi', async () => {
    await kirimPo(ADMIN, po([LEMON], { driver: 'danu' }));
    assert.match(teksKe(ADMIN), /Driver: Danu[\s\S]*Driver: \*Danu\*\. Balas \*surat jalan\*/);
    await ok(ADMIN, 'surat jalan');
    assert.equal(sj().driver_nomor, DRIVER);
  });

  it('nama driver tidak dikenal, atau belum ada driver sama sekali: surat jalan tidak dibuat', async () => {
    const p = await kirimPo(ADMIN, po([LEMON], { driver: 'Joko' }));
    assert.match(teksKe(ADMIN), /Driver "Joko" belum bisa kupastikan/);
    await chat({ dari: ADMIN, teks: 'surat jalan pakai joko' }, [['buat_do', { no_po: p.no_po, driver: 'Joko' }]], '[SELESAI]');
    assert.match(teksKe(ADMIN), /Driver "Joko" tidak ketemu\.\n\n🚚 \*Siapa yang antar/);
    db.prepare("DELETE FROM pengguna_peran WHERE peran = 'DRIVER'").run();
    await ok(ADMIN, 'surat jalan');
    assert.match(teksKe(ADMIN), /Belum ada driver terdaftar/);
    assert.equal(sj(), undefined);
  });

  it('angka atau nama yang bukan pilihan tidak ditebak', () => {
    const d = [{ nama: 'Budi Santoso', nomor: '1' }, { nama: 'Budi Hartono', nomor: '2' }, { nama: 'Danu', nomor: '3' }];
    assert.equal(pilihDriver('driver danu dong', d).nomor, '3');
    assert.equal(pilihDriver('no 2', d).nomor, '2');
    for (const x of ['4', '0', 'budi', 'siapa aja', 'danu lagi libur', '']) assert.equal(pilihDriver(x, d), null, x);
  });
});

describe('DOKUMEN_ERP=off', () => {
  it('kembali seperti sebelumnya: laporan saja, tanpa tool dan aturan dokumen', async () => {
    process.env.DOKUMEN_ERP = 'off';
    await chat({ dari: ADMIN, teks: 'PO toko maju 24 lemon madu' }, laporanPo(po([LEMON])), '[SELESAI]');
    const minta = S.permintaan[0];
    assert.ok(!minta.tools.some((t) => ['buat_do', 'setujui_pesanan'].includes(t.function.name)));
    assert.ok(!JSON.stringify(minta.tools).includes('Harga jual PER SATUAN'));
    assert.match(minta.messages[0].content, /JANGAN PERNAH menanyakan atau mempermasalahkan harga/);
    await ok(ADMIN);
    assert.equal(ke(G.PO).length, 1);
    assert.equal(semuaPo().length, 0);
    assert.doesNotMatch(teksKe(ADMIN), /surat jalan/i);
  });
  it('menyala: aturan harga berganti, daftar toko ikut di prompt', async () => {
    await kirimPo();
    await chat({ dari: ADMIN, teks: 'halo' }, 'Halo!');
    const p = S.permintaan.at(-1).messages[0].content;
    assert.match(p, /harga jual PER SATUAN[\s\S]*Toko yang sudah tercatat: Toko Maju Bekasi/);
    assert.doesNotMatch(p, /JANGAN PERNAH menanyakan atau mempermasalahkan harga|belum bisa membuat dokumen/);
    assert.ok(index._komunikasi.dokumen);
  });
});
