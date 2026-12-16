const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

describe('T3: Impor Excel idempoten & konsistensi data', () => {
  it('idempoten saat dijalankan dua kali, tidak ada satuan Pouch, dan stok sesuai acuan', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-import-test-'));
    const db = new Database(path.join(tmpDir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);

    try {
      const res1 = await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });
      const res2 = await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });

      // Idempoten: jumlah baris di semua tabel sama persis
      assert.deepEqual(res1.ringkasan, res2.ringkasan);
      assert.ok(res1.ringkasan.toko > 100);
      assert.ok(res1.ringkasan.pengiriman > 200);
      assert.ok(res1.ringkasan.pengiriman_item > 300);
      assert.equal(res1.ringkasan.stok_masuk, 32);

      // Tidak ada satuan Pouch (BR-04)
      const pouch = db
        .prepare("SELECT COUNT(*) AS c FROM pengiriman_item WHERE lower(satuan) = 'pouch'")
        .get().c;
      assert.equal(pouch, 0);

      // Tidak ada pengiriman tanpa toko
      const tanpaToko = db.prepare('SELECT COUNT(*) AS c FROM pengiriman WHERE toko_id IS NULL').get().c;
      assert.equal(tanpaToko, 0);

      // Cek seed alamat & nama_dokumen Gelael
      const gelael = db.prepare("SELECT * FROM toko WHERE kode = 'GELAELMT'").get();
      assert.ok(gelael, 'Gelael MT Haryono harus punya kode GELAELMT');
      assert.equal(gelael.nama_dokumen, 'GELAEL SUPERMARKET MT HARYONO');
      assert.ok(gelael.alamat && gelael.alamat.includes('Tebet'));

      // Cek angka stok masuk semua 8 produk cocok persis dengan PRD 9.6
      for (const s of res2.stokPerbandingan) {
        assert.equal(s.hasilMasuk, s.masuk, `Masuk ${s.nama} harus cocok`);
      }

      // Cek import-report.md terbuat
      assert.ok(fs.existsSync(res2.reportPath));
      const md = fs.readFileSync(res2.reportPath, 'utf8');
      assert.ok(md.includes('Perbandingan Stok Teoritis DEPOK vs Acuan PRD 9.6'));
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
