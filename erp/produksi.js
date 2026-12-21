// Tahap 2: stok vs PO dan kabar ke produksi.
// Produksi tidak 1:1 dengan PO. Hanya kalau stok gudang tidak cukup untuk PO yang di-approve,
// bot membuat permintaan produksi (kekurangan + buffer produk) dan mengabari peran PRODUKSI.
// Stok tetap teoritis (belum opname). PO tetap jalan walau stok kurang; kirim sebagian diatur di lapangan.

const { hitungStok, getGudangDefault, LABEL_STOK } = require('./stok');
const { cocokkanProduk } = require('./match');
const { logPerubahan } = require('./master');
const { normalNomor } = require('./pengguna');
const { hariIniWIB, tglDMY } = require('../utils');

const STATUS_PERMINTAAN = { OPEN: 'OPEN', SELESAI: 'SELESAI', DIBATALKAN: 'DIBATALKAN' };

/** "24 botol (2 karton)" atau "30 botol (2 karton + 6)" kalau isi per karton diketahui. */
function formatQty(qty, isiPerKarton) {
  const dasar = `${qty} botol`;
  const isi = Number(isiPerKarton);
  if (!isi || isi <= 0 || qty < isi) return dasar;
  const karton = Math.floor(qty / isi);
  const sisa = qty % isi;
  return `${dasar} (${karton} karton${sisa ? ` + ${sisa}` : ''})`;
}

function getProduk(db, id) {
  return db.prepare('SELECT * FROM produk WHERE id = ?').get(id);
}

/**
 * Qty yang sudah dijanjikan ke PO lain yang di-approve tapi belum keluar gudang (stok belum terpotong):
 * qty PO dikurangi yang sudah ada di surat jalan aktif. PO yang sisanya ditutup tidak dihitung.
 */
function qtyDipesan(db, gudang, produkId, kecualiPesananId) {
  return db
    .prepare(`
      SELECT COALESCE(SUM(MAX(0, pi.qty - COALESCE((
        SELECT SUM(gi.qty) FROM pengiriman_item gi JOIN pengiriman g ON g.id = gi.pengiriman_id
        WHERE g.pesanan_id = p.id AND g.status = 'AKTIF' AND gi.produk_id = pi.produk_id
      ), 0))), 0) AS s
      FROM pesanan_item pi JOIN pesanan p ON p.id = pi.pesanan_id
      WHERE p.status IN ('DISETUJUI', 'DIKIRIM') AND p.sisa_ditutup = 0 AND p.gudang = ? AND pi.produk_id = ? AND p.id <> ?
    `)
    .get(gudang, produkId, kecualiPesananId ?? -1).s;
}

/** Sisa permintaan produksi yang masih jalan (belum masuk gudang). */
function qtySedangDiproduksi(db, gudang, produkId, { kecualiPesananId = null, hanyaPesananId = null } = {}) {
  let sql = `
    SELECT COALESCE(SUM(qty_diminta - qty_terpenuhi), 0) AS s
    FROM permintaan_produksi WHERE status = 'OPEN' AND gudang = ? AND produk_id = ?`;
  const params = [gudang, produkId];
  if (hanyaPesananId != null) {
    sql += ' AND pesanan_id = ?';
    params.push(hanyaPesananId);
  } else if (kecualiPesananId != null) {
    sql += ' AND (pesanan_id IS NULL OR pesanan_id <> ?)';
    params.push(kecualiPesananId);
  }
  return db.prepare(sql).get(...params).s;
}

/** Qty per produk dalam satu PO (produk yang sama digabung). */
function kebutuhanPo(pesanan) {
  const map = new Map();
  for (const it of pesanan.items || []) {
    const ada = map.get(it.produk_id) || { produk_id: it.produk_id, produk: it.produk, qty: 0 };
    ada.qty += it.qty;
    map.set(it.produk_id, ada);
  }
  return [...map.values()];
}

