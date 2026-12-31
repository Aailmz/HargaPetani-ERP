// Tahap 0: pengguna dan peran. Satu nomor WA bisa punya beberapa peran.
// Owner (OWNER_JID) otomatis punya semua peran. ERP_USERS lama dianggap OPERATOR.

const { nomorDariJid } = require('../utils');

const PERAN = ['OPERATOR', 'SALES', 'PRODUKSI', 'DRIVER', 'KEUANGAN', 'GROWTH', 'PURCHASING'];

const LABEL_PERAN = {
  OPERATOR: 'operator',
  SALES: 'sales',
  PRODUKSI: 'produksi',
  DRIVER: 'driver/fulfillment',
  KEUANGAN: 'keuangan',
  GROWTH: 'growth',
  PURCHASING: 'purchasing',
};

/** "0812-1234 5678", "+62 812...", "62812...@s.whatsapp.net" -> "628121234 5678" tanpa spasi. */
function normalNomor(input) {
  let s = nomorDariJid(String(input || '').trim());
  s = s.replace(/[^\d]/g, '');
  if (!s) return null;
  if (s.startsWith('0')) s = `62${s.slice(1)}`;
  else if (s.startsWith('8')) s = `62${s}`;
  return s.length >= 9 ? s : null;
}

function normalPeran(p) {
  const s = String(p || '').trim().toUpperCase();
  if (PERAN.includes(s)) return s;
  const alias = {
    ADMIN: 'OPERATOR',
    OPS: 'OPERATOR',
    SALESMAN: 'SALES',
    MARKETING: 'SALES',
    BMA: 'SALES',
    CANVASSING: 'SALES',
    TIM_GROWTH: 'GROWTH',
    GROWTH_TEAM: 'GROWTH',
    PABRIK: 'PRODUKSI',
    FULFILLMENT: 'DRIVER',
    KURIR: 'DRIVER',
    PENGIRIMAN: 'DRIVER',
    FINANCE: 'KEUANGAN',
    ACCOUNTING: 'KEUANGAN',
    FINANCE_ACCOUNTING: 'KEUANGAN',
    PEMBELIAN: 'PURCHASING',
    PEMBELI: 'PURCHASING',
    BELANJA: 'PURCHASING',
    PURCHASER: 'PURCHASING',
  };
  return alias[s.replace(/[\s/-]+/g, '_')] || null;
}

function ownerNomor() {
  return process.env.OWNER_JID ? normalNomor(process.env.OWNER_JID) : null;
}

function nomorErpUsersLama() {
  return String(process.env.ERP_USERS || '')
    .split(',')
    .map((s) => normalNomor(s))
    .filter(Boolean);
}

function getPengguna(db, nomorAtauJid) {
  const nomor = normalNomor(nomorAtauJid);
  if (!nomor) return null;
  const row = db.prepare('SELECT * FROM pengguna WHERE nomor = ?').get(nomor);
  if (!row) return null;
  const peran = db
    .prepare('SELECT peran FROM pengguna_peran WHERE pengguna_id = ? ORDER BY peran')
    .all(row.id)
    .map((r) => r.peran);
  return { ...row, peran };
}

/**
 * Peran efektif sebuah nomor. Owner = semua peran; nomor ERP_USERS lama = OPERATOR.
 * Pengguna nonaktif tidak punya peran (kecuali owner).
 */
function peranPengguna(db, jid, opts = {}) {
  const nomor = normalNomor(jid);
  const set = new Set();
  if (opts.isOwner || (nomor && nomor === ownerNomor())) PERAN.forEach((p) => set.add(p));
  if (nomor && nomorErpUsersLama().includes(nomor)) set.add('OPERATOR');
  const p = nomor ? getPengguna(db, nomor) : null;
  if (p && p.aktif) p.peran.forEach((x) => set.add(x));
  return PERAN.filter((x) => set.has(x));
}

function punyaPeran(peran, ...dicari) {
  return Array.isArray(peran) && dicari.some((p) => peran.includes(p));
}

