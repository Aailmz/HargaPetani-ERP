// Rekap pengiriman per toko, produk, periode, atau kelompok (F8, T11)

const { parseTanggalIndo } = require('../utils');

function rekapPengiriman(db, opts = {}) {
  const where = ["pg.status = 'AKTIF'"];
  const params = [];

  if (opts.tokoId) {
    where.push('pg.toko_id = ?');
    params.push(opts.tokoId);
  }
  if (opts.produkId) {
    where.push('pi.produk_id = ?');
    params.push(opts.produkId);
  }
  if (opts.dari) {
    const d = parseTanggalIndo(opts.dari) || opts.dari;
    where.push('pg.tanggal >= ?');
    params.push(d);
  }
  if (opts.sampai) {
    const s = parseTanggalIndo(opts.sampai) || opts.sampai;
    where.push('pg.tanggal <= ?');
    params.push(s);
  }

  const whereSql = where.join(' AND ');

  const totalRow = db
    .prepare(`
      SELECT
        COUNT(DISTINCT pg.id) AS total_pengiriman,
        COALESCE(SUM(pi.qty), 0) AS total_qty,
        COALESCE(SUM(pi.total), 0) AS total_omset
      FROM pengiriman pg
      JOIN pengiriman_item pi ON pi.pengiriman_id = pg.id
      WHERE ${whereSql}
    `)
    .get(...params);

  const kelompok = String(opts.kelompok || '').toLowerCase();
  let baris = [];

  if (kelompok === 'toko') {
    baris = db
      .prepare(`
        SELECT
          t.id AS toko_id,
          t.nama AS label,
          t.kode,
          COUNT(DISTINCT pg.id) AS jumlah_kirim,
          SUM(pi.qty) AS total_qty,
          SUM(pi.total) AS total_omset
        FROM pengiriman pg
        JOIN pengiriman_item pi ON pi.pengiriman_id = pg.id
        JOIN toko t ON t.id = pg.toko_id
        WHERE ${whereSql}
        GROUP BY t.id
        ORDER BY total_omset DESC, total_qty DESC
        LIMIT 50
      `)
      .all(...params);
  } else if (kelompok === 'produk') {
    baris = db
      .prepare(`
        SELECT
          pr.id AS produk_id,
          pr.nama AS label,
          COUNT(DISTINCT pg.id) AS jumlah_kirim,
          SUM(pi.qty) AS total_qty,
          SUM(pi.total) AS total_omset
        FROM pengiriman pg
        JOIN pengiriman_item pi ON pi.pengiriman_id = pg.id
        JOIN produk pr ON pr.id = pi.produk_id
        WHERE ${whereSql}
        GROUP BY pr.id
        ORDER BY total_qty DESC
      `)
      .all(...params);
  } else if (kelompok === 'bulan') {
    baris = db
      .prepare(`
        SELECT
          substr(pg.tanggal, 1, 7) AS label,
          COUNT(DISTINCT pg.id) AS jumlah_kirim,
          SUM(pi.qty) AS total_qty,
          SUM(pi.total) AS total_omset
        FROM pengiriman pg
        JOIN pengiriman_item pi ON pi.pengiriman_id = pg.id
        WHERE ${whereSql}
        GROUP BY substr(pg.tanggal, 1, 7)
        ORDER BY label ASC
      `)
      .all(...params);
  } else {
    // Rincian terbaru (maks 30 baris item)
    baris = db
      .prepare(`
        SELECT
          pg.id AS pengiriman_id,
          pg.tanggal,
          pg.no_inv,
          pg.gudang,
          t.nama AS toko,
          pr.nama AS produk,
          pi.qty,
          pi.satuan,
          pi.harga,
          pi.total
        FROM pengiriman pg
        JOIN pengiriman_item pi ON pi.pengiriman_id = pg.id
        JOIN toko t ON t.id = pg.toko_id
        JOIN produk pr ON pr.id = pi.produk_id
        WHERE ${whereSql}
        ORDER BY pg.tanggal DESC, pg.id DESC
        LIMIT 30
      `)
      .all(...params);
  }

  return {
    filter: {
      tokoId: opts.tokoId || null,
      produkId: opts.produkId || null,
      dari: opts.dari || null,
      sampai: opts.sampai || null,
      kelompok: kelompok || 'rincian',
    },
    ringkasan: totalRow,
    baris,
  };
}

module.exports = { rekapPengiriman };
