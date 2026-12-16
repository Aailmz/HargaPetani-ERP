const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  TAB_RINCIAN,
  TAB_STOCK_PROFIT,
  catatPengirimanKeSheets,
  batalkanPengirimanDiSheets,
} = require('../erp/sheets-sync');

describe('T9: Sinkron langsung ke tab Excel (RINCIAN PENGIRIMAN & STOCK & PROFIT)', () => {
  it('tanpa kredensial dilewati tanpa error', async () => {
    const fakeOff = { sheetsAktif: () => false };
    const r1 = await catatPengirimanKeSheets({}, {}, [], { sheets: fakeOff });
    const r2 = await batalkanPengirimanDiSheets({}, {}, [], { sheets: fakeOff });
    assert.equal(r1.dilewati, true);
    assert.equal(r2.dilewati, true);
  });

  it('menulis di baris kosong sebelum SUM pada RINCIAN PENGIRIMAN dan update ADD STOCK di STOCK & PROFIT', async () => {
    const writes = [];
    let stockCellAu5 = 10;
    let stockCellAu6 = 0;

    const fakeSheets = {
      sheetsAktif: () => true,
      async bacaRange(tab, range) {
        if (tab === TAB_RINCIAN && range.startsWith('D2:I')) {
          return [
            ['FM CIKARANG', 'Produk A', 12, 'Botol', 27000, '=H2*F2'], // baris 2 terisi
            ['', '', '', '', '', '=H3*F3'], // baris 3 kosong (target!)
            ['', '', '', '', '', '=H4*F4'], // baris 4 kosong
            ['', '', '', '', '', '=SUM(I2:I4)'], // baris 5 SUM
          ];
        }
        if (tab === TAB_RINCIAN && range.startsWith('K2:L')) {
          return [
            ['0210/FMC/INV2026', '0210/FMC/INV2026'],
            ['2111/GELAELMT/INV2026', '2111/GELAELMT/INV2026'],
            ['2111/GELAELMT/INV2026', '2111/GELAELMT/INV2026'],
          ];
        }
        if (tab === TAB_STOCK_PROFIT && range.startsWith('C5:K')) {
          return [
            ['GELAEL MT HARYONO', '', '', '', '', '', '', '', 'Elowrie RTD Lemon Madu 500 Ml'], // baris 5
            ['GELAEL MT HARYONO', '', '', '', '', '', '', '', 'Elowrie Pure Lemon  250 Ml'], // baris 6 (spasi ganda)
          ];
        }
        if (tab === TAB_STOCK_PROFIT && range === 'AU5') return [[stockCellAu5]];
        if (tab === TAB_STOCK_PROFIT && range === 'AU6') return [[stockCellAu6]];
        return [];
      },
      async tulisRange(tab, range, values) {
        writes.push({ tab, range, values });
        if (tab === TAB_STOCK_PROFIT && range === 'AU5') stockCellAu5 = values[0][0];
        if (tab === TAB_STOCK_PROFIT && range === 'AU6') stockCellAu6 = values[0][0];
      },
      async sisipBaris() {
        throw new Error('Tidak perlu sisip baris karena masih ada 2 baris kosong sebelum SUM');
      },
    };

    const pg = {
      tanggal: '2026-11-21',
      no_po_toko: 'PO-0000-202611-02630',
      no_inv: '2111/GELAELMT/INV2026',
      no_sj: '2111/GELAELMT/INV2026',
      gudang: 'DEPOK',
    };
    const toko = { nama: 'GELAEL MT HARYONO' };
    const items = [
      { produk: 'Elowrie RTD Lemon Madu 500 Ml', qty: 12, harga: 35000 },
      { produk: 'Elowrie Pure Lemon 250 Ml', qty: 24, harga: 35000 },
    ];

    const resKirim = await catatPengirimanKeSheets(pg, toko, items, { sheets: fakeSheets });
    assert.equal(resKirim.dilewati, false);
    assert.equal(resKirim.rincian_baris_awal, 3);
    assert.equal(resKirim.rincian_baris_akhir, 4);

    // Cek rumus TOTAL =H3*F3 dan =H4*F4 tetap dipakai
    const wRincian = writes.find((w) => w.tab === TAB_RINCIAN);
    assert.equal(wRincian.range, 'A3:N4');
    assert.equal(wRincian.values[0][1], '21 Nov 2026');
    assert.equal(wRincian.values[0][2], 'NOVEMBER');
    assert.equal(wRincian.values[0][8], '=H3*F3');
    assert.equal(wRincian.values[1][8], '=H4*F4');

    // Cek ADD STOCK November (kolom AU) bertambah
    assert.equal(stockCellAu5, 22);
    assert.equal(stockCellAu6, 24);

    // Uji pembatalan: QTY -> 0, NO INV -> [BATAL], ADD STOCK berkurang kembali
    const resBatal = await batalkanPengirimanDiSheets(pg, toko, items, { sheets: fakeSheets });
    assert.deepEqual(resBatal.baris_dibatalkan, [3, 4]);
    assert.equal(stockCellAu5, 10);
    assert.equal(stockCellAu6, 0);
  });
});
