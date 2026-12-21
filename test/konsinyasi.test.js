const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { buatEksekutorErp } = require('../erp/tools');
const { normalNomor } = require('../erp/pengguna');
const kons = require('../erp/konsinyasi');
const kartuLib = require('../erp/kartu');
const pengingat = require('../erp/pengingat');
const sheetsKons = require('../erp/sheets-konsinyasi');
const notif = require('../erp/notif');
const { tutupBrowser } = require('../erp/dokumen');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

const OWNER = '628000000001';
const ANI = '628111000001'; // operator
const BUDI = '628111000002'; // keuangan
const FIKRI = '628111000003'; // sales
const AROB = '628111000005'; // sales lain
const JOKO = '628111000006'; // driver

// PM Raden Sanim 3 = toko KONSINYASI di data contoh; lemon madu 250 = 15.750/botol.
const TOKO = 'pm raden sanim 3';

describe('Tahap 5: konsinyasi dan retur', () => {
  let tmpDir;
  let db;
  let eks;
  let terkirim;
  let nomorPesan = 0;
  let konsBerubah = 0;
  const envAwal = {};

  const ctx = (nomor, nama, extra = {}) => ({
    chatKey: `chat-${nomor}`,
    chatJid: `${nomor}@s.whatsapp.net`,
    pengirimJid: `${nomor}@s.whatsapp.net`,
    pengirimNama: nama,
    isOwner: nomor === OWNER,
    refDate: new Date('2026-11-23T02:00:00.000Z'),
    skipPdf: true,
    ...extra,
  });
  const keNomor = (nomor) => terkirim.filter((m) => m.nomor === nomor);
  const reset = () => {
    terkirim = [];
  };

  /** PO Fikri ke toko konsinyasi -> approve -> DO -> diterima. Mengembalikan hasil lapor_terima. */
  async function kirimTitipan(qty, harga) {
    const item = { produk: 'lemon madu 250', qty };
    if (harga) item.harga = harga;
    const d = await eks.buat_draft_po({ toko: TOKO, tanggal: '23 nov', item: [item] }, ctx(FIKRI, 'Fikri'));
    assert.equal(d.ok, true, d.pesan);
    const k = await eks.konfirmasi_draft({}, ctx(FIKRI, 'Fikri'));
    assert.equal(k.ok, true, k.pesan);
    assert.equal((await eks.setujui_pesanan({ no_po: k.pesanan.no_po }, ctx(ANI, 'Ani'))).ok, true);
    const o = await eks.buat_do({ no_po: k.pesanan.no_po }, ctx(ANI, 'Ani'));
    assert.equal(o.ok, true, o.pesan);
    reset();
    const t = await eks.lapor_terima({ no_do: o.pengiriman.no_sj }, ctx(ANI, 'Ani'));
    assert.equal(t.ok, true, t.pesan);
    return t;
  }

  before(async () => {
    for (const k of ['OWNER_JID', 'ERP_USERS']) envAwal[k] = process.env[k];
    process.env.OWNER_JID = OWNER;
    process.env.ERP_USERS = '';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-kons-'));
    db = new Database(path.join(tmpDir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);
    await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });

    reset();
    notif.setPengirim(async (jid, teks) => {
      const id = `MSG${++nomorPesan}`;
      terkirim.push({ jid, nomor: normalNomor(jid), teks, id });
      return { key: { id } };
    });
    notif.setPengirimFile(async (jid, file) => {
      const id = `FILE${++nomorPesan}`;
      terkirim.push({ jid, nomor: normalNomor(jid), file, id });
      return { key: { id } };
    });
    eks = buatEksekutorErp({
      db,
      dirDokumen: path.join(tmpDir, 'dok'),
      onErpWrite: () => {},
      onPesananBerubah: () => {},
      onTagihanBerubah: () => {},
      onKonsinyasiBerubah: () => {
        konsBerubah++;
      },
    });

    const owner = ctx(OWNER, 'Owner');
    for (const [nomor, nama, peran, kode] of [
      [ANI, 'Ani', ['OPERATOR']],
      [BUDI, 'Budi', ['KEUANGAN']],
      [FIKRI, 'Fikri', ['SALES'], 'FR'],
      [AROB, 'Arob', ['SALES'], 'AR'],
      [JOKO, 'Joko', ['DRIVER']],
    ]) {
      const r = await eks.atur_pengguna({ nomor, nama, tambah_peran: peran, kode_sales: kode }, owner);
      assert.equal(r.ok, true, r.pesan);
    }
  });

  after(async () => {
    await tutupBrowser();
    notif.setPengirim(null);
    notif.setPengirimFile(null);
    pengingat.hentikanPengingat();
    for (const [k, v] of Object.entries(envAwal)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('periode laporan terbaca dari teks', () => {
    const nov23 = new Date('2026-11-23T02:00:00.000Z');
    const des5 = new Date('2026-12-05T02:00:00.000Z');
    assert.equal(kons.parsePeriode('november', nov23), '2026-11');
    assert.equal(kons.parsePeriode('Des 2025', nov23), '2025-12');
    assert.equal(kons.parsePeriode('desember', nov23), '2025-12', 'bulan depan tanpa tahun = tahun lalu');
    assert.equal(kons.parsePeriode('2026-10', nov23), '2026-10');
    assert.equal(kons.parsePeriode('10/2026', nov23), '2026-10');
    assert.equal(kons.parsePeriode('bulan lalu', des5), '2026-11');
    assert.equal(kons.parsePeriode('', des5), '2026-11', 'awal bulan = bulan lalu');
    assert.equal(kons.parsePeriode('', nov23), '2026-11');
    assert.equal(kons.parsePeriode('kapan-kapan', nov23), null);
    assert.deepEqual(pengingat.bacaJadwalBulanan('1 09:00'), { tgl: 1, jam: 9, menit: 0 });
    assert.equal(pengingat.bacaJadwalBulanan('off'), null);
    assert.throws(() => pengingat.bacaJadwalBulanan('31 09:00'));
  });

  let doPertama;
  let invPertama;
  it('barang diterima toko konsinyasi: invoice langsung terbit, barangnya titipan', async () => {
    const t = await kirimTitipan(20);
    doPertama = t.pengiriman.no_sj;
    invPertama = t.invoice;
    assert.ok(t.invoice, 'invoice tetap terbit saat terima');
    assert.equal(t.invoice.subtotal, 20 * 15750);
    assert.equal(t.invoice.jenis, 'KONSINYASI');
    assert.equal(t.konsinyasi, true);
    assert.equal(t.pengiriman.konsinyasi, 1);
    assert.match(t.kartu, /titipan/);
    assert.equal(t.pesanan.status, 'SELESAI');
    assert.match(keNomor(BUDI)[0].teks, /INVOICE TERBIT/);
    assert.match(keNomor(BUDI)[0].teks, /titipan sisa 20/);
    assert.match(keNomor(FIKRI).find((m) => m.teks).teks, /Tukar faktur setelah titipan DO ini habis/);
    assert.ok(konsBerubah > 0);

    const lihat = await eks.titipan_konsinyasi({ toko: TOKO }, ctx(FIKRI, 'Fikri'));
    assert.match(lihat.kartu, /sisa 20/);
    const lain = await eks.titipan_konsinyasi({}, ctx(AROB, 'Arob'));
    assert.match(lain.kartu, /Tidak ada titipan/, 'sales lain tidak melihat toko Fikri');

    const tf = await eks.ajukan_tukar_faktur({ no_inv: [invPertama.no_inv] }, ctx(FIKRI, 'Fikri'));
    assert.equal(tf.ok, false, 'tukar faktur konsinyasi ditolak sebelum titipan habis');
    assert.match(tf.pesan, /titipan .* masih 20 botol/);
  });

  let laporan;
  let invKedua;
  it('laporan penjualan tidak membuat invoice; rusak jadi retur yang memotong invoice DO asalnya', async () => {
    invKedua = (await kirimTitipan(10, 16000)).invoice;
    reset();
    const nInvoice = db.prepare('SELECT COUNT(*) AS c FROM invoice').get().c;
    const r = await eks.lapor_konsinyasi(
      { toko: TOKO, periode: 'november', item: [{ produk: 'lemon madu 250', terjual: 25, rusak: 2 }] },
      ctx(FIKRI, 'Fikri')
    );
    assert.equal(r.ok, true, r.pesan);
    laporan = r.laporan;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM invoice').get().c, nInvoice, 'tidak ada invoice baru');
    assert.equal(laporan.periode, '2026-11');
    assert.match(laporan.no_lap, /^KNS\/PMRS3\/202611$/);
    // terjual 25 = 20 dari DO pertama + 5 dari DO kedua; rusak 2 dari DO kedua
    assert.equal(r.retur.items[0].qty, 2);
    assert.deepEqual(r.potongan.map((p) => [p.no_inv, p.retur, p.tagihan]), [[invKedua.no_inv, 2 * 16000, 10 * 16000 - 2 * 16000]]);
    assert.deepEqual(r.do_habis.map((h) => h.no_sj), [doPertama]);
    assert.deepEqual(r.siap_tukar_faktur.map((iv) => iv.no_inv), [invPertama.no_inv]);
    assert.match(r.kartu, /siap tukar faktur/);
    assert.match(r.kartu, /Sisa titipan: .*3/);

    const keu = keNomor(BUDI).find((m) => /Laporan konsinyasi/.test(m.teks || ''));
    assert.match(keu.teks, /dipotong retur/);
    assert.match(keu.teks, /siap tukar faktur/);
    const kartuDriver = keNomor(JOKO).find((m) => m.teks && /RETUR RUSAK/.test(m.teks));
    assert.ok(kartuDriver, 'driver dapat kartu retur');
    assert.match(kartuDriver.teks, /Memotong invoice/);

    const iv2 = db.prepare('SELECT retur, status_bayar FROM invoice WHERE id = ?').get(invKedua.id);
    assert.equal(iv2.retur, 32000);
    const tagihan = await eks.daftar_tagihan({}, ctx(FIKRI, 'Fikri'));
    assert.match(tagihan.kartu, /dipotong retur 32\.000/);
    assert.match(tagihan.kartu, /titipan habis: siap tukar faktur/);

    const tf = await eks.ajukan_tukar_faktur({ no_inv: [invPertama.no_inv] }, ctx(FIKRI, 'Fikri'));
    assert.equal(tf.ok, true, tf.pesan);
  });

  it('laporan dobel, angka tidak cocok, dan sales lain ditolak', async () => {
    const dobel = await eks.lapor_konsinyasi({ toko: TOKO, periode: 'november', item: [{ produk: 'lemon madu 250', terjual: 1 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(dobel.ok, false);
    assert.equal(dobel.sudah_ada, true);

    const lebih = await eks.lapor_konsinyasi({ toko: TOKO, periode: 'november', tambahan: true, item: [{ produk: 'lemon madu 250', terjual: 4 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(lebih.ok, false);
    assert.match(lebih.pesan, /titipan 3/);

    const kosong = await eks.lapor_konsinyasi({ toko: TOKO, periode: 'november', tambahan: true, item: [{ produk: 'lemon madu 250' }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(kosong.ok, false);
    assert.match(kosong.pesan, /terjual berapa atau sisa/);

    const arob = await eks.lapor_konsinyasi({ toko: TOKO, item: [{ produk: 'lemon madu 250', terjual: 1 }] }, ctx(AROB, 'Arob'));
    assert.equal(arob.ok, false);
    assert.equal(arob.ditolak, true);

    const bukanKons = await eks.lapor_konsinyasi({ toko: 'gelael mt haryono', item: [{ produk: 'lemon madu 500', terjual: 1 }] }, ctx(ANI, 'Ani'));
    assert.equal(bukanKons.ok, false);
  });

  it('balas kartu retur: driver lapor sudah diterima gudang (rusak tidak menambah stok)', async () => {
    const kartu = keNomor(JOKO).find((m) => m.teks && /RETUR RUSAK/.test(m.teks));
    const refs = kartuLib.cariKartu(db, [kartu.id]);
    assert.deepEqual(refs, [{ jenis: 'RETUR', id: laporan.retur.id }]);
    assert.match(kartuLib.ringkasKartu(db, refs)[0], /RTR\/.*potong/);

    const stokSebelum = db.prepare("SELECT COUNT(*) AS c FROM stok_masuk WHERE sumber = 'RETUR'").get().c;
    const r = await eks.terima_retur({ no_retur: laporan.retur.no_retur }, ctx(JOKO, 'Joko'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.retur.status, 'DITERIMA');
    assert.match(r.kartu, /tidak menambah stok/);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM stok_masuk WHERE sumber = 'RETUR'").get().c, stokSebelum);
    const lagi = await eks.terima_retur({ no_retur: laporan.retur.no_retur }, ctx(JOKO, 'Joko'));
    assert.equal(lagi.ok, false);
  });

  it('retur barang layak: memotong invoice, kwitansi lama batal, masuk stok gudang setelah diterima', async () => {
    const kw = await eks.buat_kwitansi({ no_inv: [invKedua.no_inv] }, ctx(BUDI, 'Budi'));
    assert.equal(kw.ok, true, kw.pesan);
    assert.equal(kw.kwitansi[0].kwitansi.jumlah, 128000, 'kwitansi pakai nilai setelah retur');

    reset();
    const r = await eks.catat_retur({ toko: TOKO, item: [{ produk: 'lemon madu 250', qty: 1, kondisi: 'LAYAK' }], alasan: 'ditarik, tidak laku' }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.retur.status, 'DICATAT');
    assert.deepEqual(r.invoice.map((iv) => [iv.no_inv, iv.tagihan]), [[invKedua.no_inv, 112000]]);
    assert.equal(r.invoice[0].kwitansi_batal.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM kwitansi WHERE invoice_id = ? AND status = 'AKTIF'").get(invKedua.id).c, 0);
    assert.match(keNomor(BUDI)[0].teks, /memotong invoice/);
    const terlalu = await eks.catat_retur({ toko: TOKO, item: [{ produk: 'lemon madu 250', qty: 5 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(terlalu.ok, false, 'sisa titipan tinggal 2');

    const t = await eks.terima_retur({ no_retur: r.retur.no_retur, gudang: 'depok' }, ctx(JOKO, 'Joko'));
    assert.equal(t.ok, true, t.pesan);
    const masuk = db.prepare("SELECT gudang, qty FROM stok_masuk WHERE sumber = 'RETUR' ORDER BY id DESC LIMIT 1").get();
    assert.deepEqual({ ...masuk }, { gudang: 'DEPOK', qty: 1 });
    const daftar = await eks.daftar_retur({}, ctx(ANI, 'Ani'));
    assert.equal(daftar.jumlah, 2);
  });

  it('retur salah catat dibatalkan: potongan invoice kembali', async () => {
    const r = await eks.catat_retur({ toko: TOKO, item: [{ produk: 'lemon madu 250', qty: 1 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.invoice[0].tagihan, 96000);
    const b = await eks.batalkan_retur({ no_retur: r.retur.no_retur, alasan: 'salah toko' }, ctx(FIKRI, 'Fikri'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(db.prepare('SELECT subtotal - retur AS t FROM invoice WHERE id = ?').get(invKedua.id).t, 112000);
  });

  it('pembayaran invoice konsinyasi, dan DO yang titipannya sudah terjual/diretur tidak bisa dibatalkan', async () => {
    reset();
    const b = await eks.catat_pembayaran({ jumlah: 315000, invoice: [{ no_inv: invPertama.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(db.prepare('SELECT status_bayar FROM invoice WHERE id = ?').get(invPertama.id).status_bayar, 'LUNAS');
    assert.ok(keNomor(FIKRI).find((m) => m.teks && /lunas/.test(m.teks)));

    const satu = await eks.batalkan_pengiriman({ no_inv: doPertama }, ctx(ANI, 'Ani'));
    assert.equal(satu.ok, false);
    const dua = await eks.batalkan_pengiriman({ no_inv: invKedua.no_inv }, ctx(ANI, 'Ani'));
    assert.equal(dua.ok, false);
    assert.match(dua.pesan, /sudah ada yang diretur/);

    // invoice kedua dibayar sebesar tagihan setelah retur -> lunas
    const b2 = await eks.catat_pembayaran({ jumlah: 112000, invoice: [{ no_inv: invKedua.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(b2.ok, true, b2.pesan);
    assert.equal(db.prepare('SELECT status_bayar FROM invoice WHERE id = ?').get(invKedua.id).status_bayar, 'LUNAS');
  });

  it('laporan tambahan dari sisa di rak menghabiskan titipan, lalu dibatalkan: titipan kembali', async () => {
    const r = await eks.lapor_konsinyasi({ toko: TOKO, periode: 'november', tambahan: true, item: [{ produk: 'lemon madu 250', sisa: 0 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.laporan.items[0].terjual, 2);
    assert.match(r.laporan.no_lap, /-2$/);
    assert.deepEqual(r.siap_tukar_faktur.map((iv) => iv.no_inv), [invKedua.no_inv]);
    assert.match(r.kartu, /sudah habis/);

    const sales = await eks.batalkan_laporan_konsinyasi({ no: r.laporan.no_lap }, ctx(FIKRI, 'Fikri'));
    assert.equal(sales.ok, false, 'sales tidak boleh membatalkan');
    const b = await eks.batalkan_laporan_konsinyasi({ no: r.laporan.no_lap, alasan: 'salah hitung' }, ctx(ANI, 'Ani'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(kons.sisaTitipanDo(db, invKedua.pengiriman_id), 2);
  });

  it('pengingat konsinyasi bulanan: sales untuk tokonya, operator & keuangan ringkasan, tidak dobel', async () => {
    const jan1 = new Date('2027-01-01T02:00:00.000Z'); // periode Desember 2026 belum dilaporkan
    const { periode, pesan } = pengingat.susunPengingatKonsinyasi(db, jan1);
    assert.equal(periode, '2026-12');
    const keFikri = pesan.find((p) => p.nomor === FIKRI);
    assert.match(keFikri.teks, /LAPORAN KONSINYASI DESEMBER 2026/);
    assert.match(keFikri.teks, /PM RADEN SANIM 3/i);
    assert.ok(pesan.find((p) => p.nomor === ANI && p.peran === 'OPERATOR'));
    assert.ok(pesan.find((p) => p.nomor === BUDI));
    assert.ok(!pesan.find((p) => p.nomor === AROB));

    // November sudah dilaporkan -> toko itu tidak diingatkan
    const des1 = pengingat.susunPengingatKonsinyasi(db, new Date('2026-12-01T02:00:00.000Z'));
    assert.ok(!des1.pesan.find((p) => p.nomor === FIKRI));

    reset();
    const r1 = await pengingat.kirimPengingatKonsinyasi(db, { refDate: jan1 });
    const r2 = await pengingat.kirimPengingatKonsinyasi(db, { refDate: jan1 });
    assert.ok(r1.terkirim.length >= 3);
    assert.equal(r2.terkirim.length, 0);

    const pra = await eks.kirim_pengingat_tagihan({ jenis: 'KONSINYASI' }, ctx(ANI, 'Ani', { refDate: jan1 }));
    assert.equal(pra.pratinjau, true);
    assert.equal(pra.periode, 'Desember 2026');
  });

  it('tab Sheets TITIPAN dan RETUR', () => {
    const titipan = sheetsKons.barisTitipan(db);
    const baris = titipan.find((r) => /RADEN SANIM 3/i.test(r[0]));
    assert.equal(baris[sheetsKons.HEADER_TITIPAN.indexOf('Sisa Titipan')], 2);
    assert.equal(baris[sheetsKons.HEADER_TITIPAN.indexOf('Diterima')], 30);
    const retur = sheetsKons.barisRetur(db);
    assert.equal(retur.length, 3);
    assert.equal(retur[0].length, sheetsKons.HEADER_RETUR.length);
    assert.ok(retur.some((r) => r[sheetsKons.HEADER_RETUR.indexOf('Potong Invoice')] === invKedua.no_inv));
  });
});
