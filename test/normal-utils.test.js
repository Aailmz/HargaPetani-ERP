const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { normalTeks, skorKemiripan } = require('../erp/normal');
const { rupiah, tglDMY, ddmm, parseTanggalIndo } = require('../utils');

describe('T2: Utilitas dan normalisasi teks', () => {
  it('normalTeks menyeragamkan spasi ganda, huruf besar/kecil, tanda baca, pt, dan ml', () => {
    assert.equal(normalTeks('Pure Lemon  250 Ml'), normalTeks('pure lemon 250 ml'));
    assert.equal(normalTeks('Elowrie RTD Lemon Madu 250ML'), 'elowrie rtd lemon madu 250 ml');
    assert.equal(normalTeks('PT. Duta Cahaya Sukses (Alam Sutera)'), 'duta cahaya sukses alam sutera');
    assert.ok(skorKemiripan('GELAEL MT HARYONO', 'GELAEL MT HARYOMO') >= 0.75);
  });

  it('rupiah memformat angka dengan titik ribuan tanpa awalan Rp', () => {
    assert.equal(rupiah(1260000), '1.260.000');
    assert.equal(rupiah(35000), '35.000');
    assert.equal(rupiah(0), '0');
    assert.equal(rupiah(-24), '-24');
    assert.equal(rupiah(27045.4), '27.045');
  });

  it('tglDMY dan ddmm memformat tanggal dengan benar', () => {
    assert.equal(tglDMY('2026-11-21'), '21/11/2026');
    assert.equal(ddmm('2026-11-21'), '2111');
    assert.equal(ddmm(new Date('2026-11-21T00:00:00.000Z')), '2111');
  });

  it('parseTanggalIndo membaca format teks Indonesia, slash, Excel Date, dan relatif', () => {
    const ref = new Date('2026-11-21T05:00:00.000Z'); // 21 Nov 2026 12:00 WIB
    assert.equal(parseTanggalIndo('6 Mei 2026', ref), '2026-05-06');
    assert.equal(parseTanggalIndo('09 Juni 2026', ref), '2026-06-09');
    assert.equal(parseTanggalIndo('1-Sep-26', ref), '2026-09-01');
    assert.equal(parseTanggalIndo('2 Okt 2026', ref), '2026-10-02');
    assert.equal(parseTanggalIndo('21/11/2026', ref), '2026-11-21');
    assert.equal(parseTanggalIndo('21 nov', ref), '2026-11-21');
    assert.equal(parseTanggalIndo('hari ini', ref), '2026-11-21');
    assert.equal(parseTanggalIndo('kemarin', ref), '2026-11-20');
    assert.equal(parseTanggalIndo(new Date('2026-09-01T00:00:00.000Z'), ref), '2026-09-01');
    assert.equal(parseTanggalIndo('tidak valid', ref), null);
  });
});
