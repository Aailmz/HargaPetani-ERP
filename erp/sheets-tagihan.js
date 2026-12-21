// Cermin tab "TAGIHAN" di Google Sheets: semua invoice terbit (1000 terbaru) dengan status bayar, tukar faktur,
// dan kwitansinya. Ditulis ulang utuh dengan jeda beberapa detik setiap ada perubahan invoice/pembayaran.

const sheets = require('../sheets');
const { LABEL_TUKAR_FAKTUR } = require('./pesanan');
const { LABEL_INVOICE_BAYAR, infoBayar } = require('./pembayaran');
const { tglDMY } = require('../utils');

const TAB_TAGIHAN = 'TAGIHAN';
const HEADER = ['No Invoice', 'Tanggal', 'Toko', 'Sales', 'No PO', 'No DO', 'Total', 'Terbayar', 'Menunggu Konfirmasi/Cair', 'Sisa', 'Status Bayar', 'Tukar Faktur', 'Tgl Tukar Faktur', 'No Kwitansi', 'Lunas'];
const JEDA_MS = 5000;

let timer = null;
let berjalan = Promise.resolve();

function barisSheet(db) {
  const rows = db
    .prepare(`
      SELECT iv.*, t.nama AS toko_nama, p.no_po, COALESCE(iv.sales_nama, p.sales_nama) AS sales_nama, COALESCE(iv.sales_nomor, p.sales_nomor) AS sales_nomor,
             COALESCE(pg.no_sj, (SELECT 'Konsinyasi ' || l.periode FROM konsinyasi_laporan l WHERE l.id = iv.laporan_id)) AS no_sj,
             (SELECT no_kwitansi FROM kwitansi k WHERE k.invoice_id = iv.id AND k.status = 'AKTIF' ORDER BY k.id DESC LIMIT 1) AS no_kwitansi
      FROM invoice iv
      JOIN toko t ON t.id = iv.toko_id
      LEFT JOIN pesanan p ON p.id = iv.pesanan_id
      LEFT JOIN pengiriman pg ON pg.id = iv.pengiriman_id
      WHERE iv.status = 'TERBIT'
      ORDER BY iv.id DESC LIMIT 1000
    `)
    .all();
  return rows.map((iv) => {
    const info = infoBayar(db, iv.id);
    return [
      iv.no_inv,
      tglDMY(iv.tanggal),
      iv.toko_nama,
      iv.sales_nama || iv.sales_nomor || '',
      iv.no_po || '',
      iv.no_sj || '',
      iv.subtotal,
      info.terbayar,
      info.menunggu,
      info.sisa,
      LABEL_INVOICE_BAYAR[info.status] || info.status,
      LABEL_TUKAR_FAKTUR[iv.tukar_faktur] || iv.tukar_faktur,
      iv.tf_tanggal ? tglDMY(iv.tf_tanggal) : '',
      iv.no_kwitansi || '',
      iv.lunas_at || '',
    ];
  });
}

async function tulisSekarang(db, api = sheets) {
  if (!api.sheetsAktif()) return false;
  await api.pastikanTab(TAB_TAGIHAN, HEADER);
  await api.tulisHeader(TAB_TAGIHAN, HEADER);
  await api.kosongkanIsi(TAB_TAGIHAN);
  const rows = barisSheet(db);
  if (rows.length) await api.tulisBanyak(TAB_TAGIHAN, rows);
  return true;
}

function jadwalkanSinkronTagihan(db, api = sheets) {
  if (!api.sheetsAktif()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    berjalan = berjalan
      .catch(() => {})
      .then(() => tulisSekarang(db, api))
      .catch((err) => console.error('❌ Sinkron tab TAGIHAN gagal:', err.message));
  }, JEDA_MS);
  if (timer.unref) timer.unref();
}

module.exports = { TAB_TAGIHAN, HEADER, barisSheet, tulisSekarang, jadwalkanSinkronTagihan };