/**
 * Cek stok gudang PO terhadap kebutuhannya. Kalau kurang, buat permintaan produksi (kekurangan + buffer).
 * Dipanggil saat PO di-approve dan saat PO yang sudah di-approve diubah (hanya menambah permintaan, tidak mengurangi).
 */
function cekKebutuhanProduksi(db, pesanan, ctx = {}) {
  if (!pesanan || pesanan.status !== 'DISETUJUI') return { ok: true, dicek: false, detail: [], permintaan_baru: [], permintaan_dibatalkan: [] };
  const gudang = pesanan.gudang;

  // PO diubah: produk dihapus atau gudang diganti -> permintaan lama untuk itu tidak relevan lagi.
  const produkPo = kebutuhanPo(pesanan).map((k) => k.produk_id);
  const usang = db
    .prepare(`
      SELECT pp.*, pr.nama AS produk, pr.isi_per_karton FROM permintaan_produksi pp JOIN produk pr ON pr.id = pp.produk_id
      WHERE pp.pesanan_id = ? AND pp.status = 'OPEN'
        AND (pp.gudang <> ? OR pp.produk_id NOT IN (${produkPo.map(() => '?').join(',') || 'NULL'}))
    `)
    .all(pesanan.id, gudang, ...produkPo)
    .map((r) => ({ ...r, sisa: r.qty_diminta - r.qty_terpenuhi }));
  if (usang.length) {
    const upd = db.prepare("UPDATE permintaan_produksi SET status = 'DIBATALKAN', catatan = 'PO diubah', updated_at = CURRENT_TIMESTAMP WHERE id = ?");
    db.transaction(() => usang.forEach((r) => upd.run(r.id)))();
  }

  const stok = hitungStok(db, { gudang });
  if (!stok.bisa_dihitung) {
    return { ok: true, dicek: false, bisa_dihitung: false, gudang, pesan: `Stok ${gudang} ${stok.pesan}, jadi belum bisa dicek otomatis.`, detail: [], permintaan_baru: [], permintaan_dibatalkan: usang };
  }
  const stokById = new Map(stok.items.map((x) => [x.produk_id, x.teoritis]));

  const detail = kebutuhanPo(pesanan).map((k) => {
    const produk = getProduk(db, k.produk_id);
    const teoritis = stokById.get(k.produk_id) ?? 0;
    const dipesanLain = qtyDipesan(db, gudang, k.produk_id, pesanan.id);
    const diproduksiLain = qtySedangDiproduksi(db, gudang, k.produk_id, { kecualiPesananId: pesanan.id });
    const tersedia = teoritis - dipesanLain + diproduksiLain;
    const kurang = Math.max(0, k.qty - Math.max(0, tersedia));
    const sudahDiminta = qtySedangDiproduksi(db, gudang, k.produk_id, { hanyaPesananId: pesanan.id });
    const pernahDiminta = db
      .prepare("SELECT COUNT(*) AS c FROM permintaan_produksi WHERE pesanan_id = ? AND produk_id = ? AND status <> 'DIBATALKAN'")
      .get(pesanan.id, k.produk_id).c;
    const tambahan = Math.max(0, kurang - sudahDiminta);
    const buffer = tambahan > 0 && !pernahDiminta ? Number(produk?.buffer) || 0 : 0;
    return {
      produk_id: k.produk_id,
      produk: k.produk,
      isi_per_karton: produk?.isi_per_karton || null,
      qty: k.qty,
      stok: teoritis,
      dipesan_po_lain: dipesanLain,
      sedang_diproduksi: diproduksiLain,
      tersedia,
      kurang,
      sudah_diminta: sudahDiminta,
      tambahan,
      buffer,
      diminta: tambahan > 0 ? tambahan + buffer : 0,
    };
  });

  const baru = detail.filter((d) => d.diminta > 0);
  const permintaanBaru = [];
  if (baru.length) {
    const ins = db.prepare(`
      INSERT INTO permintaan_produksi (pesanan_id, produk_id, gudang, qty_kurang, buffer, qty_diminta)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    db.transaction(() => {
      for (const d of baru) {
        const r = ins.run(pesanan.id, d.produk_id, gudang, d.tambahan, d.buffer, d.diminta);
        permintaanBaru.push({ id: r.lastInsertRowid, ...d });
      }
      require('./pesanan').catatEvent(db, pesanan.id, {
        aksi: 'PERLU_PRODUKSI',
        ctx,
        catatan: baru.map((d) => `${d.produk} ${d.diminta}`).join(', '),
        data: baru.map((d) => ({ produk_id: d.produk_id, kurang: d.tambahan, buffer: d.buffer, diminta: d.diminta })),
      });
    })();
  }

  return {
    ok: true,
    dicek: true,
    bisa_dihitung: true,
    gudang,
    cukup: detail.every((d) => d.kurang === 0),
    detail,
    permintaan_baru: permintaanBaru,
    permintaan_dibatalkan: usang,
  };
}

/** Satu baris ringkas untuk kartu operator/sales. */
function ringkasStok(hasil) {
  if (!hasil || !hasil.dicek) return hasil?.pesan ? `ℹ️ ${hasil.pesan}` : null;
  if (hasil.cukup) return `📦 Stok ${hasil.gudang} cukup (${LABEL_STOK}).`;
  const kurang = hasil.detail.filter((d) => d.kurang > 0).map((d) => `${d.produk} kurang ${d.kurang}`);
  const ekor = hasil.permintaan_baru.length ? 'sudah dikabari ke produksi' : 'sudah ada permintaan produksi sebelumnya';
  return `⚠️ Stok ${hasil.gudang} kurang: ${kurang.join(', ')}. ${ekor[0].toUpperCase()}${ekor.slice(1)}.`;
}

/** Pesan untuk tim produksi. */
function formatPesanProduksi(pesanan, hasil) {
  const lines = [`🏭 *PERLU PRODUKSI* · PO ${pesanan.no_po} (${pesanan.toko_nama})`, `Gudang: ${hasil.gudang} · Kirim: ${tglDMY(pesanan.tanggal_kirim)}`];
  hasil.permintaan_baru.forEach((d, i) => {
    const rincian = d.buffer ? `kurang ${d.tambahan} + buffer ${d.buffer}` : `kurang ${d.tambahan}`;
    lines.push(`${i + 1}. ${d.produk} · ${rincian} = *${formatQty(d.diminta, d.isi_per_karton)}*`);
    lines.push(`   stok ${d.stok}, dipesan PO lain ${d.dipesan_po_lain}, sedang diproduksi ${d.sedang_diproduksi}`);
  });
  lines.push('Kalau sudah jadi dan masuk gudang, lapor ke sini, contoh: "sudah produksi lemon madu 250 2 karton".');
  return lines.join('\n');
}

/** Pesan untuk tim produksi kalau permintaan dibatalkan (PO batal atau diubah). */
function formatPesanBatalProduksi(pesanan, rows, alasan) {
  const lines = [`🚫 *PERMINTAAN PRODUKSI DIBATALKAN* · PO ${pesanan.no_po} (${pesanan.toko_nama})${alasan ? `: ${alasan}` : ''}`];
  rows.forEach((r, i) => lines.push(`${i + 1}. ${r.produk} · ${formatQty(r.sisa, r.isi_per_karton)} (gudang ${r.gudang})`));
  lines.push('Kalau sudah terlanjur diproduksi, tetap lapor ke sini supaya stoknya tercatat.');
  return lines.join('\n');
}

/** Tutup permintaan yang masih OPEN untuk PO yang batal/ditolak. */
function batalkanPermintaanPesanan(db, pesananId, alasan = null) {
  const rows = db
    .prepare(`
      SELECT pp.*, pr.nama AS produk, pr.isi_per_karton
      FROM permintaan_produksi pp JOIN produk pr ON pr.id = pp.produk_id
      WHERE pp.pesanan_id = ? AND pp.status = 'OPEN'
    `)
    .all(pesananId);
  if (rows.length) {
    db.prepare(`
      UPDATE permintaan_produksi SET status = 'DIBATALKAN', catatan = ?, updated_at = CURRENT_TIMESTAMP
      WHERE pesanan_id = ? AND status = 'OPEN'
    `).run(alasan, pesananId);
  }
  return rows.map((r) => ({ ...r, sisa: r.qty_diminta - r.qty_terpenuhi }));
}

/** Permintaan produksi yang masih jalan, digabung per produk dan gudang. */
function daftarKebutuhan(db, { gudang = null } = {}) {
  const rows = db
    .prepare(`
      SELECT pp.produk_id, pr.nama AS produk, pr.isi_per_karton, pp.gudang,
             SUM(pp.qty_diminta - pp.qty_terpenuhi) AS sisa,
             GROUP_CONCAT(COALESCE(p.no_po, '-'), ', ') AS po,
             MIN(pp.created_at) AS sejak
      FROM permintaan_produksi pp
      JOIN produk pr ON pr.id = pp.produk_id
      LEFT JOIN pesanan p ON p.id = pp.pesanan_id
      WHERE pp.status = 'OPEN' ${gudang ? 'AND pp.gudang = ?' : ''}
      GROUP BY pp.produk_id, pp.gudang
      ORDER BY sejak
    `)
    .all(...(gudang ? [String(gudang).toUpperCase()] : []));
  return rows;
}

function formatDaftarKebutuhan(rows) {
  if (!rows.length) return '🏭 Tidak ada permintaan produksi yang masih jalan.';
  const lines = ['🏭 *KEBUTUHAN PRODUKSI*'];
  rows.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.produk} · *${formatQty(r.sisa, r.isi_per_karton)}* · gudang ${r.gudang} · PO ${r.po}`);
  });
  return lines.join('\n');
}

