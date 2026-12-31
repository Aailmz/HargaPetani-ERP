const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { cocokkanToko, cocokkanProduk } = require('../erp/match');
const { cariHarga, lengkapiToko, usulKodeToko } = require('../erp/master');
const { buatNomorInvoice } = require('../erp/nomor');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

describe('T4 & T5: Master, pencocokan fuzzy, harga (BR-05), lengkapi master (BR-11), penomoran (BR-02/03)', () => {
  let tmpDir;
  let db;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-t45-'));
    db = new Database(path.join(tmpDir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);
    await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('T4: mencocokkan nama toko dengan variasi huruf/alias/token', () => {
    const r1 = cocokkanToko(db, 'gelael mt haryono');
    const r2 = cocokkanToko(db, 'Gelael MT Haryono');
    const r3 = cocokkanToko(db, 'gelael haryono');
    assert.equal(r1.status, 'COCOK');
    assert.equal(r2.status, 'COCOK');
    assert.equal(r3.status, 'COCOK');
    assert.equal(r1.hasil.id, r2.hasil.id);
    assert.equal(r1.hasil.id, r3.hasil.id);
    assert.equal(r1.hasil.kode, 'GELAELMT');

    const w = cocokkanToko(db, 'wellings teluk gong');
    assert.equal(w.status, 'COCOK');
    assert.equal(w.hasil.nama, 'Apotek Wellings Teluk Gong');
  });

  it('T4: mencocokkan produk dengan alias singkat', () => {
    const p1 = cocokkanProduk(db, 'lemon madu 500');
    const p2 = cocokkanProduk(db, 'lm 500');
    assert.equal(p1.status, 'COCOK');
    assert.equal(p2.status, 'COCOK');
    assert.equal(p1.hasil.nama, 'Elowrie RTD Lemon Madu 500 Ml');
    assert.equal(p2.hasil.nama, 'Elowrie RTD Lemon Madu 500 Ml');

    const p3 = cocokkanProduk(db, 'pure 250');
    assert.equal(p3.status, 'COCOK');
    assert.equal(p3.hasil.nama, 'Elowrie Pure Lemon 250 Ml');
  });

  it('T4: mengembalikan daftar kandidat (AMBIGU) jika ada kandidat sebanding', () => {
    const amb = cocokkanToko(db, 'duta buah');
    assert.equal(amb.status, 'AMBIGU');
    assert.ok(amb.kandidat.length >= 2);
  });

  it('T4 (BR-05): harga otomatis dari histori, peringatan jika beda > 10%, fallback grup', () => {
    const gelael = cocokkanToko(db, 'gelael mt haryono').hasil;
    const lm500 = cocokkanProduk(db, 'lm 500').hasil;
    const hHist = cariHarga(db, gelael, lm500);
    assert.equal(hHist.sumber, 'HISTORI');
    assert.ok(hHist.harga > 0);
    assert.equal(hHist.perlu_konfirmasi, null);

    // Harga PO naik > 10% -> perlu_konfirmasi
    const hNaik = cariHarga(db, gelael, lm500, Math.round(hHist.harga * 1.2));
    assert.equal(hNaik.sumber, 'PO');
    assert.ok(hNaik.perlu_konfirmasi && hNaik.perlu_konfirmasi.includes('naik'));

    // Fallback grup untuk toko yang belum pernah beli produk tertentu
    const air200 = cocokkanProduk(db, 'air kelapa 200').hasil;
    const hKosong = cariHarga(db, gelael, air200);
    assert.equal(hKosong.harga, null);
    assert.equal(hKosong.sumber, 'KOSONG');
    assert.ok(hKosong.perlu_konfirmasi);
  });

  it('T4 (BR-11): usulKodeToko & lengkapiToko tidak menimpa data lama tanpa konfirmasi', () => {
    const kodeUsul = usulKodeToko(db, 'Apotek Wellings Tebet');
    assert.ok(/^[A-Z0-9]{2,14}$/.test(kodeUsul));

    const t88 = cocokkanToko(db, '88 fruit bintaro').hasil;
    assert.ok(!t88.alamat, '88 Fruit Bintaro awalnya belum punya alamat');
    const res1 = lengkapiToko(db, t88.id, { alamat: 'Jl. Bintaro Utama Sektor 9' }, { oleh: 'tester' });
    assert.equal(res1.ok, true);
    assert.equal(res1.toko.alamat, 'Jl. Bintaro Utama Sektor 9');

    // Coba ubah lagi tanpa timpa=true -> ditolak minta konfirmasi
    const res2 = lengkapiToko(db, t88.id, { alamat: 'Jl. Lain' }, { oleh: 'tester' });
    assert.equal(res2.ok, false);
    assert.equal(res2.butuh_konfirmasi_timpa, true);
  });

  it('T5 (BR-02 & BR-03): penomoran invoice, akhiran -1/-2, dan nomor DIBATALKAN tidak dipakai ulang', () => {
    const gelael = cocokkanToko(db, 'gelael mt haryono').hasil;
    const no1 = buatNomorInvoice(db, gelael.kode, '2026-11-21');
    assert.equal(no1, '2111/GELAELMT-INV/2026');

    // Simpan pengiriman pertama (AKTIF)
    db.prepare(`
      INSERT INTO pengiriman (tanggal, toko_id, gudang, no_inv, no_sj, subtotal, status, sumber)
      VALUES ('2026-11-21', ?, 'DEPOK', ?, ?, 100000, 'AKTIF', 'BOT')
    `).run(gelael.id, no1, no1);

    const no2 = buatNomorInvoice(db, gelael.kode, '2026-11-21');
    assert.equal(no2, '2111/GELAELMT-INV/2026-1');

    // Simpan pengiriman kedua lalu batalkan -> nomornya tidak boleh dipakai ulang!
    db.prepare(`
      INSERT INTO pengiriman (tanggal, toko_id, gudang, no_inv, no_sj, subtotal, status, sumber)
      VALUES ('2026-11-21', ?, 'DEPOK', ?, ?, 100000, 'DIBATALKAN', 'BOT')
    `).run(gelael.id, no2, no2);

    const no3 = buatNomorInvoice(db, gelael.kode, '2026-11-21');
    assert.equal(no3, '2111/GELAELMT-INV/2026-2');
  });
});
