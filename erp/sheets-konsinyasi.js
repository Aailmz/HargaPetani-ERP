// Tahap 5: cermin tab "TITIPAN" (sisa titipan konsinyasi per toko & produk) dan "RETUR" (beserta invoice yang dipotong) di Google Sheets.
// Ditulis ulang utuh dengan jeda beberapa detik setiap ada perubahan DO konsinyasi, laporan penjualan, atau retur.

const sheets = require('../sheets');
const kons = require('./konsinyasi');
const { tglDMY } = require('../utils');

const TAB_TITIPAN = 'TITIPAN';
const TAB_RETUR = 'RETUR';
const HEADER_TITIPAN = ['Toko', 'Sales', 'Produk', 'Diterima', 'Terjual', 'Retur', 'Sisa Titipan', 'Nilai Sisa', 'Titipan Tertua', 'Umur (hari)', 'Laporan Terakhir'];
const HEADER_RETUR = ['No Retur', 'Tanggal', 'Toko', 'Produk', 'Qty', 'Kondisi', 'Nilai', 'Potong Invoice', 'Status', 'Gudang', 'Alasan', 'Laporan', 'Dicatat', 'Diterima Gudang'];
const JEDA_MS = 5000;

let timer = null;
let berjalan = Promise.resolve();

function barisTitipan(db, refDate = new Date()) {
  const rows = [];
  for (const t of kons.daftarTitipan(db, { semua: true }, refDate)) {
    for (const p of t.produk) {
      rows.push([
        t.toko_nama,
        t.sales_nama || t.sales_nomor || '',
        p.produk,
        p.diterima,
        p.terjual,
        p.retur,
        p.sisa,
        p.nilai,
        p.tertua ? tglDMY(p.tertua) : '',
        p.tertua ? kons.umurHari(p.tertua, refDate) : '',
        t.laporan_terakhir ? `${t.laporan_terakhir.no_lap} (${kons.labelPeriode(t.laporan_terakhir.periode)})` : '',
      ]);
    }
  }
  return rows;
}

function barisRetur(db) {
  const ids = db.prepare('SELECT id FROM retur ORDER BY id DESC LIMIT 1000').all();
  const rows = [];
  for (const { id } of ids) {
    const r = kons.getRetur(db, id);
    for (const it of r.items) {
      rows.push([
        r.no_retur,
        tglDMY(r.tanggal),
        r.toko_nama,
        it.produk,
        it.qty,
        kons.LABEL_KONDISI[it.kondisi] || it.kondisi,
        it.nilai,
        r.potongan.map((p) => p.no_inv).join(', '),
        kons.LABEL_STATUS_RETUR[r.status] || r.status,
        r.gudang,
        r.alasan_batal ? `${r.alasan || ''} (batal: ${r.alasan_batal})` : r.alasan || '',
        r.no_lap || '',
        r.dicatat_nama || r.dicatat_nomor || '',
        r.tanggal_terima ? `${tglDMY(r.tanggal_terima)}${r.diterima_nama ? ` · ${r.diterima_nama}` : ''}` : '',
      ]);
    }
  }
  return rows;
}

async function tulisTab(api, tab, header, rows) {
  await api.pastikanTab(tab, header);
  await api.tulisHeader(tab, header);
  await api.kosongkanIsi(tab);
  if (rows.length) await api.tulisBanyak(tab, rows);
}

async function tulisSekarang(db, api = sheets) {
  if (!api.sheetsAktif()) return false;
  await tulisTab(api, TAB_TITIPAN, HEADER_TITIPAN, barisTitipan(db));
  await tulisTab(api, TAB_RETUR, HEADER_RETUR, barisRetur(db));
  return true;
}

function jadwalkanSinkronKonsinyasi(db, api = sheets) {
  if (!api.sheetsAktif()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    berjalan = berjalan
      .catch(() => {})
      .then(() => tulisSekarang(db, api))
      .catch((err) => console.error('❌ Sinkron tab TITIPAN/RETUR gagal:', err.message));
  }, JEDA_MS);
  if (timer.unref) timer.unref();
}

module.exports = { TAB_TITIPAN, TAB_RETUR, HEADER_TITIPAN, HEADER_RETUR, barisTitipan, barisRetur, tulisSekarang, jadwalkanSinkronKonsinyasi };
