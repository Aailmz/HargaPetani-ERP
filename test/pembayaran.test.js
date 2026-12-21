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
const { parseAngka, barisKeMutasi, pecahCsv } = require('../erp/bank');
const pengingat = require('../erp/pengingat');
const { terbilang } = require('../utils');
const notif = require('../erp/notif');
const { tutupBrowser } = require('../erp/dokumen');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

const OWNER = '628000000001';
const ANI = '628111000001'; // operator
const BUDI = '628111000002'; // keuangan
const FIKRI = '628111000003'; // sales
const AROB = '628111000005'; // sales lain
const JOKO = '628111000006'; // driver

// Harga Gelael MT Haryono: lemon madu 500 = 35.000/botol.
describe('Tahap 4: pembayaran, kwitansi, mutasi bank, pengingat', () => {
  let tmpDir;
  let db;
  let eks;
  let terkirim;
  let tagihanBerubah = 0;
  let nomorPesan = 0;
  const envAwal = {};

  const ctx = (nomor, nama, extra = {}) => ({
    chatKey: `chat-${nomor}`,
    chatJid: `${nomor}@s.whatsapp.net`,
    pengirimJid: `${nomor}@s.whatsapp.net`,
    pengirimNama: nama,
    isOwner: nomor === OWNER,
    refDate: new Date('2026-11-23T02:00:00.000Z'), // Senin 23 Nov 2026, 09:00 WIB
    skipPdf: true,
    ...extra,
  });
  const keNomor = (nomor) => terkirim.filter((m) => m.nomor === nomor);
  const reset = () => {
    terkirim = [];
  };
  const statusInv = (no) => db.prepare('SELECT status_bayar, terbayar FROM invoice WHERE no_inv = ?').get(no);

  /** PO Fikri -> approve -> DO -> diterima: hasilnya satu invoice. */
  async function invoiceBaru(qty) {
    const d = await eks.buat_draft_po({ toko: 'gelael mt haryono', tanggal: '23 nov', item: [{ produk: 'lemon madu 500', qty }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(d.ok, true, d.pesan);
    const k = await eks.konfirmasi_draft({}, ctx(FIKRI, 'Fikri'));
    assert.equal(k.ok, true, k.pesan);
    assert.equal((await eks.setujui_pesanan({ no_po: k.pesanan.no_po }, ctx(ANI, 'Ani'))).ok, true);
    const o = await eks.buat_do({ no_po: k.pesanan.no_po }, ctx(ANI, 'Ani'));
    assert.equal(o.ok, true, o.pesan);
    const t = await eks.lapor_terima({ no_do: o.pengiriman.no_sj }, ctx(ANI, 'Ani'));
    assert.equal(t.ok, true, t.pesan);
    reset();
    return t.invoice;
  }

  before(async () => {
    for (const k of ['OWNER_JID', 'ERP_USERS', 'KWITANSI_SUFIKS', 'KWITANSI_PENANDATANGAN']) envAwal[k] = process.env[k];
    process.env.OWNER_JID = OWNER;
    process.env.ERP_USERS = '';
    delete process.env.KWITANSI_SUFIKS;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-bayar-'));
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
    notif.setPengirimFile(async () => ({ key: { id: `FILE${++nomorPesan}` } }));
    eks = buatEksekutorErp({
      db,
      dirDokumen: path.join(tmpDir, 'dok'),
      onErpWrite: () => {},
      onPesananBerubah: () => {},
      onTagihanBerubah: () => {
        tagihanBerubah++;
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

  it('terbilang, angka mutasi, dan jadwal pengingat', () => {
    assert.equal(terbilang(1260000), 'Satu Juta Dua Ratus Enam Puluh Ribu');
    assert.equal(terbilang(111111), 'Seratus Sebelas Ribu Seratus Sebelas');
    assert.equal(parseAngka('1.260.000,00'), 1260000);
    assert.equal(parseAngka('1,260,000.00'), 1260000);
    assert.equal(parseAngka('Rp 250.000'), 250000);
    assert.deepEqual(pengingat.bacaJadwal('senin 08:00'), { hari: 1, jam: 8, menit: 0 });
    assert.equal(pengingat.bacaJadwal('off'), null);
    assert.throws(() => pengingat.bacaJadwal('kapan-kapan'));
  });

  it('tool tahap 4 sesuai peran', () => {
    const nama = (peran) => toolsUntukPeran(peran).map((t) => t.function.name);
    assert.ok(nama(['SALES']).includes('catat_pembayaran'));
    assert.ok(nama(['SALES']).includes('buat_kwitansi'));
    assert.ok(!nama(['SALES']).includes('konfirmasi_pembayaran'));
    assert.ok(!nama(['SALES']).includes('impor_mutasi_bank'));
    assert.ok(nama(['KEUANGAN']).includes('konfirmasi_pembayaran'));
    assert.ok(nama(['KEUANGAN']).includes('impor_mutasi_bank'));
    assert.ok(!nama(['DRIVER']).includes('catat_pembayaran'));
  });

  let invA;
  let invB;

  it('transfer gabungan untuk dua invoice dengan potongan admin: keduanya lunas, sales dikabari', async () => {
    invA = await invoiceBaru(12); // 420.000
    invB = await invoiceBaru(6); // 210.000
    const awal = tagihanBerubah;
    const r = await eks.catat_pembayaran(
      { jumlah: 620000, potongan: 10000, ket_potongan: 'biaya admin', bank: 'BNI', invoice: [{ no_inv: invA.no_inv }, { no_inv: invB.no_inv }] },
      ctx(BUDI, 'Budi')
    );
    assert.equal(r.ok, true, r.pesan);
    const b = r.pembayaran;
    assert.equal(b.no_bayar, 'BYR/261123/001');
    assert.equal(b.status, 'DITERIMA');
    assert.equal(b.lebih, 0);
    assert.deepEqual(b.alokasi.map((a) => [a.jumlah, a.potongan]), [[410000, 10000], [210000, 0]]);
    assert.equal(statusInv(invA.no_inv).status_bayar, 'LUNAS');
    assert.equal(statusInv(invB.no_inv).status_bayar, 'LUNAS');
    assert.equal(r.lunas.length, 2);
    assert.match(r.kartu, /Potongan: 10\.000 \(biaya admin\)/);
    const keFikri = keNomor(FIKRI);
    assert.equal(keFikri.length, 1, 'satu kabar per sales walau dua invoice');
    assert.match(keFikri[0].teks, /Pembayaran 620\.000 diterima/);
    assert.equal((keFikri[0].teks.match(/→ \*lunas\*/g) || []).length, 2);
    assert.ok(tagihanBerubah > awal, 'tab TAGIHAN dijadwalkan ulang');
    const ev = db.prepare("SELECT aksi FROM pesanan_event WHERE pesanan_id = ? ORDER BY id").all(invA.pesanan_id).map((e) => e.aksi);
    assert.ok(ev.includes('LUNAS'));

    const dobel = await eks.catat_pembayaran({ jumlah: 1000, invoice: [{ no_inv: invA.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(dobel.ok, false);
    assert.match(dobel.pesan, /sudah lunas/);
  });

  let invC;

  it('bayar sebagian tanpa nomor invoice: dialokasikan ke invoice toko yang paling lama', async () => {
    invC = await invoiceBaru(12); // 420.000
    const r = await eks.catat_pembayaran({ jumlah: 200000, toko: 'gelael mt haryono' }, ctx(BUDI, 'Budi'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.pembayaran.alokasi[0].no_inv, invC.no_inv);
    assert.deepEqual(statusInv(invC.no_inv), { status_bayar: 'SEBAGIAN', terbayar: 200000 });
    const t = await eks.daftar_tagihan({}, ctx(FIKRI, 'Fikri'));
    assert.equal(t.jumlah, 1);
    assert.equal(t.total_sisa, 220000);
    assert.match(t.kartu, /sisa 220\.000/);
  });

  it('sales terima tunai: menunggu konfirmasi keuangan lewat balasan kartu, lalu lunas', async () => {
    const lain = await eks.catat_pembayaran({ jumlah: 220000, metode: 'TUNAI', invoice: [{ no_inv: invC.no_inv }] }, ctx(AROB, 'Arob'));
    assert.equal(lain.ditolak, true, 'sales lain tidak bisa mencatat untuk invoice orang lain');

    reset();
    const r = await eks.catat_pembayaran({ jumlah: 220000, metode: 'tunai', invoice: [{ no_inv: invC.no_inv }] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.pembayaran.status, 'MENUNGGU_KONFIRMASI');
    assert.equal(statusInv(invC.no_inv).status_bayar, 'SEBAGIAN', 'belum lunas sebelum dikonfirmasi');
    const kartuBudi = keNomor(BUDI)[0];
    assert.match(kartuBudi.teks, /PEMBAYARAN dari Fikri/);
    assert.match(kartuBudi.teks, /\*ok\* kalau uangnya sudah diterima/);
    assert.equal(cariPesananByPesan(db, [kartuBudi.id])[0].rujukan.pembayaran_id, r.pembayaran.id);

    const salesKonfirmasi = await eks.konfirmasi_pembayaran({ no_bayar: r.pembayaran.no_bayar, aksi: 'TERIMA' }, ctx(FIKRI, 'Fikri'));
    assert.equal(salesKonfirmasi.ditolak, true);

    reset();
    const k = await eks.konfirmasi_pembayaran({ no_bayar: r.pembayaran.no_bayar, aksi: 'TERIMA' }, ctx(BUDI, 'Budi'));
    assert.equal(k.ok, true, k.pesan);
    assert.equal(statusInv(invC.no_inv).status_bayar, 'LUNAS');
    assert.match(keNomor(FIKRI)[0].teks, /dikonfirmasi Budi/);
    const lagi = await eks.konfirmasi_pembayaran({ no_bayar: r.pembayaran.no_bayar, aksi: 'TERIMA' }, ctx(BUDI, 'Budi'));
    assert.equal(lagi.ok, false);
  });

  it('lebih bayar dicatat sebagai sisa yang belum dialokasikan', async () => {
    const inv = await invoiceBaru(6); // 210.000
    const r = await eks.catat_pembayaran({ jumlah: 250000, invoice: [{ no_inv: inv.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.pembayaran.lebih, 40000);
    assert.match(r.kartu, /Lebih bayar 40\.000/);
    const salah = await eks.catat_pembayaran({ jumlah: 100000, invoice: [{ no_inv: invC.no_inv, jumlah: 999999 }] }, ctx(BUDI, 'Budi'));
    assert.equal(salah.ok, false);
  });

  let giro;
  let invE;

  it('giro: belum lunas sampai cair, tidak bisa dibayar dobel, masuk pengingat keuangan', async () => {
    invE = await invoiceBaru(12);
    const r = await eks.catat_pembayaran({ jumlah: 420000, metode: 'CEK_GIRO', bank: 'BCA', referensi: 'GR 778812', giro_jatuh_tempo: '27 nov', invoice: [{ no_inv: invE.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(r.ok, true, r.pesan);
    giro = r.pembayaran;
    assert.equal(giro.status, 'MENUNGGU_CAIR');
    assert.equal(statusInv(invE.no_inv).status_bayar, 'BELUM');
    const dobel = await eks.catat_pembayaran({ jumlah: 420000, invoice: [{ no_inv: invE.no_inv }] }, ctx(BUDI, 'Budi'));
    assert.equal(dobel.ok, false);
    assert.match(dobel.pesan, /menunggu konfirmasi\/cair/);

    const p = await eks.kirim_pengingat_tagihan({}, ctx(BUDI, 'Budi'));
    assert.equal(p.pratinjau, true);
    assert.match(p.contoh, /Giro jatuh tempo/);
    assert.match(p.contoh, /GR 778812|BCA/);
  });

  it('giro cair -> lunas; pembayaran ditolak -> tagihan terbuka lagi', async () => {
    const c = await eks.konfirmasi_pembayaran({ no_bayar: giro.no_bayar, aksi: 'CAIR' }, ctx(BUDI, 'Budi'));
    assert.equal(c.ok, true, c.pesan);
    assert.equal(statusInv(invE.no_inv).status_bayar, 'LUNAS');

    reset();
    const t = await eks.konfirmasi_pembayaran({ no_bayar: giro.no_bayar, aksi: 'TOLAK', alasan: 'giro ditolak bank' }, ctx(BUDI, 'Budi'));
    assert.equal(t.ok, true, t.pesan);
    assert.equal(statusInv(invE.no_inv).status_bayar, 'BELUM');
    assert.equal(t.batal_lunas.length, 1);
    assert.match(keNomor(FIKRI)[0].teks, /dibatalkan Budi: giro ditolak bank/);
  });

  it('invoice yang sudah ada pembayarannya tidak bisa dibatalkan begitu saja', async () => {
    const r = await eks.batalkan_pengiriman({ no_inv: invA.no_inv, alasan: 'uji' }, ctx(ANI, 'Ani'));
    assert.equal(r.ok, false);
    assert.match(r.pesan, /sudah punya pembayaran \(BYR\/261123\/001\)/);
  });

  it('kwitansi per invoice: nomor urut, minta lagi dapat yang sama, PDF terbentuk', async () => {
    const r = await eks.buat_kwitansi({ no_inv: [invA.no_inv] }, ctx(FIKRI, 'Fikri'));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.kwitansi[0].kwitansi.no_kwitansi, '001/2311/GELAELMT');
    assert.equal(r.kwitansi[0].kwitansi.jumlah, 420000);
    const lagi = await eks.buat_kwitansi({ no_inv: [invA.no_inv, invB.no_inv] }, ctx(BUDI, 'Budi'));
    assert.equal(lagi.kwitansi[0].kwitansi.no_kwitansi, '001/2311/GELAELMT');
    assert.equal(lagi.kwitansi[0].baru, false);
    assert.equal(lagi.kwitansi[1].kwitansi.no_kwitansi, '002/2311/GELAELMT');
    const asing = await eks.buat_kwitansi({ no_inv: [invA.no_inv] }, ctx(AROB, 'Arob'));
    assert.equal(asing.ok, false);

    process.env.KWITANSI_PENANDATANGAN = 'Megawati';
    const files = [];
    const pdf = await eks.buat_kwitansi({ no_inv: [invC.no_inv] }, ctx(BUDI, 'Budi', { skipPdf: false, kirimFile: async (f) => files.push(f) }));
    assert.equal(pdf.ok, true, pdf.pesan);
    assert.equal(files.length, 1);
    assert.ok(fs.existsSync(files[0]));
  });

  it('mutasi bank dari CSV: hanya uang masuk, tidak dobel, saran invoice, dicocokkan saat dicatat', async () => {
    const invG = await invoiceBaru(3); // 105.000
    const csv = [
      'Tanggal;Keterangan;Debet;Kredit;Saldo',
      '23/11/2026;TRF GELAEL MT HARYONO;;105.000,00;9.000.000,00',
      '23/11/2026;BIAYA ADM;5.000,00;;8.995.000,00',
      '23/11/2026;BUNGA;;1.234,00;8.996.234,00',
    ].join('\n');
    assert.equal(barisKeMutasi(pecahCsv(csv)).length, 2);
    const f = path.join(tmpDir, 'mutasi.csv');
    fs.writeFileSync(f, csv);
    const lampiran = () => [{ path: f, namaAsli: 'mutasi.csv', mimetype: 'text/csv', tipe: 'teks' }];

    const tanpaFile = await eks.impor_mutasi_bank({}, ctx(BUDI, 'Budi'));
    assert.equal(tanpaFile.ok, false);
    const r = await eks.impor_mutasi_bank({ bank: 'BNI' }, ctx(BUDI, 'Budi', { lampiran: lampiran() }));
    assert.equal(r.ok, true, r.pesan);
    assert.equal(r.baru, 2);
    const ulang = await eks.impor_mutasi_bank({}, ctx(BUDI, 'Budi', { lampiran: lampiran() }));
    assert.equal(ulang.baru, 0, 'impor ulang file yang sama tidak menggandakan');

    const daftar = await eks.daftar_mutasi_bank({}, ctx(BUDI, 'Budi'));
    assert.equal(daftar.jumlah, 2);
    const baris = daftar.hasil.find((x) => x.includes('105.000'));
    assert.ok(baris.includes(invG.no_inv), 'disarankan invoice dengan sisa yang sama');
    const id = Number(baris.match(/^#(\d+)/)[1]);

    const c = await eks.catat_pembayaran({ jumlah: 105000, invoice: [{ no_inv: invG.no_inv }], mutasi_id: id }, ctx(BUDI, 'Budi'));
    assert.equal(c.ok, true, c.pesan);
    assert.equal(db.prepare('SELECT status FROM bank_mutasi WHERE id = ?').get(id).status, 'COCOK');
    const pakaiLagi = await eks.catat_pembayaran({ jumlah: 1000, toko: 'gelael mt haryono', mutasi_id: id }, ctx(BUDI, 'Budi'));
    assert.equal(pakaiLagi.ok, false, 'satu mutasi hanya untuk satu pembayaran');

    const bunga = daftar.hasil.find((x) => x.includes('1.234'));
    const ab = await eks.abaikan_mutasi_bank({ mutasi_id: Number(bunga.match(/^#(\d+)/)[1]), alasan: 'bunga' }, ctx(BUDI, 'Budi'));
    assert.equal(ab.ok, true);
    assert.equal((await eks.daftar_mutasi_bank({}, ctx(BUDI, 'Budi'))).jumlah, 0);
  });

  it('pengingat mingguan: sales hanya tokonya, keuangan semua, tidak terkirim dua kali', async () => {
    const isi = pengingat.susunPengingat(db, ctx(BUDI, 'Budi').refDate);
    const keFikri = isi.find((p) => p.nomor === FIKRI);
    assert.ok(keFikri, 'Fikri punya tagihan terbuka');
    assert.match(keFikri.teks, /PENGINGAT TAGIHAN/);
    assert.ok(!isi.some((p) => p.nomor === AROB), 'Arob tidak punya tagihan');
    assert.ok(isi.some((p) => p.nomor === BUDI && p.peran === 'KEUANGAN'));

    reset();
    const r1 = await pengingat.kirimPengingatTagihan(db, { refDate: ctx(BUDI, 'Budi').refDate });
    assert.deepEqual(r1.terkirim.map((x) => x.nomor).sort(), [BUDI, FIKRI].sort());
    const r2 = await pengingat.kirimPengingatTagihan(db, { refDate: ctx(BUDI, 'Budi').refDate });
    assert.equal(r2.terkirim.length, 0);
    assert.equal(r2.dilewati.length, 2);
    assert.equal(keNomor(FIKRI).length, 1);
  });

  it('riwayat pembayaran: sales hanya melihat miliknya', async () => {
    const budi = await eks.daftar_pembayaran({ status: 'SEMUA' }, ctx(BUDI, 'Budi'));
    assert.ok(budi.jumlah >= 6);
    const arob = await eks.daftar_pembayaran({ status: 'SEMUA' }, ctx(AROB, 'Arob'));
    assert.equal(arob.jumlah, 0);
  });
});
