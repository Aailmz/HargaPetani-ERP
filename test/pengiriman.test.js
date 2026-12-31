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
const notif = require('../erp/notif');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

const OWNER = '628000000001';
const ANI = '628111000001'; // operator
const BUDI = '628111000002'; // keuangan
const FIKRI = '628111000003'; // sales
const AROB = '628111000005'; // sales lain
const JOKO = '628111000006'; // driver
const DEDI = '628111000007'; // driver

// Harga Gelael MT Haryono dari histori: lemon madu 500 = 35.000, pure lemon 250 = 35.000. Stok DEPOK lemon madu 500 = 122.
describe('Tahap 3: surat jalan, barang diterima, invoice, tukar faktur', () => {
  let tmpDir;
  let db;
  let eks;
  let terkirim;
  let fileTerkirim;
  let nomorPesan = 0;
  const envAwal = {};

  const ctx = (nomor, nama, extra = {}) => ({
    chatKey: `chat-${nomor}`,
    chatJid: `${nomor}@s.whatsapp.net`,
    pengirimJid: `${nomor}@s.whatsapp.net`,
    pengirimNama: nama,
    isOwner: nomor === OWNER,
    refDate: new Date('2026-11-22T03:00:00.000Z'),
    skipPdf: true,
    ...extra,
  });
  const keNomor = (nomor) => terkirim.filter((m) => m.nomor === nomor);
  const reset = () => {
    terkirim = [];
    fileTerkirim = [];
  };
  const foto = () => {
    const f = path.join(tmpDir, `foto-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
    fs.writeFileSync(f, 'jpeg palsu');
    return [{ path: f, mimetype: 'image/jpeg', tipe: 'gambar' }];
  };
  const stokLemon500 = async () => (await eks.cek_stok({ produk: 'lemon madu 500' }, ctx(ANI, 'Ani'))).items[0];

  async function poDisetujui(item) {
    const d = await eks.buat_draft_po({ toko: 'gelael mt haryono', tanggal: '22 nov', item }, ctx(FIKRI, 'Fikri'));
    assert.equal(d.ok, true, d.pesan);
    const k = await eks.konfirmasi_draft({}, ctx(FIKRI, 'Fikri'));
    assert.equal(k.ok, true, k.pesan);
    const s = await eks.setujui_pesanan({ no_po: k.pesanan.no_po }, ctx(ANI, 'Ani'));
    assert.equal(s.ok, true, s.pesan);
    reset();
    return s.pesanan;
  }

  before(async () => {
    for (const k of ['OWNER_JID', 'ERP_USERS', 'DIR_DOKUMEN']) envAwal[k] = process.env[k];
    process.env.OWNER_JID = OWNER;
    process.env.ERP_USERS = '';

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-kirim-'));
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
    notif.setPengirimFile(async (jid, filePath) => {
      const id = `FILE${++nomorPesan}`;
      fileTerkirim.push({ nomor: normalNomor(jid), filePath, id });
      return { key: { id } };
    });
    eks = buatEksekutorErp({ db, dirDokumen: path.join(tmpDir, 'dok'), onErpWrite: () => {}, onPesananBerubah: () => {} });

    const owner = ctx(OWNER, 'Owner');
    for (const [nomor, nama, peran, kode] of [
      [ANI, 'Ani', ['OPERATOR']],
      [BUDI, 'Budi', ['KEUANGAN']],
      [FIKRI, 'Fikri', ['SALES'], 'FR'],
      [AROB, 'Arob', ['SALES'], 'AR'],
      [JOKO, 'Joko', ['DRIVER']],
      [DEDI, 'Dedi', ['DRIVER']],
    ]) {
      const r = await eks.atur_pengguna({ nomor, nama, tambah_peran: peran, kode_sales: kode }, owner);
      assert.equal(r.ok, true, r.pesan);
    }
  });

  after(() => {
    notif.setPengirim(null);
    notif.setPengirimFile(null);
    for (const [k, v] of Object.entries(envAwal)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('tool tahap 3 sesuai peran', () => {
    const nama = (peran) => toolsUntukPeran(peran).map((t) => t.function.name);
    assert.ok(nama(['DRIVER']).includes('lapor_terima'));
    assert.ok(nama(['DRIVER']).includes('daftar_pengiriman'));
    assert.ok(!nama(['DRIVER']).includes('buat_do'));
    assert.ok(nama(['KEUANGAN']).includes('konfirmasi_tukar_faktur'));
    assert.ok(nama(['KEUANGAN']).includes('buat_do'));
    assert.ok(!nama(['KEUANGAN']).includes('ajukan_tukar_faktur'));
    assert.ok(nama(['SALES']).includes('ajukan_tukar_faktur'));
    assert.ok(!nama(['SALES']).includes('konfirmasi_tukar_faktur'));
    assert.ok(!nama(['SALES']).includes('tutup_sisa_pesanan'));
  });

  let po1;
  let do1;

  it('DO sebagian ke driver tertentu: stok terpotong, sisa tetap dipesan, invoice belum ada', async () => {
    po1 = await poDisetujui([
      { produk: 'lemon madu 500', qty: 24 },
      { produk: 'pure lemon 250', qty: 12 },
    ]);
    const r = await eks.buat_do({ no_po: po1.no_po, driver: 'joko', item: [{ produk: 'lemon madu 500', qty: 12 }] }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    do1 = r.pengiriman;
    assert.equal(do1.no_sj, 'DO/2211/GELAELMT/2026');
    assert.equal(do1.no_inv, null);
    assert.equal(do1.driver_nama, 'Joko');
    assert.equal(r.sebagian, true);
    assert.equal(r.pesanan.status, 'DIKIRIM');
    assert.equal(r.pesanan.ada_sisa, true);
    assert.match(r.kartu, /Sisa PO belum dikirim: Elowrie RTD Lemon Madu 500 Ml 12, Elowrie Pure Lemon 250 Ml 12/);

    const keJoko = keNomor(JOKO);
    assert.equal(keJoko.length, 1);
    assert.match(keJoko[0].teks, /ANTAR BARANG/);
    assert.match(keJoko[0].teks, /balas pesan ini/);
    assert.equal(keNomor(DEDI).length, 0, 'driver lain tidak dikabari');
    assert.match(keNomor(FIKRI)[0].teks, /dikirim: DO\/2211\/GELAELMT\/2026, driver Joko \(sebagian\)/);
    // membalas kartu DO merujuk ke DO itu
    const rujuk = cariPesananByPesan(db, [keJoko[0].id])[0];
    assert.equal(rujuk.id, po1.id);
    assert.equal(rujuk.rujukan.pengiriman_id, do1.id);

    const st = await stokLemon500();
    assert.equal(st.teoritis, 110);
    assert.equal(st.dipesan_po, 12, 'sisa PO yang belum dikirim tetap dihitung dipesan');
  });

  it('driver tidak bisa membuat DO, DO tidak boleh melebihi sisa, driver harus terdaftar', async () => {
    const rDrv = await eks.buat_do({ no_po: po1.no_po }, ctx(JOKO, 'Joko'));
    assert.equal(rDrv.ditolak, true);
    const rLebih = await eks.buat_do({ no_po: po1.no_po, item: [{ produk: 'lemon madu 500', qty: 13 }] }, ctx(ANI, 'Ani'));
    assert.equal(rLebih.ok, false);
    assert.match(rLebih.pesan, /tinggal 12/);
    const rAsing = await eks.buat_do({ no_po: po1.no_po, driver: 'Bambang' }, ctx(ANI, 'Ani'));
    assert.equal(rAsing.ok, false);
    assert.match(rAsing.pesan, /Driver terdaftar: Dedi, Joko/);
  });

  it('driver lapor diterima: wajib foto, qty ditolak kembali ke gudang, invoice terbit dari qty diterima', async () => {
    const tanpaFoto = await eks.lapor_terima({ no_do: do1.no_sj }, ctx(JOKO, 'Joko'));
    assert.equal(tanpaFoto.ok, false);
    assert.equal(tanpaFoto.perlu_foto, true);

    reset();
    const lampiran = foto();
    const r = await eks.lapor_terima(
      { no_do: do1.no_sj, item: [{ produk: 'lemon madu 500', qty: 10 }], penerima: 'Bu Rina', catatan: '2 botol penyok' },
      ctx(JOKO, 'Joko', { lampiran })
    );
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.invoice.no_inv, '2211/GELAELMT-INV/2026');
    assert.equal(r.invoice.subtotal, 350000);
    assert.equal(r.pengiriman.status_kirim, 'DITERIMA');
    assert.equal(r.pengiriman.penerima, 'Bu Rina');
    assert.deepEqual(r.selisih, [{ produk: 'Elowrie RTD Lemon Madu 500 Ml', kirim: 12, diterima: 10 }]);
    assert.match(r.kartu, /12 Botol → diterima 10/);
    assert.match(r.kartu, /Tidak diterima \(kembali ke gudang\): Elowrie RTD Lemon Madu 500 Ml 2/);
    assert.equal(lampiran[0].dipakai, true);
    assert.ok(fs.existsSync(r.pengiriman.foto_terima), 'foto bukti disalin ke folder dokumen');

    assert.equal(r.pesanan.status, 'DIKIRIM');
    const sisa = Object.fromEntries(r.pesanan.items.map((it) => [it.produk, it.sisa]));
    assert.equal(sisa['Elowrie RTD Lemon Madu 500 Ml'], 14, 'yang ditolak toko jadi sisa PO');
    assert.equal(sisa['Elowrie Pure Lemon 250 Ml'], 12);

    assert.match(keNomor(BUDI)[0].teks, /INVOICE TERBIT/);
    const keFikri = keNomor(FIKRI)[0].teks;
    assert.match(keFikri, /2211\/GELAELMT-INV\/2026/);
    assert.match(keFikri, /tukar faktur/);
    assert.ok(keNomor(ANI)[0].teks.includes('Tidak diterima: Elowrie RTD Lemon Madu 500 Ml 2'));

    const st = await stokLemon500();
    assert.equal(st.teoritis, 112, 'barang yang ditolak kembali ke stok');

    const lagi = await eks.lapor_terima({ no_do: do1.no_sj }, ctx(DEDI, 'Dedi', { lampiran: foto() }));
    assert.equal(lagi.ok, false);
    assert.match(lagi.pesan, /sudah dilaporkan diterima oleh Joko/);
  });

  it('driver tanpa DO di jalan diberi tahu', async () => {
    const r = await eks.lapor_terima({}, ctx(DEDI, 'Dedi', { lampiran: foto() }));
    assert.equal(r.ok, false);
    assert.match(r.pesan, /Tidak ada surat jalan yang sedang di jalan/);
  });

  let inv2;

  it('sisa dikirim dengan DO kedua (semua driver dikabari), sales pemilik melapor diterima, PO selesai', async () => {
    const r = await eks.buat_do({ no_po: po1.no_po }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.pengiriman.no_sj, 'DO/2211/GELAELMT/2026-1');
    assert.equal(r.sebagian, false);
    assert.equal(keNomor(JOKO).length, 1);
    assert.equal(keNomor(DEDI).length, 1);

    const lain = await eks.lapor_terima({}, ctx(AROB, 'Arob', { lampiran: foto() }));
    assert.equal(lain.ok, false, 'sales lain tidak bisa melapor DO yang bukan miliknya');

    reset();
    const t = await eks.lapor_terima({}, ctx(FIKRI, 'Fikri', { lampiran: foto() }));
    assert.equal(t.ok, true, t.pesan);
    inv2 = t.invoice;
    assert.equal(inv2.no_inv, '2211/GELAELMT-INV/2026-1');
    assert.equal(inv2.subtotal, (14 + 12) * 35000);
    assert.equal(t.pesanan.status, 'SELESAI');

    const s = await eks.status_pesanan({ no_po: po1.no_po }, ctx(FIKRI, 'Fikri'));
    assert.match(s.kartu, /Selesai, diterima toko/);
    assert.match(s.kartu, /✅ DO\/2211\/GELAELMT\/2026 diterima .* invoice 2211\/GELAELMT-INV\/2026 \(belum tukar faktur\)/);
    assert.match(s.kartu, /barang diterima toko oleh Joko/);
  });

  it('tukar faktur: diajukan sales, dikonfirmasi atau dikembalikan keuangan', async () => {
    const asing = await eks.ajukan_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026'] }, ctx(AROB, 'Arob'));
    assert.equal(asing.ok, false);
    assert.match(asing.pesan, /bukan invoice dari PO milikmu/);

    reset();
    const r = await eks.ajukan_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026', 'INV 2211/GELAELMT-INV/2026-1', 'X/999'] }, ctx(FIKRI, 'Fikri', { lampiran: foto() }));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.invoice.length, 2);
    assert.equal(r.gagal[0].no, 'X/999');
    assert.equal(r.total, 350000 + 26 * 35000);
    const keBudi = keNomor(BUDI);
    assert.equal(keBudi.length, 2);
    assert.match(keBudi[0].teks, /TUKAR FAKTUR dari Fikri/);
    assert.match(keBudi[0].teks, /\*ok\* untuk konfirmasi/);
    const rujuk = cariPesananByPesan(db, [keBudi[1].id])[0];
    assert.equal(rujuk.rujukan.invoice_id, inv2.id);

    const dobel = await eks.ajukan_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026'] }, ctx(FIKRI, 'Fikri'));
    assert.equal(dobel.ok, false);

    const menunggu = await eks.daftar_invoice({ tukar_faktur: 'DIAJUKAN' }, ctx(BUDI, 'Budi'));
    assert.equal(menunggu.jumlah, 2);

    const salesKonfirmasi = await eks.konfirmasi_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026'] }, ctx(FIKRI, 'Fikri'));
    assert.equal(salesKonfirmasi.ditolak, true);

    reset();
    const ok = await eks.konfirmasi_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026'] }, ctx(BUDI, 'Budi'));
    assert.equal(ok.ok, true, ok.pesan);
    assert.equal(ok.invoice[0].tukar_faktur, 'DIKONFIRMASI');
    assert.match(keNomor(FIKRI)[0].teks, /sudah dikonfirmasi Budi/);

    reset();
    const balik = await eks.konfirmasi_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026-1'], setuju: false, alasan: 'tanda terima belum distempel' }, ctx(BUDI, 'Budi'));
    assert.equal(balik.ok, true, balik.pesan);
    assert.equal(balik.invoice[0].tukar_faktur, 'BELUM');
    assert.match(keNomor(FIKRI)[0].teks, /dikembalikan Budi: tanda terima belum distempel/);

    const belum = await eks.daftar_invoice({ tukar_faktur: 'BELUM' }, ctx(FIKRI, 'Fikri'));
    assert.equal(belum.jumlah, 1);
    const ulang = await eks.ajukan_tukar_faktur({ no_inv: ['2211/GELAELMT-INV/2026-1'] }, ctx(FIKRI, 'Fikri'));
    assert.equal(ulang.ok, true, 'boleh diajukan ulang setelah dikembalikan');
    const lihatArob = await eks.daftar_invoice({}, ctx(AROB, 'Arob'));
    assert.equal(lihatArob.jumlah, 0, 'sales hanya melihat invoice miliknya');
  });

  it('sisa PO ditutup operator: PO selesai dan sales dikabari', async () => {
    const p = await poDisetujui([{ produk: 'lemon madu 500', qty: 10 }]);
    const d = await eks.buat_do({ no_po: p.no_po, item: [{ produk: 'lemon madu 500', qty: 4 }] }, ctx(ANI, 'Ani'));
    assert.equal(d.ok, true, d.pesan);
    const t = await eks.lapor_terima({ no_do: p.no_po }, ctx(ANI, 'Ani'));
    assert.equal(t.ok, true, 'operator boleh tanpa foto');
    assert.equal(t.pesanan.status, 'DIKIRIM');

    const salah = await eks.tutup_sisa_pesanan({ no_po: p.no_po }, ctx(FIKRI, 'Fikri'));
    assert.equal(salah.ditolak, true);
    reset();
    const r = await eks.tutup_sisa_pesanan({ no_po: p.no_po, alasan: 'toko cukup segini' }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.pesanan.status, 'SELESAI');
    assert.match(keNomor(FIKRI)[0].teks, /Sisa PO .* tidak dikirim: Elowrie RTD Lemon Madu 500 Ml 6/);
    const st = await stokLemon500();
    assert.equal(st.dipesan_po, 0, 'sisa yang ditutup tidak lagi dihitung dipesan');
  });

  it('DO yang masih di jalan dibatalkan: stok kembali, PO kembali disetujui, driver dikabari', async () => {
    const p = await poDisetujui([{ produk: 'lemon madu 500', qty: 6 }]);
    const sebelum = (await stokLemon500()).teoritis;
    const d = await eks.buat_do({ no_po: p.no_po, driver: JOKO }, ctx(ANI, 'Ani'));
    assert.equal(d.ok, true, d.pesan);
    assert.equal((await stokLemon500()).teoritis, sebelum - 6);

    reset();
    const b = await eks.batalkan_pengiriman({ no_inv: d.pengiriman.no_sj, alasan: 'mobil mogok' }, ctx(ANI, 'Ani'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(b.pesanan.status, 'DISETUJUI');
    assert.equal((await stokLemon500()).teoritis, sebelum);
    assert.match(keNomor(JOKO)[0].teks, /Tidak perlu diantar/);

    const lagi = await eks.buat_do({ no_po: p.no_po }, ctx(ANI, 'Ani'));
    assert.equal(lagi.ok, true, 'PO bisa dikirim ulang dengan nomor DO baru');
    assert.notEqual(lagi.pengiriman.no_sj, d.pengiriman.no_sj);
  });

  it('invoice yang sudah terbit ikut batal saat DO-nya dibatalkan, keuangan dikabari', async () => {
    reset();
    const b = await eks.batalkan_pengiriman({ no_inv: '2211/GELAELMT-INV/2026', alasan: 'salah toko' }, ctx(ANI, 'Ani'));
    assert.equal(b.ok, true, b.pesan);
    assert.equal(b.invoice_dibatalkan.no_inv, '2211/GELAELMT-INV/2026');
    assert.match(b.pesan, /sudah diajukan tukar faktur/);
    assert.equal(b.pesanan.status, 'DIKIRIM', 'PO punya sisa lagi setelah satu DO batal');
    assert.ok(keNomor(BUDI).some((m) => /Invoice 2211\/GELAELMT-INV\/2026 ikut dibatalkan/.test(m.teks)));
    const iv = db.prepare("SELECT status FROM invoice WHERE no_inv = '2211/GELAELMT-INV/2026'").get();
    assert.equal(iv.status, 'DIBATALKAN');
  });

  it('daftar pengiriman: driver hanya melihat DO miliknya dan yang belum ada drivernya', async () => {
    const r = await eks.daftar_pengiriman({}, ctx(DEDI, 'Dedi'));
    assert.equal(r.ok, true);
    assert.ok(r.hasil.every((x) => !/driver Joko/.test(x)));
    const semua = await eks.daftar_pengiriman({ status: 'SEMUA' }, ctx(ANI, 'Ani'));
    assert.equal(semua.jumlah, 3, "DO aktif: sisa PO pertama, PO yang ditutup, dan kirim ulang");
  });
});
