// Perhitungan stok teoritis per gudang (BR-09)
// ASUMSI (PRD 13 #4): stok awal 0, cutoff STOK_CUTOFF (default 2026-08-08), label "teoritis, belum opname".

const LABEL_STOK = 'teoritis, belum opname';
const PESAN_KODAU = 'tidak bisa dihitung, tidak ada data barang masuk';

function getCutoff(override) {
  return override || process.env.STOK_CUTOFF || '2026-08-08';
}

function getGudangDefault(override) {
  return String(override || process.env.GUDANG_DEFAULT || 'DEPOK').trim().toUpperCase();
}

/**
 * Hitung stok teoritis untuk satu gudang (default DEPOK) dan opsional satu produkId.
 */
function hitungStok(db, opts = {}) {
  const gudang = getGudangDefault(opts.gudang);
  const cutoff = getCutoff(opts.cutoff);
  const produkId = opts.produkId ?? null;

  // BR-09: KODAU tidak ada data barang masuk -> kembalikan pesan khusus
  const adaMasuk = db
    .prepare('SELECT COUNT(*) AS c FROM stok_masuk WHERE gudang = ? AND tanggal >= ?')
    .get(gudang, cutoff).c;
  const adaAwal = db
    .prepare('SELECT COUNT(*) AS c FROM stok_awal WHERE gudang = ?')
    .get(gudang).c;

  if (gudang === 'KODAU' && adaMasuk === 0 && adaAwal === 0) {
    return {
      gudang,
      cutoff,
      label: LABEL_STOK,
      bisa_dihitung: false,
      pesan: PESAN_KODAU,
      items: [],
    };
  }

  const produkList = produkId
    ? db.prepare('SELECT id, nama, satuan FROM produk WHERE id = ?').all(produkId)
    : db.prepare('SELECT id, nama, satuan FROM produk WHERE aktif = 1 ORDER BY id').all();

  const stmtAwal = db.prepare(
    'SELECT COALESCE(qty, 0) AS qty FROM stok_awal WHERE gudang = ? AND produk_id = ?'
  );
  const stmtMasuk = db.prepare(
    'SELECT COALESCE(SUM(qty), 0) AS s FROM stok_masuk WHERE gudang = ? AND produk_id = ? AND tanggal >= ?'
  );
  const stmtKeluar = db.prepare(`
    SELECT COALESCE(SUM(pi.qty), 0) AS s
    FROM pengiriman_item pi
    JOIN pengiriman pg ON pg.id = pi.pengiriman_id
    WHERE pg.gudang = ? AND pg.status = 'AKTIF' AND pi.produk_id = ? AND pg.tanggal >= ?
  `);

  const items = produkList.map((p) => {
    const awalRow = stmtAwal.get(gudang, p.id);
    const stokAwal = awalRow ? awalRow.qty : 0;
    const masuk = stmtMasuk.get(gudang, p.id, cutoff).s;
    const keluar = stmtKeluar.get(gudang, p.id, cutoff).s;
    const teoritis = stokAwal + masuk - keluar;
    return {
      produk_id: p.id,
      produk: p.nama,
      satuan: p.satuan || 'Botol',
      stok_awal: stokAwal,
      masuk,
      keluar,
      teoritis,
      negatif: teoritis < 0,
    };
  });

  return {
    gudang,
    cutoff,
    label: LABEL_STOK,
    bisa_dihitung: true,
    pesan: null,
    items,
  };
}

/**
 * Cek kecukupan stok untuk daftar item draft pada suatu gudang.
 */
function cekStokUntukItem(db, gudang, items, cutoff) {
  const hasil = hitungStok(db, { gudang, cutoff });
  if (!hasil.bisa_dihitung) {
    return {
      gudang: hasil.gudang,
      label: hasil.label,
      bisa_dihitung: false,
      pesan: hasil.pesan,
      detail: [],
      ada_kurang: false,
    };
  }
  const byProduk = new Map(hasil.items.map((x) => [x.produk_id, x]));
  const detail = items.map((it) => {
    const st = byProduk.get(it.produk_id);
    const tersedia = st ? st.teoritis : 0;
    const kurang = tersedia < it.qty;
    return {
      produk_id: it.produk_id,
      produk: it.produk_nama || (st ? st.produk : ''),
      diminta: it.qty,
      tersedia,
      kurang,
    };
  });
  return {
    gudang: hasil.gudang,
    label: hasil.label,
    bisa_dihitung: true,
    pesan: null,
    detail,
    ada_kurang: detail.some((d) => d.kurang),
  };
}

module.exports = {
  LABEL_STOK,
  PESAN_KODAU,
  getCutoff,
  getGudangDefault,
  hitungStok,
  cekStokUntukItem,
};
