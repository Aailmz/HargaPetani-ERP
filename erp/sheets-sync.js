// Sinkronisasi langsung ke tab Excel asli di Google Sheets:
// 1. RINCIAN PENGIRIMAN: tulis di baris kosong pertama sebelum baris SUM, format 14 kolom persis Excel.
// 2. STOCK & PROFIT: tambah/kurang 1 sel ADD STOCK pada baris (NAMA TOKO, PRODUCK) & bulan yang sesuai,
//    tanpa menyentuh rumus STOCK AKHIR / PROFIT / KLAIM.
// Jika kredensial Google tidak aktif, dilewati tanpa error.

const sheets = require('../sheets');
const { normalTeks } = require('./normal');

const TAB_RINCIAN = 'RINCIAN PENGIRIMAN';
const TAB_STOCK_PROFIT = 'STOCK & PROFIT';

// Peta nomor bulan (1..12) ke kolom ADD STOCK di tab STOCK & PROFIT
const KOLOM_ADD_STOCK = {
  5: 'Q',   // MEI
  6: 'V',   // JUNI
  7: 'AA',  // JULI
  8: 'AF',  // AGUSTUS
  9: 'AK',  // SEPTEMBER
  10: 'AP', // OKTOBER
  11: 'AU', // NOVEMBER
  12: 'AZ', // DESEMBER
};

const BULAN_PENUH = [
  '', 'JANUARI', 'FEBRUARI', 'MARET', 'APRIL', 'MEI', 'JUNI',
  'JULI', 'AGUSTUS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DESEMBER',
];
const BULAN_SINGKAT = [
  '', 'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

function formatTanggalRincian(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return String(iso || '');
  return `${d} ${BULAN_SINGKAT[m] || m} ${y}`;
}

function formatBulanRincian(iso) {
  const m = Number(String(iso || '').slice(5, 7));
  return BULAN_PENUH[m] || '';
}

function deteksiTargetBarisRincian(rowsDToI) {
  let barisSum = null;
  let barisKosongPertama = null;

  for (let i = 0; i < rowsDToI.length; i++) {
    const rowNum = i + 2; // mulai dari baris 2
    const row = rowsDToI[i] || [];
    const namaToko = String(row[0] ?? '').trim(); // kolom D (index 0 dari D:I)
    const kolI = String(row[5] ?? '').trim().toUpperCase(); // kolom I (index 5 dari D:I)

    if (kolI.startsWith('=SUM(')) {
      barisSum = rowNum;
      break;
    }
    if (!namaToko && barisKosongPertama === null) {
      barisKosongPertama = rowNum;
    }
  }

  if (barisKosongPertama === null) {
    barisKosongPertama = barisSum !== null ? barisSum : rowsDToI.length + 2;
  }

  return { barisKosongPertama, barisSum };
}

/**
 * Update sel ADD STOCK di tab STOCK & PROFIT sebesar deltaQty (+qty saat kirim, -qty saat batal).
 */
async function updateAddStock(sheetsApi, tanggalIso, tokoNama, items, tanda = 1) {
  const bulan = Number(String(tanggalIso || '').slice(5, 7));
  const kol = KOLOM_ADD_STOCK[bulan];
  if (!kol) return { diupdate: [], dilewati: ['Bulan di luar rentang Mei-Desember di STOCK & PROFIT'] };

  const rows = await sheetsApi.bacaRange(TAB_STOCK_PROFIT, 'C5:K500', 'UNFORMATTED_VALUE');
  const tokoNorm = normalTeks(tokoNama);

  const diupdate = [];
  const tidakKetemu = [];

  for (const it of items) {
    const prodNorm = normalTeks(it.produk || it.produk_nama || '');
    let targetRow = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      const rToko = normalTeks(r[0]); // C
      const rProd = normalTeks(r[8]); // K
      if (rToko === tokoNorm && rProd === prodNorm) {
        targetRow = i + 5;
        break;
      }
    }

    if (!targetRow) {
      tidakKetemu.push(`${tokoNama} / ${it.produk || it.produk_nama}`);
      continue;
    }

    const curArr = await sheetsApi.bacaRange(TAB_STOCK_PROFIT, `${kol}${targetRow}`, 'UNFORMATTED_VALUE');
    const curVal = Number(curArr?.[0]?.[0]) || 0;
    const nextVal = Math.max(0, curVal + tanda * Number(it.qty || 0));
    await sheetsApi.tulisRange(TAB_STOCK_PROFIT, `${kol}${targetRow}`, [[nextVal]], 'USER_ENTERED');
    diupdate.push({ baris: targetRow, kolom: kol, sebelum: curVal, sesudah: nextVal });
  }

  return { diupdate, tidakKetemu };
}

/**
 * Catat pengiriman baru langsung ke RINCIAN PENGIRIMAN + update ADD STOCK di STOCK & PROFIT.
 */