/**
 * Laporan hasil produksi yang sudah masuk gudang. Item boleh dalam botol atau karton.
 * Menambah stok_masuk (sumber PRODUKSI) dan menutup permintaan produksi secara FIFO.
 */
function laporProduksi(db, args = {}, ctx = {}) {
  const daftar = Array.isArray(args.item) ? args.item : [];
  if (!daftar.length) return { ok: false, pesan: 'Sebutkan produk dan jumlah yang sudah diproduksi.' };

  const item = [];
  for (const raw of daftar) {
    const m = cocokkanProduk(db, raw.produk);
    if (m.status !== 'COCOK') {
      return { ok: false, pesan: `Produk "${raw.produk}" tidak ketemu atau ambigu.`, kandidat: (m.kandidat || []).slice(0, 3).map((k) => k.nama) };
    }
    const produk = m.hasil;
    const qtyInput = Math.round(Number(raw.qty));
    if (!Number.isFinite(qtyInput) || qtyInput <= 0 || qtyInput > 99999) return { ok: false, pesan: `Jumlah ${produk.nama} tidak valid.` };
    const karton = /karton|dus|box|ctn/i.test(String(raw.satuan || ''));
    if (karton && !produk.isi_per_karton) {
      return { ok: false, perlu_isi_karton: true, pesan: `Isi per karton ${produk.nama} belum diatur. Sebutkan jumlah botolnya, atau minta operator atur isi per karton dulu.` };
    }
    item.push({ produk, qty: karton ? qtyInput * produk.isi_per_karton : qtyInput, input: karton ? `${qtyInput} karton` : `${qtyInput} botol` });
  }

  // Gudang: yang disebut, atau gudang permintaan produksi tertua untuk produk ini, atau gudang default.
  let gudang = args.gudang ? String(args.gudang).toUpperCase() : null;
  if (!gudang) {
    const ids = item.map((x) => x.produk.id);
    const tertua = db
      .prepare(`SELECT gudang FROM permintaan_produksi WHERE status = 'OPEN' AND produk_id IN (${ids.map(() => '?').join(',')}) ORDER BY id LIMIT 1`)
      .get(...ids);
    gudang = tertua?.gudang || getGudangDefault(process.env.GUDANG_PRODUKSI);
  }
  if (!db.prepare('SELECT 1 FROM gudang WHERE kode = ?').get(gudang)) return { ok: false, pesan: `Gudang "${gudang}" tidak dikenal.` };

  const tanggal = hariIniWIB(ctx.refDate || new Date());
  const oleh = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'produksi';
  const terpenuhi = [];
  const pesananTersentuh = new Set();
  const masukIds = [];

  db.transaction(() => {
    const insMasuk = db.prepare(`
      INSERT INTO stok_masuk (tanggal, gudang, produk_id, qty, sumber, catatan) VALUES (?, ?, ?, ?, 'PRODUKSI', ?)
    `);
    const ambilOpen = db.prepare(`
      SELECT pp.*, p.no_po FROM permintaan_produksi pp LEFT JOIN pesanan p ON p.id = pp.pesanan_id
      WHERE pp.status = 'OPEN' AND pp.gudang = ? AND pp.produk_id = ? ORDER BY pp.id
    `);
    const updReq = db.prepare(`
      UPDATE permintaan_produksi SET qty_terpenuhi = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `);
    for (const it of item) {
      const r = insMasuk.run(tanggal, gudang, it.produk.id, it.qty, `Lapor produksi oleh ${oleh}${args.catatan ? `: ${args.catatan}` : ''}`);
      masukIds.push(r.lastInsertRowid);
      logPerubahan(db, { oleh, aksi: 'LAPOR_PRODUKSI', tabel: 'stok_masuk', rec_id: r.lastInsertRowid, sesudah: { gudang, produk_id: it.produk.id, qty: it.qty } });
      let sisa = it.qty;
      for (const req of ambilOpen.all(gudang, it.produk.id)) {
        if (sisa <= 0) break;
        const butuh = req.qty_diminta - req.qty_terpenuhi;
        const ambil = Math.min(butuh, sisa);
        sisa -= ambil;
        const selesai = ambil >= butuh;
        updReq.run(req.qty_terpenuhi + ambil, selesai ? STATUS_PERMINTAAN.SELESAI : STATUS_PERMINTAAN.OPEN, req.id);
        terpenuhi.push({ permintaan_id: req.id, pesanan_id: req.pesanan_id, no_po: req.no_po, produk: it.produk.nama, qty: ambil, selesai });
        if (req.pesanan_id && selesai) pesananTersentuh.add(req.pesanan_id);
      }
    }
  })();

  // PO yang semua permintaan produksinya sudah terpenuhi: stoknya siap.
  const pesananLib = require('./pesanan');
  const pesananSiap = [];
  for (const id of pesananTersentuh) {
    const masihOpen = db.prepare("SELECT COUNT(*) AS c FROM permintaan_produksi WHERE pesanan_id = ? AND status = 'OPEN'").get(id).c;
    if (masihOpen) continue;
    const p = pesananLib.getPesanan(db, id);
    if (!p) continue;
    pesananLib.catatEvent(db, id, { aksi: 'STOK_SIAP', ctx, catatan: `stok dari produksi masuk ${gudang}` });
    pesananSiap.push(p);
  }

  const stok = hitungStok(db, { gudang });
  const stokById = new Map((stok.items || []).map((x) => [x.produk_id, x.teoritis]));
  const masuk = item.map((it) => ({
    produk_id: it.produk.id,
    produk: it.produk.nama,
    qty: it.qty,
    input: it.input,
    stok_sekarang: stok.bisa_dihitung ? stokById.get(it.produk.id) ?? null : null,
  }));
  const sisaKebutuhan = daftarKebutuhan(db, { gudang });

  const lines = [`🏭 *PRODUKSI MASUK* ${gudang} · dilaporkan ${oleh}`];
  masuk.forEach((m, i) => {
    const st = m.stok_sekarang == null ? '' : ` · stok sekarang ${m.stok_sekarang}`;
    lines.push(`${i + 1}. ${m.produk} +${m.qty} botol${m.input.includes('karton') ? ` (${m.input})` : ''}${st}`);
  });
  if (pesananSiap.length) lines.push(`✅ Stok siap untuk PO: ${pesananSiap.map((p) => `${p.no_po} (${p.toko_nama})`).join(', ')}`);
  const sisaProdukIni = sisaKebutuhan.filter((r) => item.some((it) => it.produk.id === r.produk_id));
  if (sisaProdukIni.length) lines.push(`Masih perlu: ${sisaProdukIni.map((r) => `${r.produk} ${formatQty(r.sisa, r.isi_per_karton)}`).join(', ')}`);

  return { ok: true, gudang, tanggal, stok_masuk_ids: masukIds, masuk, terpenuhi, pesanan_siap: pesananSiap, sisa_kebutuhan: sisaKebutuhan, kartu: lines.join('\n') };
}

