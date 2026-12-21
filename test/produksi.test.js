const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { buatEksekutorErp, toolsUntukPeran } = require('../erp/tools');
const { normalNomor } = require('../erp/pengguna');
const { cariPesananByPesan } = require('../erp/pesanan');
const { formatQty } = require('../erp/produksi');
const notif = require('../erp/notif');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

const OWNER = '628000000001';
const ANI = '628111000001'; // operator
const FIKRI = '628111000003'; // sales
const SUGENG = '628111000004'; // produksi

// Stok teoritis DEPOK dari data impor: RTD Lemon Madu 500 = 122, Pure Lemon 250 = -78.
describe('Tahap 2: stok vs PO dan kabar ke produksi', () => {
  let tmpDir;
  let db;
  let eks;
  let terkirim;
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
  const permintaan = (pesananId) =>
    db.prepare('SELECT * FROM permintaan_produksi WHERE pesanan_id = ? ORDER BY id').all(pesananId);

  async function buatPo(nomor, nama, item) {
    const d = await eks.buat_draft_po({ toko: 'gelael mt haryono', tanggal: '22 nov', item }, ctx(nomor, nama));
    assert.equal(d.ok, true, d.pesan);
    const k = await eks.konfirmasi_draft({}, ctx(nomor, nama));
    assert.equal(k.ok, true, k.pesan);
    return k.pesanan;
  }

  async function poDisetujui(item) {
    const p = await buatPo(FIKRI, 'Fikri', item);
    reset();
    const r = await eks.setujui_pesanan({ no_po: p.no_po }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    return r;
  }

  before(async () => {
    for (const k of ['OWNER_JID', 'ERP_USERS', 'GUDANG_PRODUKSI']) envAwal[k] = process.env[k];
    process.env.OWNER_JID = OWNER;
    process.env.ERP_USERS = '';
    delete process.env.GUDANG_PRODUKSI;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-produksi-'));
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

    const owner = ctx(OWNER, 'Owner');
    for (const [nomor, nama, peran, kode] of [
      [ANI, 'Ani', ['OPERATOR']],
      [FIKRI, 'Fikri', ['SALES'], 'FR'],
      [SUGENG, 'Sugeng', ['PRODUKSI']],
    ]) {
      const r = await eks.atur_pengguna({ nomor, nama, tambah_peran: peran, kode_sales: kode }, owner);
      assert.equal(r.ok, true, r.pesan);
    }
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

  it('format qty dengan karton', () => {
    assert.equal(formatQty(52, 12), '52 botol (4 karton + 4)');
    assert.equal(formatQty(24, 12), '24 botol (2 karton)');
    assert.equal(formatQty(5, 12), '5 botol');
    assert.equal(formatQty(30, null), '30 botol');
  });

  it('tool produksi hanya untuk peran yang tepat', async () => {
    const nama = (peran) => toolsUntukPeran(peran).map((t) => t.function.name);
    assert.ok(nama(['PRODUKSI']).includes('lapor_produksi'));
    assert.ok(nama(['PRODUKSI']).includes('daftar_kebutuhan_produksi'));
    assert.ok(!nama(['PRODUKSI']).includes('atur_produk'));
    assert.ok(!nama(['SALES']).includes('lapor_produksi'));
    assert.ok(nama(['OPERATOR']).includes('atur_produk'));

    const r = await eks.lapor_produksi({ item: [{ produk: 'lemon madu 500', qty: 10 }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ditolak, true);
    const a = await eks.atur_produk({ produk: 'lemon madu 500', buffer: 24 }, ctx(FIKRI, 'Fikri'));
    assert.equal(a.ditolak, true);
  });

  it('operator mengatur buffer dan isi per karton', async () => {
    const r = await eks.atur_produk({ produk: 'lemon madu 500', buffer: 24, isi_per_karton: 12 }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.produk.buffer, 24);
    assert.equal(r.produk.isi_per_karton, 12);
    const salah = await eks.atur_produk({ produk: 'lemon madu 500', isi_per_karton: 0 }, ctx(ANI, 'Ani'));
    assert.equal(salah.ok, false);
  });

  let poCukup;
  let poKurang;

  it('stok cukup: approve tanpa kabar ke produksi', async () => {
    const r = await poDisetujui([{ produk: 'lemon madu 500', qty: 100 }]);
    poCukup = r.pesanan;
    assert.equal(r.stok.cukup, true);
    assert.match(r.kartu, /Stok DEPOK cukup/);
    assert.equal(keNomor(SUGENG).length, 0);
    assert.equal(permintaan(poCukup.id).length, 0);
  });

  it('stok kurang: kekurangan + buffer dikabari ke produksi, PO tetap disetujui', async () => {
    // tersedia = 122 - 100 (PO lain yang di-approve) = 22, butuh 50 -> kurang 28 + buffer 24 = 52
    const r = await poDisetujui([{ produk: 'lemon madu 500', qty: 50 }]);
    poKurang = r.pesanan;
    assert.equal(poKurang.status, 'DISETUJUI');
    assert.equal(r.stok.cukup, false);
    const d = r.stok.detail[0];
    assert.equal(d.stok, 122);
    assert.equal(d.dipesan_po_lain, 100);
    assert.equal(d.kurang, 28);
    assert.equal(d.buffer, 24);
    assert.equal(d.diminta, 52);
    assert.match(r.kartu, /kurang 28/);

    const keSugeng = keNomor(SUGENG);
    assert.equal(keSugeng.length, 1);
    assert.match(keSugeng[0].teks, /PERLU PRODUKSI/);
    assert.match(keSugeng[0].teks, /kurang 28 \+ buffer 24 = \*52 botol \(4 karton \+ 4\)\*/);
    // pesan ke produksi bisa dibalas dan tetap merujuk PO-nya
    assert.equal(cariPesananByPesan(db, [keSugeng[0].id])[0].id, poKurang.id);
    assert.match(keNomor(FIKRI)[0].teks, /kurang 28/);

    const rows = permintaan(poKurang.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].qty_diminta, 52);
    assert.equal(rows[0].status, 'OPEN');
  });

  it('PO yang sudah di-approve diubah: hanya kekurangan tambahan yang diminta, tanpa buffer lagi', async () => {
    reset();
    // qty 60 -> kurang 38, sudah diminta 52: tidak ada permintaan baru
    let r = await eks.ubah_pesanan({ no_po: poKurang.no_po, ubah_item: [{ produk: 'lemon madu 500', qty: 60 }] }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(permintaan(poKurang.id).length, 1);
    assert.equal(keNomor(SUGENG).length, 0);

    // qty 80 -> kurang 58, tambahan 6 tanpa buffer
    r = await eks.ubah_pesanan({ no_po: poKurang.no_po, ubah_item: [{ produk: 'lemon madu 500', qty: 80 }] }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    const rows = permintaan(poKurang.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].qty_kurang, 6);
    assert.equal(rows[1].buffer, 0);
    assert.equal(rows[1].qty_diminta, 6);
    assert.equal(keNomor(SUGENG).length, 1);
  });

  it('daftar kebutuhan produksi digabung per produk', async () => {
    const r = await eks.daftar_kebutuhan_produksi({}, ctx(SUGENG, 'Sugeng'));
    assert.equal(r.ok, true);
    assert.equal(r.jumlah, 1);
    assert.equal(r.hasil[0].sisa, 58);
    assert.match(r.kartu, /58 botol \(4 karton \+ 10\)/);
  });

  it('lapor produksi: stok bertambah, permintaan ditutup FIFO, sales dikabari saat stok siap', async () => {
    reset();
    let r = await eks.lapor_produksi({ item: [{ produk: 'lemon madu 500', qty: 4, satuan: 'karton' }] }, ctx(SUGENG, 'Sugeng'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.gudang, 'DEPOK');
    assert.equal(r.masuk[0].qty, 48);
    assert.equal(r.masuk[0].stok_sekarang, 170);
    assert.equal(r.pesanan_siap.length, 0);
    assert.match(r.kartu, /Masih perlu: Elowrie RTD Lemon Madu 500 Ml 10 botol/);
    let rows = permintaan(poKurang.id);
    assert.equal(rows[0].qty_terpenuhi, 48);
    assert.equal(rows[0].status, 'OPEN');
    assert.ok(keNomor(ANI).some((m) => /PRODUKSI MASUK/.test(m.teks)));
    assert.equal(keNomor(FIKRI).length, 0);

    reset();
    r = await eks.lapor_produksi({ item: [{ produk: 'lemon madu 500', qty: 10 }] }, ctx(SUGENG, 'Sugeng'));
    assert.equal(r.ok, true, r.pesan);
    rows = permintaan(poKurang.id);
    assert.deepEqual(rows.map((x) => x.status), ['SELESAI', 'SELESAI']);
    assert.equal(r.pesanan_siap[0].id, poKurang.id);
    assert.match(keNomor(FIKRI)[0].teks, /Stok untuk PO .* sudah siap/);

    const masuk = db.prepare("SELECT SUM(qty) AS s FROM stok_masuk WHERE sumber = 'PRODUKSI'").get().s;
    assert.equal(masuk, 58);
    const ev = db.prepare("SELECT aksi FROM pesanan_event WHERE pesanan_id = ? ORDER BY id").all(poKurang.id).map((e) => e.aksi);
    assert.ok(ev.includes('PERLU_PRODUKSI'));
    assert.ok(ev.includes('STOK_SIAP'));

    const k = await eks.daftar_kebutuhan_produksi({}, ctx(SUGENG, 'Sugeng'));
    assert.equal(k.jumlah, 0);
  });

  it('lapor dalam karton tanpa isi per karton ditolak dengan jelas', async () => {
    const r = await eks.lapor_produksi({ item: [{ produk: 'pure lemon 250', qty: 2, satuan: 'karton' }] }, ctx(SUGENG, 'Sugeng'));
    assert.equal(r.ok, false);
    assert.equal(r.perlu_isi_karton, true);
  });

  it('PO dibatalkan: permintaan produksinya ikut dibatalkan dan produksi dikabari', async () => {
    const r = await poDisetujui([{ produk: 'pure lemon 250', qty: 10 }]);
    const p = r.pesanan;
    assert.equal(permintaan(p.id)[0].qty_diminta, 10);
    reset();
    const b = await eks.batalkan_pesanan({ no_po: p.no_po, alasan: 'toko batal' }, ctx(ANI, 'Ani'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(permintaan(p.id)[0].status, 'DIBATALKAN');
    assert.match(keNomor(SUGENG)[0].teks, /PERMINTAAN PRODUKSI DIBATALKAN/);
  });

  it('gudang PO diganti: permintaan di gudang lama dibatalkan', async () => {
    const r = await poDisetujui([{ produk: 'pure lemon 250', qty: 6 }]);
    const p = r.pesanan;
    assert.equal(permintaan(p.id).length, 1);
    reset();
    const u = await eks.ubah_pesanan({ no_po: p.no_po, gudang: 'KODAU' }, ctx(ANI, 'Ani'));
    assert.equal(u.ok, true, u.pesan);
    assert.equal(permintaan(p.id)[0].status, 'DIBATALKAN');
    assert.match(keNomor(SUGENG)[0].teks, /DIBATALKAN/);
    // stok KODAU tidak bisa dihitung, jadi tidak ada permintaan baru
    assert.equal(permintaan(p.id).length, 1);
    assert.match(u.kartu, /belum bisa dicek otomatis/);
  });

  it('PO dari operator yang otomatis disetujui juga dicek stoknya', async () => {
    reset();
    const p = await buatPo(ANI, 'Ani', [{ produk: 'pure lemon 250', qty: 12 }]);
    assert.equal(p.status, 'DISETUJUI');
    assert.equal(permintaan(p.id).length, 1);
    assert.match(keNomor(SUGENG)[0].teks, /PERLU PRODUKSI/);
  });

  it('cek_stok menampilkan qty yang sudah dipesan dan yang sedang diproduksi', async () => {
    const r = await eks.cek_stok({ produk: 'lemon madu 500' }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true);
    const it0 = r.items[0];
    assert.equal(it0.teoritis, 180);
    assert.equal(it0.dipesan_po, 180); // PO 100 + PO 80, keduanya disetujui
    assert.equal(it0.bebas, 0);
    assert.equal(it0.sedang_diproduksi, 0);
  });

  it('tanpa orang produksi terdaftar: operator diberi peringatan', async () => {
    await eks.atur_pengguna({ nomor: SUGENG, hapus_peran: ['PRODUKSI'] }, ctx(OWNER, 'Owner'));
    try {
      const r = await poDisetujui([{ produk: 'pure lemon 250', qty: 3 }]);
      assert.match(r.peringatan || '', /Belum ada orang produksi/);
    } finally {
      await eks.atur_pengguna({ nomor: SUGENG, tambah_peran: ['PRODUKSI'] }, ctx(OWNER, 'Owner'));
    }
  });
});
