// Tahap 5: konsinyasi dan retur.
// Toko konsinyasi ditagih saat barang diterima (invoice per DO, sama seperti beli putus); bedanya di skema bayar:
// barangnya titipan, tukar faktur baru setelah titipan DO itu habis (terjual/rusak), dan barang yang diretur
// memotong invoice DO asalnya. Titipan dihitung per DO: diterima - retur (tercatat per DO) - terjual (FIFO, DO paling lama dulu).
// Laporan penjualan per periode (asumsi: bulanan) dari sales/BMA hanya untuk memantau titipan: terjual, rusak, atau sisa di rak.
// Yang rusak jadi retur. Retur juga bisa dicatat terpisah (kedaluwarsa, ditarik); barang LAYAK masuk stok gudang saat diterima gudang.

const { getTokoById, logPerubahan } = require('./master');
const { cocokkanProduk } = require('./match');
const { normalNomor, punyaPeran } = require('./pengguna');
const { BULAN, labelPeriode } = require('./invoice');
const { NAMA_ONGKIR } = require('./satuan');
const { rupiah, tglDMY, hariIniWIB } = require('../utils');

const STATUS_RETUR = { DICATAT: 'DICATAT', DITERIMA: 'DITERIMA', DIBATALKAN: 'DIBATALKAN' };
const LABEL_STATUS_RETUR = { DICATAT: 'menunggu diambil ke gudang', DITERIMA: 'sudah diterima gudang', DIBATALKAN: 'dibatalkan' };
const KONDISI = { RUSAK: 'RUSAK', LAYAK: 'LAYAK' };
const LABEL_KONDISI = { RUSAK: 'rusak', LAYAK: 'layak jual' };
const PETUNJUK_RETUR = 'Balas pesan ini *sudah diterima* kalau barang retur sudah sampai gudang (sebut gudangnya kalau beda).';

// ========== PERIODE ==========