/** Atur buffer produksi dan isi per karton satu produk (operator). */
function aturProduk(db, args = {}, { oleh } = {}) {
  const m = cocokkanProduk(db, args.produk);
  if (m.status !== 'COCOK') {
    return { ok: false, pesan: `Produk "${args.produk}" tidak ketemu atau ambigu.`, kandidat: (m.kandidat || []).slice(0, 3).map((k) => k.nama) };
  }
  const sebelum = getProduk(db, m.hasil.id);
  const ubah = {};
  for (const k of ['buffer', 'isi_per_karton']) {
    if (args[k] === undefined || args[k] === null) continue;
    const n = Math.round(Number(args[k]));
    if (!Number.isFinite(n) || n < 0 || n > 99999 || (k === 'isi_per_karton' && n === 0)) return { ok: false, pesan: `Nilai ${k.replace(/_/g, ' ')} tidak valid.` };
    ubah[k] = n;
  }
  if (!Object.keys(ubah).length) return { ok: false, pesan: 'Sebutkan buffer atau isi per karton yang mau diatur.' };
  db.transaction(() => {
    db.prepare(`UPDATE produk SET ${Object.keys(ubah).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...ubah, id: sebelum.id });
    logPerubahan(db, { oleh, aksi: 'ATUR_PRODUK', tabel: 'produk', rec_id: sebelum.id, sebelum: { buffer: sebelum.buffer, isi_per_karton: sebelum.isi_per_karton }, sesudah: ubah });
  })();
  const p = getProduk(db, sebelum.id);
  return {
    ok: true,
    produk: { id: p.id, nama: p.nama, buffer: p.buffer, isi_per_karton: p.isi_per_karton },
    pesan: `${p.nama}: buffer produksi ${p.buffer} botol, isi per karton ${p.isi_per_karton ?? 'belum diatur'}.`,
  };
}

/** Tambahan info untuk cek_stok: dipesan PO yang di-approve dan sedang diproduksi. */
function infoKomitmen(db, gudang, produkId) {
  return {
    dipesan_po: qtyDipesan(db, gudang, produkId, null),
    sedang_diproduksi: qtySedangDiproduksi(db, gudang, produkId),
  };
}

module.exports = {
  STATUS_PERMINTAAN,
  formatQty,
  cekKebutuhanProduksi,
  ringkasStok,
  formatPesanProduksi,
  formatPesanBatalProduksi,
  batalkanPermintaanPesanan,
  daftarKebutuhan,
  formatDaftarKebutuhan,
  laporProduksi,
  aturProduk,
  infoKomitmen,
};
