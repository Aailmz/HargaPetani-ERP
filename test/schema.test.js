const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');

describe('T1: Skema ERP SQLite', () => {
  it('membuat semua tabel ERP dan seed gudang, idempoten saat dipanggil dua kali', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    // Buat tabel entri minimal karena pengiriman mereferensikan entri(id)
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');

    schema.init(db);
    // Panggil kedua kali tidak boleh error
    schema.init(db);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);

    const expected = [
      'gudang',
      'toko',
      'toko_alias',
      'produk',
      'produk_alias',
      'harga',
      'pengiriman',
      'pengiriman_item',
      'stok_masuk',
      'stok_awal',
      'nomor_urut',
      'draft_pengiriman',
      'log_perubahan',
    ];
    for (const t of expected) {
      assert.ok(tables.includes(t), `Tabel ${t} harus ada`);
    }

    const gudang = db.prepare('SELECT kode FROM gudang ORDER BY kode').all().map((r) => r.kode);
    assert.deepEqual(gudang, ['DEPOK', 'KODAU']);

    db.close();
  });
});
