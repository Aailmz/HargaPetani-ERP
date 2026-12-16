const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { hitungStok, LABEL_STOK, PESAN_KODAU } = require('../erp/stok');
const { rekapPengiriman } = require('../erp/laporan');
const { cocokkanToko, cocokkanProduk } = require('../erp/match');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

describe('T6 & T11: Stok teoritis (BR-09) & Rekap pengiriman', () => {
  let tmpDir;
  let db;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-t611-'));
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

  it('T6 (BR-09): stok DEPOK cocok dengan acuan, berlabel teoritis, dan KODAU tidak bisa dihitung', () => {
    const depok = hitungStok(db, { gudang: 'DEPOK', cutoff: '2026-08-08' });
    assert.equal(depok.bisa_dihitung, true);
    assert.equal(depok.label, LABEL_STOK);

    const byNama = new Map(depok.items.map((i) => [i.produk, i]));
    assert.equal(byNama.get('Elowrie RTD Lemon Madu 250 Ml').teoritis, 290);
    assert.equal(byNama.get('Elowrie RTD Lemon Madu 500 Ml').teoritis, 122);
    assert.equal(byNama.get('Elowrie Pure Lemon 500 Ml').teoritis, 24);
    assert.equal(byNama.get('Elowrie RTD Lemon Madu 80 Ml').teoritis, 500);
    assert.equal(byNama.get('Elowrie Air Kelapa 500 Ml').teoritis, 108);
    assert.equal(byNama.get('Elowrie Air Kelapa 200 Ml').teoritis, 240);

    const kodau = hitungStok(db, { gudang: 'KODAU', cutoff: '2026-08-08' });
    assert.equal(kodau.bisa_dihitung, false);
    assert.equal(kodau.pesan, PESAN_KODAU);
  });

  it('T6 (BR-09): pengiriman sebelum cutoff dan pengiriman DIBATALKAN tidak mengurangi stok', () => {
    const gelael = cocokkanToko(db, 'gelael mt haryono').hasil;
    const lm250 = cocokkanProduk(db, 'lm 250').hasil;
    const awal = hitungStok(db, { gudang: 'DEPOK', produkId: lm250.id, cutoff: '2026-08-08' }).items[0].teoritis;

    // Tambah pengiriman sebelum cutoff (2026-08-01) -> tidak boleh mengurangi stok
    const rOld = db
      .prepare(`
        INSERT INTO pengiriman (tanggal, toko_id, gudang, no_inv, subtotal, status, sumber)
        VALUES ('2026-08-01', ?, 'DEPOK', '0108/GELAELMT/INV2026', 190000, 'AKTIF', 'BOT')
      `)
      .run(gelael.id);
    db.prepare(`
      INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, satuan, harga, total)
      VALUES (?, ?, 10, 'Botol', 19000, 190000)
    `).run(rOld.lastInsertRowid, lm250.id);

    // Tambah pengiriman DIBATALKAN setelah cutoff -> tidak boleh mengurangi stok
    const rBatal = db
      .prepare(`
        INSERT INTO pengiriman (tanggal, toko_id, gudang, no_inv, subtotal, status, sumber)
        VALUES ('2026-09-10', ?, 'DEPOK', '1009/GELAELMT/INV2026', 190000, 'DIBATALKAN', 'BOT')
      `)
      .run(gelael.id);
    db.prepare(`
      INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, satuan, harga, total)
      VALUES (?, ?, 10, 'Botol', 19000, 190000)
    `).run(rBatal.lastInsertRowid, lm250.id);

    const sesudah = hitungStok(db, { gudang: 'DEPOK', produkId: lm250.id, cutoff: '2026-08-08' }).items[0].teoritis;
    assert.equal(sesudah, awal);
  });

  it('T11: rekapPengiriman per toko, per periode September, dan per produk', () => {
    const gelael = cocokkanToko(db, 'gelael mt haryono').hasil;
    const rGelael = rekapPengiriman(db, { tokoId: gelael.id });
    assert.ok(rGelael.ringkasan.total_pengiriman > 0);
    assert.ok(rGelael.ringkasan.total_qty > 0);

    const rSep = rekapPengiriman(db, { dari: '2026-09-01', sampai: '2026-09-30', kelompok: 'toko' });
    assert.ok(rSep.ringkasan.total_pengiriman > 0);
    assert.ok(rSep.baris.length > 0);

    const rProd = rekapPengiriman(db, { kelompok: 'produk' });
    assert.ok(rProd.baris.length >= 5);
  });
});
