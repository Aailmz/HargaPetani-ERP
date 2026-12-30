const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { buatEksekutorErp, toolsUntukPeran } = require('../erp/tools');
const { PERAN, normalNomor, peranPengguna } = require('../erp/pengguna');
const { cariPesananByPesan, normalNoPo } = require('../erp/pesanan');
const notif = require('../erp/notif');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

const OWNER = '628000000001';
const ANI = '628111000001'; // operator
const BUDI = '628111000002'; // operator + keuangan
const FIKRI = '628111000003'; // sales, kode FR
const SUGENG = '628111000004'; // produksi
const AROB = '628111000005'; // sales lain
const TAMU = '628999999999';

describe('Tahap 0 & 1: peran pengguna dan alur PO dengan konfirmasi operator', () => {
  let tmpDir;
  let db;
  let eks;
  let terkirim; // pesan WA palsu: { jid, nomor, teks, id }
  let nomorPesan = 0;
  const envAwal = {};

  const ctx = (nomor, nama, extra = {}) => ({
    chatKey: `chat-${nomor}`,
    chatJid: `${nomor}@s.whatsapp.net`,
    pengirimJid: `${nomor}@s.whatsapp.net`,
    pengirimNama: nama,
    isOwner: nomor === OWNER,
    refDate: new Date('2026-11-21T05:00:00.000Z'),
    skipPdf: true,
    ...extra,
  });
  const keNomor = (nomor) => terkirim.filter((m) => m.nomor === nomor);
  const reset = () => {
    terkirim = [];
  };

  async function buatPo(nomor, nama, item = [{ produk: 'lemon madu 500', qty: 12 }]) {
    const d = await eks.buat_draft_po({ toko: 'gelael mt haryono', tanggal: '22 nov', item }, ctx(nomor, nama));
    assert.equal(d.ok, true, d.pesan);
    return eks.konfirmasi_draft({}, ctx(nomor, nama));
  }

  before(async () => {
    for (const k of ['OWNER_JID', 'ERP_USERS']) envAwal[k] = process.env[k];
    process.env.OWNER_JID = OWNER;
    process.env.ERP_USERS = '';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-pesanan-'));
    db = new Database(path.join(tmpDir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);
    await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });

    terkirim = [];
    notif.setPengirim(async (jid, teks) => {
      const id = `MSG${++nomorPesan}`;
      terkirim.push({ jid, nomor: normalNomor(jid), teks, id });
      return { key: { id } };
    });
    eks = buatEksekutorErp({ db, dirDokumen: path.join(tmpDir, 'dok'), onErpWrite: () => {}, onPesananBerubah: () => {} });
  });

  after(() => {
    notif.setPengirim(null);
    for (const [k, v] of Object.entries(envAwal)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalisasi nomor dan nomor PO', () => {
    assert.equal(normalNomor('0811-1100-0003'), '6281111000003');
    assert.equal(normalNomor('+62 811 1000 003'), '628111000003');
    assert.equal(normalNomor('628111000003@s.whatsapp.net'), '628111000003');
    assert.equal(normalNomor('abc'), null);
    assert.equal(normalNoPo('PO FR001 - 261221'), 'FR001-261221');
  });

  it('owner mendaftarkan operator; operator mendaftarkan orang lain dengan beberapa peran', async () => {
    reset();
    const rAni = await eks.atur_pengguna({ nomor: '+62 811 1000 001', nama: 'Ani', tambah_peran: ['OPERATOR'] }, ctx(OWNER, 'Owner'));
    assert.equal(rAni.ok, true);
    assert.deepEqual(rAni.pengguna.peran, ['OPERATOR']);
    assert.equal(keNomor(ANI).length, 1, 'Orang yang didaftarkan dapat sapaan');

    const daftar = [
      { nomor: BUDI, nama: 'Budi', tambah_peran: ['OPERATOR', 'KEUANGAN'] },
      { nomor: FIKRI, nama: 'Fikri', tambah_peran: ['SALES'], kode_sales: 'fr' },
      { nomor: SUGENG, nama: 'Sugeng', tambah_peran: ['PRODUKSI'] },
      { nomor: AROB, nama: 'Arob', tambah_peran: ['SALES'], kode_sales: 'AR' },
    ];
    for (const d of daftar) {
      const r = await eks.atur_pengguna(d, ctx(ANI, 'Ani'));
      assert.equal(r.ok, true, r.pesan);
    }
    assert.deepEqual(peranPengguna(db, `${BUDI}@s.whatsapp.net`), ['OPERATOR', 'KEUANGAN']);
    assert.deepEqual(peranPengguna(db, `${OWNER}@s.whatsapp.net`), PERAN, 'Owner punya semua peran');
    assert.deepEqual(peranPengguna(db, `${TAMU}@s.whatsapp.net`), []);

    // Sales tidak boleh mengatur pengguna
    const rTolak = await eks.atur_pengguna({ nomor: TAMU, tambah_peran: ['OPERATOR'] }, ctx(FIKRI, 'Fikri'));
    assert.equal(rTolak.ditolak, true);
    const rPeranSalah = await eks.atur_pengguna({ nomor: TAMU, tambah_peran: ['DIREKTUR'] }, ctx(ANI, 'Ani'));
    assert.equal(rPeranSalah.ok, false);
  });

  it('tool yang ditawarkan disaring per peran', () => {
    const nama = (peran) => toolsUntukPeran(peran).map((t) => t.function.name);
    assert.ok(nama(['SALES']).includes('buat_draft_po'));
    assert.ok(!nama(['SALES']).includes('setujui_pesanan'));
    assert.ok(nama(['OPERATOR']).includes('setujui_pesanan'));
    assert.ok(!nama(['PRODUKSI']).includes('buat_draft_po'));
    assert.ok(nama(['PRODUKSI']).includes('status_pesanan'));
    assert.deepEqual(nama([]).sort(), ['cari_master', 'cek_stok', 'rekap_pengiriman']);
  });

  it('PO dari sales menunggu konfirmasi, nomor PO urut per sales, dan operator dikabari dengan kartu yang bisa dibalas', async () => {
    reset();
    const r1 = await buatPo(FIKRI, 'Fikri');
    assert.equal(r1.ok, true, r1.pesan);
    assert.equal(r1.otomatis, false);
    assert.equal(r1.pesanan.status, 'MENUNGGU_APPROVAL');
    assert.equal(r1.pesanan.no_po, 'FR001-261121');
    assert.equal(r1.pesanan.sales_nomor, FIKRI);
    assert.ok(r1.kartu.includes('PO TERKIRIM KE OPERATOR'));

    // Ani, Budi, dan owner (operator) dikabari; sales dan produksi tidak
    const penerima = new Set(terkirim.map((m) => m.nomor));
    assert.deepEqual([...penerima].sort(), [OWNER, ANI, BUDI].sort());
    const kartuAni = keNomor(ANI)[0];
    assert.ok(kartuAni.teks.includes('PO BARU dari Fikri'));
    assert.ok(kartuAni.teks.includes('Balas *ok* kalau sudah pas'));

    // Membalas kartu itu = membahas PO tersebut
    const dibahas = cariPesananByPesan(db, [kartuAni.id]);
    assert.equal(dibahas.length, 1);
    assert.equal(dibahas[0].no_po, 'FR001-261121');

    const r2 = await buatPo(FIKRI, 'Fikri', [{ produk: 'pure lemon 250', qty: 24 }]);
    assert.equal(r2.pesanan.no_po, 'FR002-261121');
    const r3 = await buatPo(AROB, 'Arob');
    assert.equal(r3.pesanan.no_po, 'AR001-261121');
  });

  it('hanya sales dan operator yang bisa membuat PO; sales tidak bisa mengonfirmasi', async () => {
    const rProduksi = await eks.buat_draft_po({ toko: 'gelael mt haryono', item: [{ produk: 'lemon madu 500', qty: 1 }] }, ctx(SUGENG, 'Sugeng'));
    assert.equal(rProduksi.ditolak, true);
    const rTamu = await eks.konfirmasi_draft({}, ctx(TAMU, 'Tamu'));
    assert.equal(rTamu.ditolak, true);
    const rSales = await eks.setujui_pesanan({ no_po: 'FR001-261121' }, ctx(FIKRI, 'Fikri'));
    assert.equal(rSales.ditolak, true);
  });

  it('operator mengubah PO (sales dikabari), lalu mengonfirmasi; operator kedua tidak bisa dobel', async () => {
    reset();
    const rUbah = await eks.ubah_pesanan({ no_po: 'fr001', ubah_item: [{ produk: 'lemon madu 500', qty: 24 }] }, ctx(ANI, 'Ani'));
    assert.equal(rUbah.ok, true, rUbah.pesan);
    assert.ok(rUbah.perubahan.some((x) => x.includes('qty 12 jadi 24')));
    assert.equal(rUbah.pesanan.items[0].qty, 24);
    assert.equal(rUbah.pesanan.subtotal, 24 * rUbah.pesanan.items[0].harga);
    assert.ok(keNomor(FIKRI)[0].teks.includes('PO kamu diubah'));

    reset();
    const rOk = await eks.setujui_pesanan({ no_po: 'PO FR001 - 261121' }, ctx(ANI, 'Ani'));
    assert.equal(rOk.ok, true);
    assert.equal(rOk.pesanan.status, 'DISETUJUI');
    assert.equal(rOk.pesanan.disetujui_oleh, 'Ani');
    assert.ok(keNomor(FIKRI)[0].teks.includes('PO kamu sudah dikonfirmasi* Ani'));
    assert.ok(keNomor(BUDI)[0].teks.includes('sudah dikonfirmasi Ani'));
    assert.equal(keNomor(ANI).length, 0, 'Yang mengonfirmasi tidak dikabari dirinya sendiri');

    const rDobel = await eks.setujui_pesanan({ no_po: 'FR001-261121' }, ctx(BUDI, 'Budi'));
    assert.equal(rDobel.ok, false);
    assert.ok(rDobel.pesan.includes('Ani'));
  });

  it('PO yang sudah dikonfirmasi tidak bisa diubah/dibatalkan sales, tapi bisa oleh operator', async () => {
    const rUbah = await eks.ubah_pesanan({ no_po: 'FR001-261121', ubah_item: [{ produk: 'lemon madu 500', qty: 6 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(rUbah.ok, false);
    const rBatal = await eks.batalkan_pesanan({ no_po: 'FR001-261121' }, ctx(FIKRI, 'Fikri'));
    assert.equal(rBatal.ok, false);
    const rUbahOp = await eks.ubah_pesanan({ no_po: 'FR001-261121', tanggal_kirim: '23 nov' }, ctx(BUDI, 'Budi'));
    assert.equal(rUbahOp.ok, true, rUbahOp.pesan);
    assert.equal(rUbahOp.pesanan.tanggal_kirim, '2026-11-23');
  });

  it('operator menolak PO dengan alasan; sales membatalkan PO miliknya yang masih menunggu', async () => {
    reset();
    const rTolak = await eks.tolak_pesanan({ no_po: 'FR002-261121', alasan: 'stok pure lemon habis' }, ctx(BUDI, 'Budi'));
    assert.equal(rTolak.ok, true);
    assert.equal(rTolak.pesanan.status, 'DITOLAK');
    assert.ok(keNomor(FIKRI)[0].teks.includes('stok pure lemon habis'));

    // Arob tidak bisa membatalkan PO Fikri, tapi bisa PO miliknya
    const rBukanMilik = await eks.batalkan_pesanan({ no_po: 'FR002-261121' }, ctx(AROB, 'Arob'));
    assert.equal(rBukanMilik.ok, false);
    reset();
    const rBatal = await eks.batalkan_pesanan({ no_po: 'AR001-261121', alasan: 'toko tunda' }, ctx(AROB, 'Arob'));
    assert.equal(rBatal.ok, true);
    assert.equal(rBatal.pesanan.status, 'DIBATALKAN');
    assert.ok(keNomor(ANI)[0].teks.includes('dibatalkan oleh Arob'));
  });

  it('status & daftar PO: produksi melihat semua, sales hanya miliknya', async () => {
    const rStatus = await eks.status_pesanan({ no_po: 'FR001-261121' }, ctx(SUGENG, 'Sugeng'));
    assert.equal(rStatus.ok, true);
    assert.ok(rStatus.kartu.includes('dikonfirmasi oleh Ani'));
    assert.ok(rStatus.kartu.includes('diubah oleh Ani'));

    const rLain = await eks.status_pesanan({ no_po: 'FR001-261121' }, ctx(AROB, 'Arob'));
    assert.equal(rLain.ok, false);

    const rDaftarArob = await eks.daftar_pesanan({ status: 'SEMUA' }, ctx(AROB, 'Arob'));
    assert.ok(rDaftarArob.hasil.every((b) => b.includes('AR0')));
    const rDaftarOp = await eks.daftar_pesanan({ status: 'SEMUA' }, ctx(ANI, 'Ani'));
    assert.equal(rDaftarOp.jumlah, 3);
    const rFikri = await eks.daftar_pesanan({ status: 'SEMUA', sales: 'fikri' }, ctx(ANI, 'Ani'));
    assert.equal(rFikri.jumlah, 2);
  });

  it('PO dari operator langsung jadi dan operator lain dikabari', async () => {
    reset();
    const r = await buatPo(BUDI, 'Budi');
    assert.equal(r.ok, true);
    assert.equal(r.otomatis, true);
    assert.equal(r.pesanan.status, 'DISETUJUI');
    assert.equal(r.pesanan.no_po, 'BU001-261121');
    assert.ok(keNomor(ANI)[0].teks.includes('dari Budi (operator, langsung jadi)'));
  });

  it('keuangan membuat surat jalan dari PO disetujui; produksi tidak bisa', async () => {
    const rProd = await eks.buat_do({ no_po: 'FR001-261121' }, ctx(SUGENG, 'Sugeng'));
    assert.equal(rProd.ditolak, true);
    const rMenunggu = await eks.buat_do({ no_po: 'FR002-261121' }, ctx(BUDI, 'Budi'));
    assert.equal(rMenunggu.ok, false, 'PO ditolak tidak bisa dibuatkan surat jalan');

    reset();
    const rDok = await eks.buat_do({ no_po: 'FR001-261121' }, ctx(BUDI, 'Budi'));
    assert.equal(rDok.ok, true, rDok.pesan);
    assert.equal(rDok.pesanan.status, 'DIKIRIM');
    assert.equal(rDok.pengiriman.tanggal, '2026-11-23');
    assert.ok(keNomor(FIKRI)[0].teks.includes(rDok.pengiriman.no_sj));

    const rBatalPo = await eks.batalkan_pesanan({ no_po: 'FR001-261121' }, ctx(ANI, 'Ani'));
    assert.equal(rBatalPo.ok, false, 'PO yang sudah punya surat jalan harus dibatalkan pengirimannya dulu');
  });

  it('tanpa operator terdaftar, sales diberi peringatan', async () => {
    const sementara = db.prepare("SELECT pengguna_id FROM pengguna_peran WHERE peran = 'OPERATOR'").all();
    db.prepare("DELETE FROM pengguna_peran WHERE peran = 'OPERATOR'").run();
    const owner = process.env.OWNER_JID;
    delete process.env.OWNER_JID;
    try {
      const r = await buatPo(FIKRI, 'Fikri');
      assert.equal(r.ok, true);
      assert.ok(r.peringatan && r.peringatan.includes('Belum ada operator'));
    } finally {
      process.env.OWNER_JID = owner;
      for (const s of sementara) db.prepare("INSERT INTO pengguna_peran (pengguna_id, peran) VALUES (?, 'OPERATOR')").run(s.pengguna_id);
    }
  });
});
