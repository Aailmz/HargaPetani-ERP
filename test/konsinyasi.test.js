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

  it('migrasi: invoice lama (pengiriman_id NOT NULL) dilonggarkan tanpa kehilangan data', () => {
    const lama = new Database(':memory:');
    lama.pragma('foreign_keys = ON');
    lama.exec(`
      CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE invoice (id INTEGER PRIMARY KEY AUTOINCREMENT, no_inv TEXT NOT NULL UNIQUE, pengiriman_id INTEGER NOT NULL, pesanan_id INTEGER,
        toko_id INTEGER NOT NULL, tanggal TEXT NOT NULL, subtotal INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'TERBIT',
        tukar_faktur TEXT NOT NULL DEFAULT 'BELUM', tf_tanggal TEXT, tf_diajukan_nomor TEXT, tf_diajukan_nama TEXT, tf_diajukan_at TEXT,
        tf_dikonfirmasi_nama TEXT, tf_dikonfirmasi_at TEXT, tf_catatan TEXT, tf_foto TEXT, pdf TEXT, dibuat_oleh_nama TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      INSERT INTO invoice (no_inv, pengiriman_id, toko_id, tanggal, subtotal) VALUES ('0111/X/INV2026', 7, 1, '2026-11-01', 1000);
    `);
    schema.init(lama);
    const kol = lama.prepare('PRAGMA table_info(invoice)').all();
    assert.equal(kol.find((c) => c.name === 'pengiriman_id').notnull, 0);
    assert.ok(kol.find((c) => c.name === 'jenis'));
    const iv = lama.prepare('SELECT * FROM invoice').get();
    assert.equal(iv.no_inv, '0111/X/INV2026');
    assert.equal(iv.pengiriman_id, 7);
    assert.equal(iv.jenis, 'PENGIRIMAN');
    assert.equal(lama.pragma('foreign_keys', { simple: true }), 1);
    schema.init(lama); // aman dijalankan ulang
    lama.close();
  });

  let doPertama;
  it('barang diterima toko konsinyasi jadi titipan, tanpa invoice', async () => {
    const t = await kirimTitipan(20);
    doPertama = t.pengiriman.no_sj;
    assert.equal(t.invoice, null);
    assert.equal(t.konsinyasi, true);
    assert.equal(t.pengiriman.konsinyasi, 1);
    assert.match(t.kartu, /titipan/);
    assert.equal(t.pesanan.status, 'SELESAI');
    assert.equal(keNomor(BUDI).length, 0, 'keuangan belum perlu tahu (tidak ada invoice)');
    assert.match(keNomor(FIKRI)[0].teks, /titipan konsinyasi/);
    assert.ok(konsBerubah > 0);

    const lihat = await eks.titipan_konsinyasi({ toko: TOKO }, ctx(FIKRI, 'Fikri'));
    assert.equal(lihat.ok, true);
    assert.match(lihat.kartu, /sisa 20/);
    const lain = await eks.titipan_konsinyasi({}, ctx(AROB, 'Arob'));
    assert.match(lain.kartu, /Tidak ada titipan/, 'sales lain tidak melihat toko Fikri');
  });

  let laporan;
  it('laporan penjualan: invoice dari yang terjual (harga FIFO per DO), rusak jadi retur', async () => {
    await kirimTitipan(10, 16000);
    reset();
    const r = await eks.lapor_konsinyasi(
      { toko: TOKO, periode: 'november', item: [{ produk: 'lemon madu 250', terjual: 25, rusak: 2 }] },
      ctx(FIKRI, 'Fikri')
    );
    assert.equal(r.ok, true, r.pesan);
    laporan = r.laporan;
    assert.equal(laporan.periode, '2026-11');
    assert.match(laporan.no_lap, /^KNS\/PMRS3\/202611$/);
    // 20 dari DO pertama (15.750) + 5 dari DO kedua (16.000)
    assert.equal(r.invoice.subtotal, 20 * 15750 + 5 * 16000);
    const items = db.prepare('SELECT qty, harga FROM invoice_item WHERE invoice_id = ? ORDER BY harga').all(r.invoice.id);
    assert.deepEqual(items.map((i) => [i.qty, i.harga]), [[20, 15750], [5, 16000]]);
    assert.deepEqual(r.do_habis, [doPertama]);
    assert.match(r.kartu, /Sisa titipan: .*3/);
    assert.equal(r.retur.items[0].qty, 2);
    assert.equal(r.retur.status, 'DICATAT');

    const iv = db.prepare('SELECT * FROM invoice WHERE id = ?').get(r.invoice.id);
    assert.equal(iv.jenis, 'KONSINYASI');
    assert.equal(iv.pengiriman_id, null);
    assert.equal(iv.sales_nomor, FIKRI);

    const kartuKeu = keNomor(BUDI).find((m) => m.teks);
    assert.match(kartuKeu.teks, /INVOICE KONSINYASI TERBIT/);
    assert.match(kartuKeu.teks, /Konsinyasi November 2026/);
    const kartuDriver = keNomor(JOKO).find((m) => m.teks && /RETUR RUSAK/.test(m.teks));
    assert.ok(kartuDriver, 'driver dapat kartu retur');
    assert.match(kartuDriver.teks, /sudah diterima/);

    // tagihan sales memuat invoice konsinyasi (pemilik dari invoice, bukan PO)
    const tagihan = await eks.daftar_tagihan({}, ctx(FIKRI, 'Fikri'));
    assert.match(tagihan.kartu, new RegExp(r.invoice.no_inv.replace(/\//g, '\\/')));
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
    assert.match(kartuLib.ringkasKartu(db, refs)[0], /RTR\//);

    const stokSebelum = db.prepare("SELECT COUNT(*) AS c FROM stok_masuk WHERE sumber = 'RETUR'").get().c;
    const r = await eks.terima_retur({ no_retur: laporan.retur.no_retur }, ctx(JOKO, 'Joko'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.retur.status, 'DITERIMA');
    assert.match(r.kartu, /tidak menambah stok/);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM stok_masuk WHERE sumber = 'RETUR'").get().c, stokSebelum);
    const lagi = await eks.terima_retur({ no_retur: laporan.retur.no_retur }, ctx(JOKO, 'Joko'));
    assert.equal(lagi.ok, false);
  });

  it('retur barang layak dari sales masuk stok gudang setelah diterima', async () => {
    const r = await eks.catat_retur({ toko: TOKO, item: [{ produk: 'lemon madu 250', qty: 1, kondisi: 'LAYAK' }], alasan: 'ditarik, tidak laku' }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.retur.status, 'DICATAT');
    const terlalu = await eks.catat_retur({ toko: TOKO, item: [{ produk: 'lemon madu 250', qty: 5 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(terlalu.ok, false, 'sisa titipan tinggal 2');

    const t = await eks.terima_retur({ no_retur: r.retur.no_retur, gudang: 'depok' }, ctx(JOKO, 'Joko'));
    assert.equal(t.ok, true, t.pesan);
    const masuk = db.prepare("SELECT gudang, qty FROM stok_masuk WHERE sumber = 'RETUR' ORDER BY id DESC LIMIT 1").get();
    assert.deepEqual({ ...masuk }, { gudang: 'DEPOK', qty: 1 });

    const daftar = await eks.daftar_retur({}, ctx(ANI, 'Ani'));
    assert.equal(daftar.jumlah, 2);
    const titipan = kons.batchTitipan(db, kons.getRetur(db, r.retur.id).toko_id);
    assert.equal([...titipan.perProduk.values()][0].sisa, 2);
  });

  it('pembayaran invoice konsinyasi mengabari sales pemiliknya', async () => {
    reset();
    const b = await eks.catat_pembayaran({ jumlah: 395000, invoice: [{ no_inv: laporan.invoice.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(db.prepare('SELECT status_bayar FROM invoice WHERE id = ?').get(laporan.invoice.id).status_bayar, 'LUNAS');
    const kabar = keNomor(FIKRI).find((m) => m.teks && /lunas/.test(m.teks));
    assert.ok(kabar, 'Fikri dikabari pembayaran invoice konsinyasinya');
    assert.ok(kartuLib.cariKartu(db, [kabar.id]).some((r) => r.jenis === 'PEMBAYARAN'));

    const batal = await eks.batalkan_laporan_konsinyasi({ no: laporan.no_lap }, ctx(ANI, 'Ani'));
    assert.equal(batal.ok, false);
    assert.match(batal.pesan, /sudah punya pembayaran/);
    const batalDo = await eks.batalkan_pengiriman({ no_inv: doPertama }, ctx(ANI, 'Ani'));
    assert.equal(batalDo.ok, false);
    assert.match(batalDo.pesan, /sudah ada yang terjual/);
    const viaInv = await eks.batalkan_pengiriman({ no_inv: laporan.invoice.no_inv }, ctx(ANI, 'Ani'));
    assert.equal(viaInv.ok, false);
    assert.match(viaInv.pesan, /invoice konsinyasi/);
  });

  it('laporan tambahan dari sisa di rak, lalu dibatalkan: titipan kembali', async () => {
    const r = await eks.lapor_konsinyasi({ toko: TOKO, periode: 'november', tambahan: true, item: [{ produk: 'lemon madu 250', sisa: 0 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.laporan.items[0].terjual, 2);
    assert.match(r.laporan.no_lap, /-2$/);
    assert.equal(r.invoice.subtotal, 2 * 16000);
    assert.match(r.kartu, /sudah habis/);

    const sales = await eks.batalkan_laporan_konsinyasi({ no: r.laporan.no_lap }, ctx(FIKRI, 'Fikri'));
    assert.equal(sales.ok, false, 'sales tidak boleh membatalkan');
    const b = await eks.batalkan_laporan_konsinyasi({ no: r.invoice.no_inv, alasan: 'salah hitung' }, ctx(ANI, 'Ani'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(db.prepare('SELECT status FROM invoice WHERE id = ?').get(r.invoice.id).status, 'DIBATALKAN');
    const tokoId = r.laporan.toko_id;
    assert.equal([...kons.batchTitipan(db, tokoId).perProduk.values()][0].sisa, 2);
  });

  it('PDF invoice konsinyasi bisa dikirim ulang (dibuat dari item invoice)', async () => {
    const r = await eks.kirim_ulang_dokumen({ no_inv: laporan.no_lap }, ctx(BUDI, 'Budi'));
    assert.equal(r.ok, true, r.pesan);
    assert.ok(fs.existsSync(r.pdf_inv));
    assert.ok(fs.statSync(r.pdf_inv).size > 1000);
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
    assert.equal(retur.length, 2);
    assert.equal(retur[0].length, sheetsKons.HEADER_RETUR.length);
  });
});
