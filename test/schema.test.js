const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const T = require('../komunikasi/tugas');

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

  it('tugas lama dapat nomor per bulan dibuat sekali saja, dan nomor T lamanya tetap dikenali', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);
    // kembalikan ke bentuk sebelum ada nomor per bulan
    db.exec('DROP INDEX idx_tugas_nomor');
    for (const k of ['periode', 'nomor', 'nomor_lama']) db.exec(`ALTER TABLE tugas DROP COLUMN ${k}`);
    const ins = db.prepare("INSERT INTO tugas (isi, untuk_nomor, dari_nomor, created_at) VALUES (?, '1', '2', ?)");
    for (const [isi, waktu] of [['a', '2026-11-29 10:00'], ['b', '2026-11-30 10:00'], ['c', '2026-12-01 08:00'], ['d', '2026-12-05 08:00']]) ins.run(isi, waktu);

    const nomor = () => db.prepare('SELECT * FROM tugas ORDER BY id').all().map(T.formatId);
    schema.init(db);
    assert.deepEqual(nomor(), ['nov-01', 'nov-02', 'des-01', 'des-02']);
    const baru = T.buatTugas(db, { isi: 'e', untuk: { nomor: '1' }, dari: { nomor: '2' } }, new Date('2026-12-28T10:00:00+07:00'));
    schema.init(db);
    assert.deepEqual(nomor(), ['nov-01', 'nov-02', 'des-01', 'des-02', 'des-03']);
    assert.equal(T.cariNomor(db, 'T3').isi, 'c');
    assert.equal(T.cariNomor(db, `T${baru.id}`), null);
    db.close();
  });
});