function geserBulan(periode, delta) {
  const [y, m] = periode.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function bulanIni(refDate = new Date()) {
  return hariIniWIB(refDate).slice(0, 7);
}

/** Bawaan: sampai tanggal 10 dianggap melapor bulan lalu, sesudahnya bulan berjalan. */
function periodeDefault(refDate = new Date()) {
  const hari = Number(hariIniWIB(refDate).slice(8, 10));
  return hari <= 10 ? geserBulan(bulanIni(refDate), -1) : bulanIni(refDate);
}

const NAMA_BULAN = BULAN.map((b) => b.toLowerCase());
const ALIAS_BULAN = { jan: 1, feb: 2, peb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, nop: 11, des: 12, dec: 12 };

/** "november", "nov 2026", "2026-11", "11/2026", "bulan lalu", "bulan ini" -> "YYYY-MM". Kosong = periodeDefault. */
function parsePeriode(input, refDate = new Date()) {
  if (input == null || String(input).trim() === '') return periodeDefault(refDate);
  const s = String(input).trim().toLowerCase();
  const kini = bulanIni(refDate);
  if (/bulan\s+(lalu|kemarin|kemaren)/.test(s)) return geserBulan(kini, -1);
  if (/bulan\s+ini/.test(s)) return kini;
  let m = s.match(/^(\d{4})-(\d{1,2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[/-](\d{4})$/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]}-${m[1].padStart(2, '0')}`;
  const kata = s.match(/[a-z]+/g) || [];
  let bulan = null;
  for (const k of kata) {
    const i = NAMA_BULAN.indexOf(k);
    if (i >= 0) bulan = i + 1;
    else if (ALIAS_BULAN[k.slice(0, 3)] && k.length >= 3) bulan = ALIAS_BULAN[k.slice(0, 3)];
    if (bulan) break;
  }
  if (!bulan) return null;
  const th = s.match(/\b(\d{4})\b/) || s.match(/'(\d{2})\b/);
  let tahun = th ? Number(th[1].length === 2 ? `20${th[1]}` : th[1]) : Number(kini.slice(0, 4));
  if (!th && bulan > Number(kini.slice(5, 7))) tahun -= 1;
  return `${tahun}-${String(bulan).padStart(2, '0')}`;
}

// ========== PEMILIK TOKO ==========

/** Sales yang pernah memegang PO toko ini, terbaru dulu. */
function salesToko(db, tokoId) {
  return db
    .prepare(`
      SELECT sales_nomor AS nomor, sales_nama AS nama, MAX(id) AS terakhir FROM pesanan
      WHERE toko_id = ? AND sales_nomor IS NOT NULL AND status NOT IN ('DIBATALKAN', 'DITOLAK')
      GROUP BY sales_nomor ORDER BY terakhir DESC
    `)
    .all(tokoId);
}

function milikSales(db, tokoId, nomor) {
  return !!nomor && salesToko(db, tokoId).some((s) => s.nomor === nomor);
}

// ========== TITIPAN (PER DO) ==========

/**
 * Titipan satu toko: batch = baris DO konsinyasi yang sudah diterima (beserta invoicenya).
 * Retur tercatat per DO; terjual dikurangkan FIFO (DO paling lama dulu).
 */
function batchTitipan(db, tokoId) {
  const batches = db
    .prepare(`
      SELECT pi.id AS item_id, pi.produk_id, pr.nama AS produk, pi.qty, pi.harga, pg.id AS pengiriman_id, pg.no_sj, pg.gudang,
             pg.pesanan_id, COALESCE(pg.tanggal_terima, pg.tanggal) AS tanggal,
             (SELECT iv.id FROM invoice iv WHERE iv.pengiriman_id = pg.id AND iv.status = 'TERBIT' ORDER BY iv.id DESC LIMIT 1) AS invoice_id
      FROM pengiriman_item pi
      JOIN pengiriman pg ON pg.id = pi.pengiriman_id
      JOIN produk pr ON pr.id = pi.produk_id
      WHERE pg.toko_id = ? AND pg.status = 'AKTIF' AND pg.konsinyasi = 1 AND pg.status_kirim = 'DITERIMA' AND pi.qty > 0
        AND pi.harga > 0 AND pr.nama <> '${NAMA_ONGKIR}' -- sample gratis dan ongkir bukan titipan
      ORDER BY tanggal, pg.id, pi.id
    `)
    .all(tokoId)
    .map((b) => ({ ...b, sisa: b.qty }));
  const terjual = new Map(
    db
      .prepare(`
        SELECT li.produk_id, SUM(li.terjual) AS q FROM konsinyasi_laporan_item li
        JOIN konsinyasi_laporan l ON l.id = li.laporan_id
        WHERE l.toko_id = ? AND l.status = 'AKTIF' GROUP BY li.produk_id
      `)
      .all(tokoId)
      .map((r) => [r.produk_id, r.q])
  );
  const returRows = db
    .prepare(`
      SELECT ri.produk_id, ri.pengiriman_id, SUM(ri.qty) AS q FROM retur_item ri JOIN retur r ON r.id = ri.retur_id
      WHERE r.toko_id = ? AND r.status <> 'DIBATALKAN' GROUP BY ri.produk_id, ri.pengiriman_id
    `)
    .all(tokoId);
  const perProduk = new Map();
  for (const b of batches) {
    const p = perProduk.get(b.produk_id) || { produk_id: b.produk_id, produk: b.produk, diterima: 0, terjual: terjual.get(b.produk_id) || 0, retur: 0 };
    p.diterima += b.qty;
    perProduk.set(b.produk_id, p);
  }
  // retur dikurangkan dari DO asalnya (yang tanpa DO: FIFO)
  for (const r of returRows) {
    const p = perProduk.get(r.produk_id);
    if (p) p.retur += r.q;
    let sisa = r.q;
    for (const b of batches) {
      if (sisa <= 0) break;
      if (b.produk_id !== r.produk_id || (r.pengiriman_id && b.pengiriman_id !== r.pengiriman_id)) continue;
      const q = Math.min(b.sisa, sisa);
      b.sisa -= q;
      sisa -= q;
    }
  }
  for (const p of perProduk.values()) {
    let keluar = p.terjual;
    for (const b of batches) {
      if (b.produk_id !== p.produk_id || keluar <= 0) continue;
      const ambil = Math.min(b.sisa, keluar);
      b.sisa -= ambil;
      keluar -= ambil;
    }
    const sisaBatch = batches.filter((b) => b.produk_id === p.produk_id && b.sisa > 0);
    p.sisa = sisaBatch.reduce((a, b) => a + b.sisa, 0);
    p.nilai = sisaBatch.reduce((a, b) => a + b.sisa * b.harga, 0);
    p.tertua = sisaBatch[0]?.tanggal || null;
  }
  return { batches, perProduk };
}

/** Ambil qty dari batch tersisa secara FIFO (mengubah sisa batch). */
function ambilFifo(batches, produkId, qty) {
  const hasil = [];
  let butuh = qty;
  for (const b of batches) {
    if (b.produk_id !== produkId || b.sisa <= 0 || butuh <= 0) continue;
    const q = Math.min(b.sisa, butuh);
    b.sisa -= q;
    butuh -= q;
    hasil.push({ batch: b, qty: q });
  }
  return hasil;
}

/** Sisa titipan dari satu DO (semua produknya). */
function sisaTitipanDo(db, pengirimanId) {
  const pg = db.prepare('SELECT toko_id, konsinyasi FROM pengiriman WHERE id = ?').get(pengirimanId);
  if (!pg || !pg.konsinyasi) return null;
  return batchTitipan(db, pg.toko_id)
    .batches.filter((b) => b.pengiriman_id === pengirimanId)
    .reduce((a, b) => a + b.sisa, 0);
}

/** DO yang titipannya habis (semua barisnya sisa 0) di `sesudah` padahal di `sebelum` masih ada. */
function doHabis(sebelum, sesudah) {
  const sisa = (list) => {
    const m = new Map();
    for (const b of list) {
      const g = m.get(b.pengiriman_id) || { pengiriman_id: b.pengiriman_id, no_sj: b.no_sj, invoice_id: b.invoice_id, sisa: 0 };
      g.sisa += b.sisa;
      m.set(b.pengiriman_id, g);
    }
    return m;
  };
  const a = sisa(sebelum);
  const b = sisa(sesudah);
  return [...a.values()].filter((g) => g.sisa > 0 && (b.get(g.pengiriman_id)?.sisa || 0) === 0);
}

function tokoKonsinyasi(db, tokoId) {
  return db.prepare("SELECT 1 FROM pengiriman WHERE toko_id = ? AND konsinyasi = 1 AND status = 'AKTIF' LIMIT 1").get(tokoId);
}

function laporanTerakhir(db, tokoId) {
  return db.prepare("SELECT no_lap, periode, tanggal FROM konsinyasi_laporan WHERE toko_id = ? AND status = 'AKTIF' ORDER BY periode DESC, id DESC LIMIT 1").get(tokoId) || null;
}

/** Invoice konsinyasi yang titipannya sudah habis tapi belum tukar faktur. */
function siapTukarFaktur(db, filter = {}) {
  const { getInvoice } = require('./invoice');
  const where = ["iv.status = 'TERBIT'", "iv.jenis = 'KONSINYASI'", "iv.tukar_faktur = 'BELUM'"];
  const val = [];
  if (filter.toko_id) {
    where.push('iv.toko_id = ?');
    val.push(filter.toko_id);
  }
  if (filter.sales_nomor) {
    where.push('iv.sales_nomor = ?');
    val.push(filter.sales_nomor);
  }
  return db
    .prepare(`SELECT iv.id FROM invoice iv WHERE ${where.join(' AND ')} ORDER BY iv.tanggal, iv.id`)
    .all(...val)
    .map((r) => getInvoice(db, r.id))
    .filter((iv) => iv.titipan_sisa === 0);
}

/** Ringkasan titipan per toko (hanya toko yang punya titipan konsinyasi). */
function daftarTitipan(db, filter = {}, refDate = new Date()) {
  const where = ['pg.konsinyasi = 1', "pg.status = 'AKTIF'", "pg.status_kirim = 'DITERIMA'"];
  const val = [];
  if (filter.toko_id) {
    where.push('pg.toko_id = ?');
    val.push(filter.toko_id);
  }
  const tokoIds = db.prepare(`SELECT DISTINCT pg.toko_id FROM pengiriman pg WHERE ${where.join(' AND ')}`).all(...val).map((r) => r.toko_id);
  const hasil = [];
  for (const id of tokoIds) {
    if (filter.sales_nomor && !milikSales(db, id, filter.sales_nomor)) continue;
    const toko = getTokoById(db, id);
    const { perProduk } = batchTitipan(db, id);
    const produk = [...perProduk.values()].filter((p) => p.sisa > 0 || filter.semua);
    const sales = salesToko(db, id)[0] || null;
    const lap = laporanTerakhir(db, id);
    const sudahLapor = filter.periode ? !!db.prepare("SELECT 1 FROM konsinyasi_laporan WHERE toko_id = ? AND periode = ? AND status = 'AKTIF'").get(id, filter.periode) : null;
    const tertua = produk.map((p) => p.tertua).filter(Boolean).sort()[0] || null;
    hasil.push({
      toko_id: id,
      toko_nama: toko?.nama || '?',
      sales_nomor: sales?.nomor || null,
      sales_nama: sales?.nama || null,
      produk,
      sisa: produk.reduce((a, p) => a + p.sisa, 0),
      nilai: produk.reduce((a, p) => a + p.nilai, 0),
      tertua,
      umur: tertua ? umurHari(tertua, refDate) : null,
      laporan_terakhir: lap,
      sudah_lapor: sudahLapor,
    });
  }
  return hasil.sort((a, b) => a.toko_nama.localeCompare(b.toko_nama));
}

function umurHari(tanggalIso, refDate) {
  const [y, m, d] = tanggalIso.split('-').map(Number);
  const [y2, m2, d2] = hariIniWIB(refDate).split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y, m - 1, d)) / 86400000);
}

function formatTitipan(rows, opts = {}) {
  const ada = rows.filter((r) => r.sisa > 0 || opts.periode);
  if (!ada.length) return opts.kosong || '📦 Tidak ada titipan konsinyasi di toko mana pun.';
  const total = ada.reduce((a, r) => a + r.nilai, 0);
  const lines = [opts.judul || '📦 *TITIPAN KONSINYASI*', `${ada.length} toko · nilai titipan *${rupiah(total)}*`];
  if (opts.periode) {
    const belum = ada.filter((r) => !r.sudah_lapor);
    lines.push(`Laporan ${labelPeriode(opts.periode)}: ${ada.length - belum.length} sudah, ${belum.length} belum${belum.length ? ` (${belum.map((r) => r.toko_nama).join(', ')})` : ''}`);
  }
  for (const r of ada) {
    const lap = r.laporan_terakhir ? `lapor terakhir ${labelPeriode(r.laporan_terakhir.periode)}` : 'belum pernah lapor';
    const status = opts.periode ? (r.sudah_lapor ? ' · ✅ sudah lapor' : ' · ⏳ belum lapor') : '';
    lines.push('', `*${r.toko_nama}* · ${rupiah(r.nilai)}${r.umur != null ? ` · titipan tertua ${r.umur} hari` : ''} · ${lap}${status}${opts.tampilSales && r.sales_nama ? ` · ${r.sales_nama}` : ''}`);
    for (const p of r.produk) lines.push(`• ${p.produk}: sisa ${p.sisa} (diterima ${p.diterima}, terjual ${p.terjual}, retur ${p.retur})`);
  }
  if (opts.siapTf?.length) lines.push('', `🧾 *Titipan habis, siap tukar faktur:* ${opts.siapTf.map((iv) => `${iv.no_inv} (${iv.toko_nama}, ${rupiah(iv.tagihan)})`).join('; ')}`);
  return lines.join('\n');
}

// ========== NOMOR ==========

function nomorLaporan(db, toko, periode) {
  const base = `KNS/${toko.kode || `T${toko.id}`}/${periode.replace('-', '')}`;
  const ada = db.prepare('SELECT 1 FROM konsinyasi_laporan WHERE no_lap = ?');
  if (!ada.get(base)) return base;
  for (let i = 2; i < 1000; i++) if (!ada.get(`${base}-${i}`)) return `${base}-${i}`;
  throw new Error('Nomor laporan konsinyasi habis.');
}

function nomorRetur(db, tanggalIso) {
  const periode = tanggalIso.slice(2).replace(/-/g, '');
  db.prepare(`
    INSERT INTO nomor_urut (jenis, periode, terakhir) VALUES ('RTR', ?, 1)
    ON CONFLICT(jenis, periode) DO UPDATE SET terakhir = terakhir + 1
  `).run(periode);
  const n = db.prepare("SELECT terakhir FROM nomor_urut WHERE jenis = 'RTR' AND periode = ?").get(periode).terakhir;
  return `RTR/${periode}/${String(n).padStart(3, '0')}`;
}

function normalNo(input) {
  return String(input || '').trim().toUpperCase().replace(/\s+/g, '');
}

// ========== POTONGAN RETUR DI INVOICE ==========

/**
 * Hitung ulang potongan retur satu invoice (dari retur yang tidak dibatalkan) dan status bayarnya.
 * Kwitansi aktif yang nilainya jadi beda ikut dibatalkan supaya dibuat ulang dengan nilai baru.
 */
function hitungReturInvoice(db, invoiceId) {
  const { hitungUlangInvoice } = require('./pembayaran');
  const nilai = db
    .prepare(`
      SELECT COALESCE(SUM(ri.qty * ri.harga), 0) AS n FROM retur_item ri JOIN retur r ON r.id = ri.retur_id
      WHERE ri.invoice_id = ? AND r.status <> 'DIBATALKAN'
    `)
    .get(invoiceId).n;
  db.prepare('UPDATE invoice SET retur = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(nilai, invoiceId);
  hitungUlangInvoice(db, invoiceId);
  const iv = db.prepare('SELECT id, no_inv, subtotal, retur FROM invoice WHERE id = ?').get(invoiceId);
  const tagihan = iv.subtotal - iv.retur;
  const kw = db.prepare("SELECT id, no_kwitansi FROM kwitansi WHERE invoice_id = ? AND status = 'AKTIF' AND jumlah <> ?").all(invoiceId, tagihan);
  for (const k of kw) db.prepare("UPDATE kwitansi SET status = 'DIBATALKAN' WHERE id = ?").run(k.id);
  return { invoice_id: iv.id, no_inv: iv.no_inv, retur: iv.retur, tagihan, kwitansi_batal: kw.map((k) => k.no_kwitansi) };
}

/** Invoice yang dipotong oleh satu retur: [{ invoice_id, no_inv, nilai }]. */
function potonganRetur(db, returId) {
  return db
    .prepare(`
      SELECT ri.invoice_id, iv.no_inv, SUM(ri.qty * ri.harga) AS nilai FROM retur_item ri JOIN invoice iv ON iv.id = ri.invoice_id
      WHERE ri.retur_id = ? GROUP BY ri.invoice_id ORDER BY ri.invoice_id
    `)
    .all(returId);
}

// ========== RETUR ==========

function getRetur(db, input) {
  if (input == null || input === '') return null;
  const row =
    typeof input === 'number'
      ? db.prepare('SELECT * FROM retur WHERE id = ?').get(input)
      : db.prepare('SELECT * FROM retur WHERE no_retur = ?').get(normalNo(input).replace(/^RTR(?=\d)/, 'RTR/'));
  if (!row) return null;
  const toko = getTokoById(db, row.toko_id);
  // satu produk bisa terbagi ke beberapa DO; untuk tampilan digabung per produk + kondisi
  const items = db
    .prepare(`
      SELECT ri.produk_id, pr.nama AS produk, ri.kondisi, SUM(ri.qty) AS qty, SUM(ri.qty * ri.harga) AS nilai
      FROM retur_item ri JOIN produk pr ON pr.id = ri.produk_id
      WHERE ri.retur_id = ? GROUP BY ri.produk_id, ri.kondisi ORDER BY MIN(ri.id)
    `)
    .all(row.id);
  const lap = row.laporan_id ? db.prepare('SELECT no_lap FROM konsinyasi_laporan WHERE id = ?').get(row.laporan_id) : null;
  const sales = salesToko(db, row.toko_id)[0] || null;
  return {
    ...row,
    toko_nama: toko?.nama || '?',
    toko_alamat: toko?.alamat || null,
    items,
    potongan: potonganRetur(db, row.id),
    no_lap: lap?.no_lap || null,
    sales_nomor: sales?.nomor || null,
    sales_nama: sales?.nama || null,
  };
}

function formatKartuRetur(r, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  lines.push(`↩️ *${r.no_retur}* · ${LABEL_STATUS_RETUR[r.status]}`);
  lines.push(`Toko: *${r.toko_nama}*${r.toko_alamat ? ` (${r.toko_alamat})` : ''} → gudang ${r.gudang}`);
  r.items.forEach((it, i) => lines.push(`${i + 1}. ${it.produk} · ${it.qty} botol · ${LABEL_KONDISI[it.kondisi] || it.kondisi}`));
  if (r.potongan.length) {
    const kata = r.status === STATUS_RETUR.DIBATALKAN ? 'Tidak jadi memotong' : 'Memotong';
    lines.push(`${kata} invoice: ${r.potongan.map((p) => `${p.no_inv} −${rupiah(p.nilai)}`).join(', ')}`);
  }
  const meta = [`Tanggal ${tglDMY(r.tanggal)}`];
  if (r.no_lap) meta.push(`dari laporan ${r.no_lap}`);
  if (r.dicatat_nama) meta.push(`dicatat ${r.dicatat_nama}`);
  if (r.diterima_nama) meta.push(`diterima gudang ${tglDMY(r.tanggal_terima)} oleh ${r.diterima_nama}`);
  lines.push(meta.join(' · '));
  if (r.alasan) lines.push(`Alasan: ${r.alasan}`);
  if (r.alasan_batal) lines.push(`Batal: ${r.alasan_batal}`);
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

function barisRetur(r) {
  const pot = r.potongan.length ? ` · potong ${r.potongan.map((p) => p.no_inv).join(', ')}` : '';
  return `${r.no_retur} · ${r.toko_nama} · ${tglDMY(r.tanggal)} · ${r.items.map((it) => `${it.produk} ${it.qty} (${LABEL_KONDISI[it.kondisi]})`).join(', ')} · ${LABEL_STATUS_RETUR[r.status]}${pot}`;
}

function ringkasRetur(db, id) {
  const r = getRetur(db, id);
  return r ? `retur ${barisRetur(r)}` : null;
}

function bacaKondisi(v) {
  const s = String(v || 'RUSAK').trim().toUpperCase();
  if (['LAYAK', 'BAGUS', 'BAIK', 'LAYAK_JUAL', 'NORMAL'].includes(s.replace(/\s+/g, '_'))) return KONDISI.LAYAK;
  if (['RUSAK', 'CACAT', 'BOCOR', 'EXPIRED', 'KEDALUWARSA', 'ED'].includes(s)) return KONDISI.RUSAK;
  return null;
}

/** Validasi item retur terhadap titipan. Mengembalikan { ok, items:[{produk_id, produk, qty, kondisi}] }. */
function siapkanItemRetur(db, rawItems, titipan) {
  const items = [];
  const pakai = new Map();
  for (const raw of rawItems || []) {
    const m = cocokkanProduk(db, raw.produk);
    if (m.status !== 'COCOK') return { ok: false, pesan: `Produk "${raw.produk}" tidak spesifik/tidak ketemu.` };
    const p = titipan.perProduk.get(m.hasil.id);
    const q = Math.round(Number(raw.qty));
    if (!Number.isFinite(q) || q <= 0) return { ok: false, pesan: `Qty retur ${m.hasil.nama} harus lebih dari 0.` };
    const kondisi = bacaKondisi(raw.kondisi);
    if (!kondisi) return { ok: false, pesan: `Kondisi "${raw.kondisi}" tidak dikenal (rusak atau layak).` };
    const total = (pakai.get(m.hasil.id) || 0) + q;
    if (!p || total > p.sisa) return { ok: false, pesan: `Retur ${m.hasil.nama} ${total} melebihi titipan di toko (${p ? p.sisa : 0}).` };
    pakai.set(m.hasil.id, total);
    items.push({ produk_id: m.hasil.id, produk: m.hasil.nama, qty: q, kondisi });
  }
  if (!items.length) return { ok: false, pesan: 'Sebutkan produk dan qty yang diretur.' };
  return { ok: true, items };
}

/**
 * Sisipkan retur + item (dipakai catatRetur dan laporan konsinyasi). Tiap item dibagi FIFO ke DO yang masih
 * punya titipan (`batches` dari batchTitipan, ikut dikurangi), lalu invoice DO itu dipotong. Harus di dalam transaksi.
 */
function sisipRetur(db, { toko, tanggal, gudang, items, batches, alasan, laporanId = null, foto = null, ctx = {} }) {
  const no = nomorRetur(db, tanggal);
  const r = db
    .prepare('INSERT INTO retur (no_retur, toko_id, laporan_id, tanggal, gudang, alasan, foto, dicatat_nomor, dicatat_nama) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(no, toko.id, laporanId, tanggal, gudang, alasan || null, foto, normalNomor(ctx.pengirimJid), ctx.pengirimNama || null);
  const ins = db.prepare('INSERT INTO retur_item (retur_id, produk_id, qty, kondisi, pengiriman_id, invoice_id, harga) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const invoiceIds = new Set();
  for (const it of items) {
    for (const a of ambilFifo(batches, it.produk_id, it.qty)) {
      ins.run(r.lastInsertRowid, it.produk_id, a.qty, it.kondisi, a.batch.pengiriman_id, a.batch.invoice_id || null, a.batch.harga);
      if (a.batch.invoice_id) invoiceIds.add(a.batch.invoice_id);
    }
  }
  const invoice = [...invoiceIds].map((id) => hitungReturInvoice(db, id));
  return { id: r.lastInsertRowid, invoice };
}

function gudangValid(db, kode) {
  if (!kode) return null;
  const g = db.prepare('SELECT kode FROM gudang WHERE kode = ?').get(String(kode).trim().toUpperCase());
  return g?.kode || false;
}

/** Gudang bawaan retur: gudang DO paling lama yang masih punya titipan produk itu. */
function gudangAsal(batches, produkId) {
  return batches.find((b) => b.produk_id === produkId && b.sisa > 0)?.gudang || batches[batches.length - 1]?.gudang;
}

/**
 * Catat retur dari toko konsinyasi. args: { toko_id, item:[{produk, qty, kondisi}], alasan, gudang, sudah_di_gudang }.
 * Sales hanya untuk tokonya; driver, keuangan, dan operator boleh semua.
 */
function catatRetur(db, args = {}, ctx = {}, opts = {}) {
  const toko = getTokoById(db, args.toko_id);
  if (!toko) return { ok: false, pesan: 'Toko tidak ditemukan.' };
  const peran = ctx.peran || [];
  const nomor = normalNomor(ctx.pengirimJid);
  if (!punyaPeran(peran, 'OPERATOR', 'DRIVER', 'KEUANGAN') && !milikSales(db, toko.id, nomor)) {
    return { ok: false, ditolak: true, pesan: `${toko.nama} bukan toko dari PO milikmu. Minta operator yang mencatat returnya.` };
  }
  if (!tokoKonsinyasi(db, toko.id)) return { ok: false, pesan: `${toko.nama} tidak punya titipan konsinyasi. Retur hanya untuk barang titipan; barang yang ditolak saat kirim dicatat di laporan terima.` };
  const titipan = batchTitipan(db, toko.id);
  const siap = siapkanItemRetur(db, args.item, titipan);
  if (!siap.ok) return siap;
  let gudang = gudangValid(db, args.gudang);
  if (gudang === false) return { ok: false, pesan: `Gudang "${args.gudang}" tidak dikenal.` };
  if (!gudang) gudang = gudangAsal(titipan.batches, siap.items[0].produk_id);
  const langsung = !!args.sudah_di_gudang && punyaPeran(peran, 'OPERATOR', 'DRIVER', 'PRODUKSI');
  const tanggal = hariIniWIB(ctx.refDate || new Date());
  const sebelum = titipan.batches.map((b) => ({ ...b }));
  let hasil;
  db.transaction(() => {
    hasil = sisipRetur(db, { toko, tanggal, gudang, items: siap.items, batches: titipan.batches, alasan: args.alasan, foto: (opts.foto || []).join('\n') || null, ctx });
    if (langsung) terimaDalamTx(db, hasil.id, gudang, tanggal, ctx);
    logPerubahan(db, { oleh: ctx.pengirimNama || nomor || 'user', aksi: 'CATAT_RETUR', tabel: 'retur', rec_id: hasil.id, sesudah: { toko: toko.nama, items: siap.items, langsung, invoice: hasil.invoice } });
  })();
  const r = getRetur(db, hasil.id);
  const habis = doHabis(sebelum, batchTitipan(db, toko.id).batches);
  const lines = [formatKartuRetur(r, { judul: langsung ? '↩️ *RETUR DITERIMA GUDANG*' : '↩️ *RETUR DICATAT*' })];
  lines.push(...barisPotongan(hasil.invoice));
  if (habis.length) lines.push(`✅ Titipan ${habis.map((h) => h.no_sj).join(', ')} sudah habis, invoicenya siap tukar faktur.`);
  return { ok: true, retur: r, langsung, invoice: hasil.invoice, do_habis: habis, kartu: lines.join('\n') };
}

function barisPotongan(invoice = []) {
  return invoice.map((iv) => `🧾 ${iv.no_inv}: dipotong retur ${rupiah(iv.retur)} → tagihan *${rupiah(iv.tagihan)}*${iv.kwitansi_batal.length ? ` (kwitansi ${iv.kwitansi_batal.join(', ')} dibatalkan, buat ulang kalau perlu)` : ''}`);
}

function terimaDalamTx(db, id, gudang, tanggal, ctx) {
  db.prepare("UPDATE retur SET status = 'DITERIMA', gudang = ?, tanggal_terima = ?, diterima_nama = ?, diterima_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(gudang, tanggal, ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user', id);
  const r = db.prepare('SELECT no_retur FROM retur WHERE id = ?').get(id);
  const layak = db.prepare("SELECT produk_id, SUM(qty) AS qty FROM retur_item WHERE retur_id = ? AND kondisi = 'LAYAK' GROUP BY produk_id").all(id);
  const ins = db.prepare("INSERT INTO stok_masuk (tanggal, gudang, produk_id, qty, sumber, catatan) VALUES (?, ?, ?, ?, 'RETUR', ?)");
  for (const it of layak) ins.run(tanggal, gudang, it.produk_id, it.qty, `retur ${r.no_retur}`);
  return layak;
}

/** Barang retur sudah sampai gudang. Barang LAYAK masuk stok gudang; RUSAK hanya tercatat. */
function terimaRetur(db, input, args = {}, ctx = {}) {
  const r = getRetur(db, input);
  if (!r) return { ok: false, pesan: `Retur "${input}" tidak ditemukan.` };
  if (r.status !== STATUS_RETUR.DICATAT) return { ok: false, retur: r, pesan: `${r.no_retur} sudah ${LABEL_STATUS_RETUR[r.status]}.` };
  let gudang = gudangValid(db, args.gudang);
  if (gudang === false) return { ok: false, pesan: `Gudang "${args.gudang}" tidak dikenal.` };
  gudang = gudang || r.gudang;
  const tanggal = hariIniWIB(ctx.refDate || new Date());
  try {
    db.transaction(() => {
      const cek = db.prepare('SELECT status FROM retur WHERE id = ?').get(r.id);
      if (cek.status !== STATUS_RETUR.DICATAT) throw new Error('SUDAH_DIPROSES');
      const layak = terimaDalamTx(db, r.id, gudang, tanggal, ctx);
      logPerubahan(db, { oleh: ctx.pengirimNama || 'user', aksi: 'TERIMA_RETUR', tabel: 'retur', rec_id: r.id, sesudah: { gudang, layak } });
    })();
  } catch (err) {
    if (err.message === 'SUDAH_DIPROSES') return { ok: false, pesan: `${r.no_retur} barusan sudah diproses orang lain.` };
    throw err;
  }
  const sesudah = getRetur(db, r.id);
  const masuk = sesudah.items.filter((it) => it.kondisi === KONDISI.LAYAK);
  const ekor = masuk.length ? `\nMasuk stok ${gudang}: ${masuk.map((it) => `${it.produk} ${it.qty}`).join(', ')}.` : '\nSemua barang rusak, tidak menambah stok.';
  return { ok: true, retur: sesudah, kartu: formatKartuRetur(sesudah, { judul: '✅ *RETUR DITERIMA GUDANG*' }) + ekor };
}

function batalkanRetur(db, input, alasan, ctx = {}) {
  const r = getRetur(db, input);
  if (!r) return { ok: false, pesan: `Retur "${input}" tidak ditemukan.` };
  if (r.status !== STATUS_RETUR.DICATAT) return { ok: false, retur: r, pesan: `${r.no_retur} sudah ${LABEL_STATUS_RETUR[r.status]}, tidak bisa dibatalkan.` };
  if (r.laporan_id) return { ok: false, retur: r, pesan: `${r.no_retur} berasal dari laporan konsinyasi ${r.no_lap}. Kalau jumlah rusaknya salah, batalkan laporannya lalu lapor ulang.` };
  const nomor = normalNomor(ctx.pengirimJid);
  if (!punyaPeran(ctx.peran || [], 'OPERATOR') && r.dicatat_nomor !== nomor) return { ok: false, ditolak: true, pesan: 'Retur hanya bisa dibatalkan oleh pencatatnya atau operator.' };
  let invoice;
  db.transaction(() => {
    db.prepare("UPDATE retur SET status = 'DIBATALKAN', alasan_batal = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(alasan || 'dibatalkan', r.id);
    invoice = r.potongan.map((p) => hitungReturInvoice(db, p.invoice_id));
    logPerubahan(db, { oleh: ctx.pengirimNama || nomor || 'user', aksi: 'BATAL_RETUR', tabel: 'retur', rec_id: r.id, sebelum: { status: r.status }, sesudah: { status: 'DIBATALKAN', alasan, invoice } });
  })();
  const pulih = invoice.length ? ` Tagihan kembali: ${invoice.map((iv) => `${iv.no_inv} ${rupiah(iv.tagihan)}`).join(', ')}.` : '';
  return { ok: true, retur: getRetur(db, r.id), invoice, pesan: `${r.no_retur} dibatalkan. Barangnya dihitung sebagai titipan di ${r.toko_nama} lagi.${pulih}` };
}

function daftarRetur(db, filter = {}) {
  const where = ['1 = 1'];
  const val = [];
  if (filter.status) {
    where.push('status = ?');
    val.push(filter.status);
  } else if (!filter.semua) where.push("status <> 'DIBATALKAN'");
  if (filter.toko_id) {
    where.push('toko_id = ?');
    val.push(filter.toko_id);
  }
  const limit = Math.min(Number(filter.limit) || 30, 100);
  return db
    .prepare(`SELECT id, toko_id FROM retur WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...val, limit)
    .filter((r) => !filter.sales_nomor || milikSales(db, r.toko_id, filter.sales_nomor))
    .map((r) => getRetur(db, r.id));
}

// ========== LAPORAN PENJUALAN KONSINYASI (PEMANTAUAN TITIPAN) ==========

function getLaporan(db, input) {
  if (input == null || input === '') return null;
  const row =
    typeof input === 'number'
      ? db.prepare('SELECT * FROM konsinyasi_laporan WHERE id = ?').get(input)
      : db.prepare('SELECT * FROM konsinyasi_laporan WHERE no_lap = ?').get(normalNo(input));
  if (!row) return null;
  const toko = getTokoById(db, row.toko_id);
  const items = db
    .prepare('SELECT li.*, pr.nama AS produk FROM konsinyasi_laporan_item li JOIN produk pr ON pr.id = li.produk_id WHERE li.laporan_id = ? ORDER BY li.id')
    .all(row.id);
  const retur = row.retur_id ? db.prepare('SELECT id, no_retur, status FROM retur WHERE id = ?').get(row.retur_id) : null;
  return { ...row, toko_nama: toko?.nama || '?', toko_kode: toko?.kode || null, items, retur };
}

function formatKartuLaporan(l, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  lines.push(`📊 *${l.no_lap}* · ${l.toko_nama} · ${labelPeriode(l.periode)}${l.status === 'DIBATALKAN' ? ' · Dibatalkan' : ''}`);
  l.items.forEach((it, i) => {
    const sisa = it.titipan - it.terjual - it.rusak;
    const beda = it.sisa_lapor != null && it.sisa_lapor !== sisa ? ` ⚠️ hitungan toko ${it.sisa_lapor}` : '';
    lines.push(`${i + 1}. ${it.produk}: terjual *${it.terjual}*${it.rusak ? ` · rusak ${it.rusak}` : ''} · sisa ${sisa}${beda}`);
  });
  if (l.retur) lines.push(`↩️ Retur rusak ${l.retur.no_retur} · ${LABEL_STATUS_RETUR[l.retur.status]}`);
  lines.push(`Dilaporkan ${tglDMY(l.tanggal)}${l.dilaporkan_nama ? ` oleh ${l.dilaporkan_nama}` : ''}${l.sales_nama ? ` · Sales: ${l.sales_nama}` : ''}`);
  if (l.catatan) lines.push(`Catatan: ${l.catatan}`);
  if (l.alasan_batal) lines.push(`Batal: ${l.alasan_batal}`);
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

function ringkasLaporan(db, id) {
  const l = getLaporan(db, id);
  return l ? `laporan konsinyasi ${l.no_lap} (${l.toko_nama}, ${labelPeriode(l.periode)}${l.retur ? `, retur ${l.retur.no_retur}` : ''})` : null;
}

function angkaOpsional(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Laporan penjualan toko konsinyasi untuk satu periode (pemantauan titipan, tidak menerbitkan invoice).
 * args: { toko_id, periode, item:[{produk, terjual?, sisa?, rusak?}], tambahan, catatan }
 * Per produk cukup terjual ATAU sisa di rak (terjual = titipan - rusak - sisa). Produk yang tidak disebut dianggap tidak berubah.
 * Yang rusak jadi retur (memotong invoice DO asalnya); DO yang titipannya habis siap tukar faktur.
 */
function laporKonsinyasi(db, args = {}, ctx = {}, opts = {}) {
  const toko = getTokoById(db, args.toko_id);
  if (!toko) return { ok: false, pesan: 'Toko tidak ditemukan.' };
  const peran = ctx.peran || [];
  const nomor = normalNomor(ctx.pengirimJid);
  const resmi = punyaPeran(peran, 'OPERATOR', 'KEUANGAN');
  if (!resmi && !milikSales(db, toko.id, nomor)) return { ok: false, ditolak: true, pesan: `${toko.nama} bukan toko dari PO milikmu. Minta operator yang mencatat laporannya.` };
  if (!tokoKonsinyasi(db, toko.id)) {
    return { ok: false, pesan: `${toko.nama} belum punya barang titipan konsinyasi${String(toko.jenis).toUpperCase() === 'KONSINYASI' ? '' : ` (jenis toko: ${toko.jenis})`}.` };
  }
  const refDate = ctx.refDate || new Date();
  const periode = parsePeriode(args.periode, refDate);
  if (!periode) return { ok: false, pesan: `Periode "${args.periode}" tidak terbaca. Contoh: "november 2026" atau "bulan lalu".` };
  if (periode > bulanIni(refDate)) return { ok: false, pesan: `Periode ${labelPeriode(periode)} belum berjalan.` };
  const sudah = db.prepare("SELECT no_lap FROM konsinyasi_laporan WHERE toko_id = ? AND periode = ? AND status = 'AKTIF' ORDER BY id").all(toko.id, periode);
  if (sudah.length && !args.tambahan) {
    return {
      ok: false,
      sudah_ada: true,
      pesan: `${toko.nama} sudah punya laporan ${labelPeriode(periode)} (${sudah.map((s) => s.no_lap).join(', ')}). Kalau ini penjualan tambahan di luar laporan itu, bilang "tambahan". Kalau laporan itu salah, batalkan dulu lalu lapor ulang.`,
    };
  }

  const titipan = batchTitipan(db, toko.id);
  const daftarTitip = () => [...titipan.perProduk.values()].filter((p) => p.sisa > 0).map((p) => `${p.produk} ${p.sisa}`);
  const items = [];
  const gagal = [];
  const dilihat = new Set();
  for (const raw of args.item || []) {
    const m = cocokkanProduk(db, raw.produk);
    if (m.status !== 'COCOK') {
      gagal.push(`"${raw.produk}" tidak spesifik/tidak ketemu`);
      continue;
    }
    const p = titipan.perProduk.get(m.hasil.id);
    if (!p || p.sisa <= 0) {
      gagal.push(`${m.hasil.nama} tidak ada titipannya di ${toko.nama}`);
      continue;
    }
    if (dilihat.has(m.hasil.id)) {
      gagal.push(`${m.hasil.nama} disebut dua kali`);
      continue;
    }
    dilihat.add(m.hasil.id);
    let terjual = angkaOpsional(raw.terjual);
    const sisa = angkaOpsional(raw.sisa);
    const rusak = angkaOpsional(raw.rusak) ?? 0;
    if ([terjual, sisa, rusak].some((x) => Number.isNaN(x) || (x != null && x < 0))) {
      gagal.push(`angka ${m.hasil.nama} tidak valid`);
      continue;
    }
    if (terjual == null && sisa == null) {
      gagal.push(`${m.hasil.nama}: sebutkan terjual berapa atau sisa di rak berapa`);
      continue;
    }
    if (terjual == null) terjual = p.sisa - rusak - sisa;
    if (terjual < 0 || terjual + rusak > p.sisa) {
      gagal.push(`${m.hasil.nama}: terjual ${terjual} + rusak ${rusak}${sisa != null ? ` + sisa ${sisa}` : ''} tidak cocok dengan titipan ${p.sisa}`);
      continue;
    }
    items.push({ produk_id: m.hasil.id, produk: m.hasil.nama, titipan: p.sisa, terjual, rusak, sisa_lapor: sisa });
  }
  if (gagal.length) return { ok: false, pesan: `Laporan belum bisa dicatat: ${gagal.join('; ')}.`, titipan: daftarTitip() };
  if (!items.length) return { ok: false, pesan: 'Sebutkan per produk: terjual berapa dan rusak berapa (atau sisa di rak berapa).', titipan: daftarTitip() };

  const tanggal = hariIniWIB(refDate);
  const oleh = ctx.pengirimNama || nomor || 'user';
  const sales = punyaPeran(peran, 'SALES') && milikSales(db, toko.id, nomor) ? { nomor, nama: ctx.pengirimNama || null } : salesToko(db, toko.id)[0] || null;
  const sebelum = titipan.batches.map((b) => ({ ...b }));
  let laporanId;
  let potongan = [];
  db.transaction(() => {
    const no = nomorLaporan(db, toko, periode);
    const r = db
      .prepare(`
        INSERT INTO konsinyasi_laporan (no_lap, toko_id, periode, tanggal, sales_nomor, sales_nama, dilaporkan_nomor, dilaporkan_nama, catatan, foto)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(no, toko.id, periode, tanggal, sales?.nomor || null, sales?.nama || null, nomor, ctx.pengirimNama || null, args.catatan || null, (opts.foto || []).join('\n') || null);
    laporanId = r.lastInsertRowid;
    const insItem = db.prepare('INSERT INTO konsinyasi_laporan_item (laporan_id, produk_id, titipan, terjual, rusak, sisa_lapor) VALUES (?, ?, ?, ?, ?, ?)');
    for (const it of items) insItem.run(laporanId, it.produk_id, it.titipan, it.terjual, it.rusak, it.sisa_lapor);

    // terjual diambil FIFO dulu, rusak dari sisa titipan sesudahnya
    for (const it of items) ambilFifo(titipan.batches, it.produk_id, it.terjual);
    let returId = null;
    const rusak = items.filter((it) => it.rusak > 0);
    if (rusak.length) {
      const hasil = sisipRetur(db, {
        toko,
        tanggal,
        gudang: gudangAsal(titipan.batches, rusak[0].produk_id),
        items: rusak.map((it) => ({ produk_id: it.produk_id, produk: it.produk, qty: it.rusak, kondisi: KONDISI.RUSAK })),
        batches: titipan.batches,
        alasan: `barang rusak dari laporan ${no}`,
        laporanId,
        ctx,
      });
      returId = hasil.id;
      potongan = hasil.invoice;
    }
    db.prepare('UPDATE konsinyasi_laporan SET retur_id = ? WHERE id = ?').run(returId, laporanId);
    logPerubahan(db, { oleh, aksi: 'LAPOR_KONSINYASI', tabel: 'konsinyasi_laporan', rec_id: laporanId, sesudah: { toko: toko.nama, periode, items, retur_id: returId, potongan } });
  })();

  const lap = getLaporan(db, laporanId);
  const sesudah = batchTitipan(db, toko.id);
  const habis = doHabis(sebelum, sesudah.batches);
  const { getInvoice } = require('./invoice');
  const siapTf = habis.map((h) => h.invoice_id && getInvoice(db, h.invoice_id)).filter((iv) => iv && iv.tukar_faktur === 'BELUM');
  const lines = [formatKartuLaporan(lap, { judul: '📊 *LAPORAN KONSINYASI DICATAT*' })];
  lines.push(...barisPotongan(potongan));
  if (siapTf.length) lines.push(`✅ Titipan habis, siap tukar faktur: ${siapTf.map((iv) => `${iv.no_inv} (${iv.no_sj}, tagihan ${rupiah(iv.tagihan)})`).join('; ')}`);
  const sisaTitipan = [...sesudah.perProduk.values()].filter((p) => p.sisa > 0);
  lines.push(sisaTitipan.length ? `Sisa titipan: ${sisaTitipan.map((p) => `${p.produk} ${p.sisa}`).join(', ')}` : 'Titipan di toko ini sudah habis.');
  return { ok: true, laporan: lap, retur: lap.retur ? getRetur(db, lap.retur.id) : null, potongan, do_habis: habis, siap_tukar_faktur: siapTf, kartu: lines.join('\n') };
}

/** Batalkan laporan (salah hitung). Retur rusak dari laporan itu yang belum diterima gudang ikut batal (potongan invoice kembali). */
function batalkanLaporan(db, input, alasan, ctx = {}) {
  const l = getLaporan(db, input);
  if (!l) return { ok: false, pesan: `Laporan konsinyasi "${input}" tidak ditemukan.` };
  if (l.status !== 'AKTIF') return { ok: false, pesan: `${l.no_lap} memang sudah dibatalkan.` };
  if (!punyaPeran(ctx.peran || [], 'OPERATOR', 'KEUANGAN')) return { ok: false, ditolak: true, pesan: 'Laporan konsinyasi hanya bisa dibatalkan operator atau keuangan.' };
  const returDiterima = l.retur && l.retur.status === STATUS_RETUR.DITERIMA;
  let invoice = [];
  db.transaction(() => {
    db.prepare("UPDATE konsinyasi_laporan SET status = 'DIBATALKAN', alasan_batal = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(alasan || 'dibatalkan', l.id);
    if (l.retur && l.retur.status === STATUS_RETUR.DICATAT) {
      db.prepare("UPDATE retur SET status = 'DIBATALKAN', alasan_batal = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(`laporan ${l.no_lap} dibatalkan`, l.retur.id);
      invoice = potonganRetur(db, l.retur.id).map((p) => hitungReturInvoice(db, p.invoice_id));
    }
    logPerubahan(db, { oleh: ctx.pengirimNama || 'user', aksi: 'BATAL_LAPORAN_KONSINYASI', tabel: 'konsinyasi_laporan', rec_id: l.id, sebelum: { status: 'AKTIF' }, sesudah: { status: 'DIBATALKAN', alasan, invoice } });
  })();
  const ekor = l.retur
    ? returDiterima
      ? ` Retur ${l.retur.no_retur} sudah diterima gudang, jadi tetap tercatat (potongan invoicenya tetap).`
      : ` Retur ${l.retur.no_retur} ikut dibatalkan${invoice.length ? `, tagihan kembali: ${invoice.map((iv) => `${iv.no_inv} ${rupiah(iv.tagihan)}`).join(', ')}` : ''}.`
    : '';
  return { ok: true, laporan: getLaporan(db, l.id), invoice, pesan: `${l.no_lap} dibatalkan. Barangnya kembali dihitung sebagai titipan.${ekor}` };
}

/** Dipakai saat membatalkan DO konsinyasi: titipannya tidak boleh sudah terjual/diretur. */
function cekBatalDoKonsinyasi(db, pengiriman) {
  const retur = db
    .prepare("SELECT DISTINCT r.no_retur FROM retur_item ri JOIN retur r ON r.id = ri.retur_id WHERE ri.pengiriman_id = ? AND r.status <> 'DIBATALKAN'")
    .all(pengiriman.id)
    .map((r) => r.no_retur);
  if (retur.length) return `Titipan dari ${pengiriman.no_sj} sudah ada yang diretur (${retur.join(', ')}). Batalkan returnya dulu kalau memang salah.`;
  const { perProduk } = batchTitipan(db, pengiriman.toko_id);
  const kurang = [];
  for (const it of pengiriman.items || []) {
    const p = perProduk.get(it.produk_id);
    if (p && p.sisa < it.qty) kurang.push(`${it.produk} (sisa titipan ${p.sisa}, DO ini ${it.qty})`);
  }
  if (!kurang.length) return null;
  return `Titipan dari ${pengiriman.no_sj} sudah ada yang terjual: ${kurang.join(', ')}. Batalkan laporan konsinyasinya dulu kalau memang salah.`;
}

module.exports = {
  STATUS_RETUR,
  LABEL_STATUS_RETUR,
  KONDISI,
  LABEL_KONDISI,
  PETUNJUK_RETUR,
  geserBulan,
  bulanIni,
  periodeDefault,
  parsePeriode,
  labelPeriode,
  salesToko,
  milikSales,
  batchTitipan,
  sisaTitipanDo,
  siapTukarFaktur,
  daftarTitipan,
  formatTitipan,
  umurHari,
  hitungReturInvoice,
  potonganRetur,
  getRetur,
  formatKartuRetur,
  barisRetur,
  ringkasRetur,
  catatRetur,
  terimaRetur,
  batalkanRetur,
  daftarRetur,
  getLaporan,
  formatKartuLaporan,
  ringkasLaporan,
  laporKonsinyasi,
  batalkanLaporan,
  cekBatalDoKonsinyasi,
};