async function catatPengirimanKeSheets(pengiriman, toko, items, opts = {}) {
  const sheetsApi = opts.sheets || sheets;
  if (!sheetsApi.sheetsAktif()) {
    return { dilewati: true, alasan: 'Kredensial Google Sheets tidak aktif' };
  }

  // 1. Tulis ke RINCIAN PENGIRIMAN di baris kosong pertama sebelum baris SUM
  const rowsDToI = await sheetsApi.bacaRange(TAB_RINCIAN, 'D2:I1000', 'FORMULA');
  const { barisKosongPertama, barisSum } = deteksiTargetBarisRincian(rowsDToI);

  if (barisSum !== null) {
    const ruangTersedia = barisSum - barisKosongPertama;
    if (ruangTersedia < items.length) {
      await sheetsApi.sisipBaris(TAB_RINCIAN, barisSum, items.length - ruangTersedia);
    }
  }

  const tglStr = formatTanggalRincian(pengiriman.tanggal);
  const blnStr = formatBulanRincian(pengiriman.tanggal);
  const barisTulis = items.map((it, idx) => {
    const rNum = barisKosongPertama + idx;
    return [
      '', // A: NO (dibiarkan kosong seperti baris eksisting)
      tglStr, // B: TANGGAL PENGIRIMAN
      blnStr, // C: BULAN
      toko.nama, // D: NAMA TOKO
      it.produk || it.produk_nama || '', // E: PRODUK
      it.qty, // F: QTY
      'Botol', // G: SATUAN (BR-04)
      it.harga, // H: HARGA
      `=H${rNum}*F${rNum}`, // I: TOTAL (rumus persis Excel)
      pengiriman.no_po_toko || '', // J: NO PO
      pengiriman.no_sj || pengiriman.no_inv || '', // K: NO SJ
      pengiriman.no_inv || '', // L: NO INV
      '', // M: NO. KWITANSI
      pengiriman.gudang || 'DEPOK', // N: STOCK GUDANG
    ];
  });

  const endRow = barisKosongPertama + barisTulis.length - 1;
  await sheetsApi.tulisRange(
    TAB_RINCIAN,
    `A${barisKosongPertama}:N${endRow}`,
    barisTulis,
    'USER_ENTERED'
  );

  if (opts.db && pengiriman.id) {
    try {
      opts.db.prepare('UPDATE pengiriman SET sheet_row = ? WHERE id = ?').run(barisKosongPertama, pengiriman.id);
    } catch {
      /* abaikan */
    }
  }

  // 2. Update ADD STOCK di STOCK & PROFIT
  const hasilStock = await updateAddStock(sheetsApi, pengiriman.tanggal, toko.nama, items, +1);

  return {
    dilewati: false,
    rincian_baris_awal: barisKosongPertama,
    rincian_baris_akhir: endRow,
    stock_profit: hasilStock,
  };
}

/**
 * Batalkan pengiriman di Google Sheets:
 * - RINCIAN PENGIRIMAN: set QTY = 0 dan tandai NO INV dengan "[BATAL] " (tidak menggeser baris/SUM).
 * - STOCK & PROFIT: kurangi ADD STOCK sebesar qty yang dibatalkan.
 */
async function batalkanPengirimanDiSheets(pengiriman, toko, items, opts = {}) {
  const sheetsApi = opts.sheets || sheets;
  if (!sheetsApi.sheetsAktif()) {
    return { dilewati: true, alasan: 'Kredensial Google Sheets tidak aktif' };
  }

  const noTarget = String(pengiriman.no_inv || pengiriman.no_sj || '').trim();
  const barisDibatalkan = [];

  if (noTarget) {
    const rows = await sheetsApi.bacaRange(TAB_RINCIAN, 'K2:L1000', 'UNFORMATTED_VALUE');
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      const noSj = String(r[0] ?? '').trim();
      const noInv = String(r[1] ?? '').trim();
      if (noInv === noTarget || noSj === noTarget) {
        const rowNum = i + 2;
        await sheetsApi.tulisRange(TAB_RINCIAN, `F${rowNum}`, [[0]], 'USER_ENTERED');
        await sheetsApi.tulisRange(TAB_RINCIAN, `L${rowNum}`, [[`[BATAL] ${noTarget}`]], 'USER_ENTERED');
        barisDibatalkan.push(rowNum);
      }
    }
  }

  const hasilStock = await updateAddStock(sheetsApi, pengiriman.tanggal, toko.nama, items, -1);

  return {
    dilewati: false,
    baris_dibatalkan: barisDibatalkan,
    stock_profit: hasilStock,
  };
}

module.exports = {
  TAB_RINCIAN,
  TAB_STOCK_PROFIT,
  KOLOM_ADD_STOCK,
  formatTanggalRincian,
  formatBulanRincian,
  deteksiTargetBarisRincian,
  catatPengirimanKeSheets,
  batalkanPengirimanDiSheets,
};