/** Kode sales untuk nomor PO: kode yang diatur operator, atau 2 huruf pertama nama. */
function kodeSales(db, nomorAtauJid, namaCadangan) {
  const p = getPengguna(db, nomorAtauJid);
  if (p?.kode_sales) return p.kode_sales;
  const huruf = String(p?.nama || namaCadangan || '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  return huruf.length >= 2 ? huruf.slice(0, 2) : 'PO';
}

/**
 * Tambah/ubah pengguna: nama, kode sales, peran yang ditambah/dihapus, aktif/nonaktif.
 * Mengembalikan pengguna terbaru beserta perannya.
 */
function aturPengguna(db, input = {}, opts = {}) {
  const nomor = normalNomor(input.nomor);
  if (!nomor) return { ok: false, pesan: 'Nomor WA-nya belum ada atau tidak valid. Contoh: 0812xxxx atau 62812xxxx.' };

  const tambah = (input.tambah_peran || []).map(normalPeran);
  const hapus = (input.hapus_peran || []).map(normalPeran);
  const tidakDikenal = [...(input.tambah_peran || []), ...(input.hapus_peran || [])].filter((p) => !normalPeran(p));
  if (tidakDikenal.length) {
    return {
      ok: false,
      pesan: `Peran "${tidakDikenal.join(', ')}" tidak dikenal. Pilihan: ${PERAN.map((p) => LABEL_PERAN[p]).join(', ')}.`,
    };
  }

  let kode = input.kode_sales != null ? String(input.kode_sales).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : undefined;
  if (kode !== undefined && kode && (kode.length < 2 || kode.length > 4)) {
    return { ok: false, pesan: 'Kode sales harus 2 sampai 4 huruf/angka, contoh FR atau AR.' };
  }

  const sebelum = getPengguna(db, nomor);
  const tx = db.transaction(() => {
    if (!sebelum) {
      db.prepare('INSERT INTO pengguna (nomor, nama, kode_sales, aktif) VALUES (?, ?, ?, 1)').run(
        nomor,
        input.nama ? String(input.nama).trim() : null,
        kode || null
      );
    } else {
      const set = [];
      const val = [];
      if (input.nama) {
        set.push('nama = ?');
        val.push(String(input.nama).trim());
      }
      if (kode !== undefined) {
        set.push('kode_sales = ?');
        val.push(kode || null);
      }
      if (input.aktif !== undefined) {
        set.push('aktif = ?');
        val.push(input.aktif ? 1 : 0);
      }
      if (set.length) {
        set.push('updated_at = CURRENT_TIMESTAMP');
        db.prepare(`UPDATE pengguna SET ${set.join(', ')} WHERE id = ?`).run(...val, sebelum.id);
      }
    }
    const id = db.prepare('SELECT id FROM pengguna WHERE nomor = ?').get(nomor).id;
    for (const p of tambah) db.prepare('INSERT OR IGNORE INTO pengguna_peran (pengguna_id, peran) VALUES (?, ?)').run(id, p);
    for (const p of hapus) db.prepare('DELETE FROM pengguna_peran WHERE pengguna_id = ? AND peran = ?').run(id, p);
  });
  tx();

  const sesudah = getPengguna(db, nomor);
  try {
    require('./master').logPerubahan(db, {
      oleh: opts.oleh || 'user',
      aksi: sebelum ? 'UBAH_PENGGUNA' : 'TAMBAH_PENGGUNA',
      tabel: 'pengguna',
      rec_id: sesudah.id,
      sebelum,
      sesudah,
    });
  } catch {
    /* log opsional */
  }
  return { ok: true, pengguna: sesudah, baru: !sebelum, pesan: formatPengguna(sesudah) };
}

function formatPengguna(p) {
  const peran = p.peran.length ? p.peran.map((x) => LABEL_PERAN[x]).join(', ') : 'belum ada peran';
  const kode = p.kode_sales ? ` · kode ${p.kode_sales}` : '';
  const status = p.aktif ? '' : ' · nonaktif';
  return `${p.nama || '(tanpa nama)'} (${p.nomor})${kode}: ${peran}${status}`;
}

function daftarPengguna(db, opts = {}) {
  const rows = db.prepare('SELECT nomor FROM pengguna ORDER BY nama COLLATE NOCASE, nomor').all();
  const semua = rows.map((r) => getPengguna(db, r.nomor));
  return opts.peran ? semua.filter((p) => p.aktif && p.peran.includes(opts.peran)) : semua;
}

/** Nomor-nomor aktif yang punya peran tertentu (owner ikut untuk OPERATOR). */
function nomorDenganPeran(db, peran) {
  const set = new Set(daftarPengguna(db, { peran }).map((p) => p.nomor));
  if (peran === 'OPERATOR') {
    const o = ownerNomor();
    if (o) set.add(o);
    nomorErpUsersLama().forEach((n) => set.add(n));
  }
  return [...set];
}

module.exports = {
  PERAN,
  LABEL_PERAN,
  normalNomor,
  normalPeran,
  getPengguna,
  peranPengguna,
  punyaPeran,
  kodeSales,
  aturPengguna,
  formatPengguna,
  daftarPengguna,
  nomorDenganPeran,
};
