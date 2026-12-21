// Cermin tab "PESANAN" di Google Sheets: ditulis ulang utuh (500 PO terbaru) setiap ada perubahan,
// ditunda beberapa detik supaya perubahan beruntun cukup sekali tulis. Dilewati kalau Sheets tidak aktif.

const sheets = require('../sheets');
const { LABEL_STATUS } = require('./pesanan');
const { tglDMY } = require('../utils');

const TAB_PESANAN = 'PESANAN';
const HEADER = ['No PO', 'Tanggal PO', 'Tanggal Kirim', 'Toko', 'Sales', 'Item', 'Total', 'Status', 'Disetujui oleh', 'No PO Toko', 'Gudang', 'Catatan', 'Diperbarui'];
const JEDA_MS = 5000;

let timer = null;
let berjalan = Promise.resolve();

function barisSheet(db) {
  const rows = db
    .prepare(`
      SELECT p.*, t.nama AS toko_nama FROM pesanan p JOIN toko t ON t.id = p.toko_id
      ORDER BY p.id DESC LIMIT 500
    `)
    .all();
  const itemStmt = db.prepare(`
    SELECT pi.qty, pi.harga, pr.nama AS produk FROM pesanan_item pi JOIN produk pr ON pr.id = pi.produk_id
    WHERE pi.pesanan_id = ? ORDER BY pi.id
  `);
  return rows.map((p) => [
    p.no_po,
    tglDMY(p.tanggal_po),
    tglDMY(p.tanggal_kirim),
    p.toko_nama,
    p.sales_nama || p.sales_nomor || '',
    itemStmt.all(p.id).map((it) => `${it.produk} ${it.qty} x ${it.harga}`).join('; '),
    p.subtotal,
    LABEL_STATUS[p.status] || p.status,
    p.disetujui_oleh || '',
    p.no_po_toko || '',
    p.gudang,
    p.catatan || '',
    p.updated_at || p.created_at || '',
  ]);
}

async function tulisSekarang(db, api = sheets) {
  if (!api.sheetsAktif()) return false;
  await api.pastikanTab(TAB_PESANAN, HEADER);
  await api.tulisHeader(TAB_PESANAN, HEADER);
  await api.kosongkanIsi(TAB_PESANAN);
  const rows = barisSheet(db);
  if (rows.length) await api.tulisBanyak(TAB_PESANAN, rows);
  return true;
}

/** Jadwalkan tulis ulang tab PESANAN. Aman dipanggil berkali-kali. */
function jadwalkanSinkronPesanan(db, api = sheets) {
  if (!api.sheetsAktif()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    berjalan = berjalan
      .catch(() => {})
      .then(() => tulisSekarang(db, api))
      .catch((err) => console.error('❌ Sinkron tab PESANAN gagal:', err.message));
  }, JEDA_MS);
  if (timer.unref) timer.unref();
}

module.exports = { TAB_PESANAN, HEADER, barisSheet, tulisSekarang, jadwalkanSinkronPesanan };
