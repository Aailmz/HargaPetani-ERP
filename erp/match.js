// Pencocokan toko dan produk toleran salah tulis (PRD 6.5)

const { normalTeks, tokenize, skorKemiripan } = require('./normal');

// ASUMSI (PRD 6.5): ambang kemiripan fuzzy = 0.75
const AMBANG_KEMIRIPAN = 0.75;
const SELISIH_JELAS = 0.08;

function cocokkanDaftar(query, daftar, aliasMap, kodeMap = null) {
  const qNorm = normalTeks(query);
  if (!qNorm) {
    return { status: 'TIDAK_KETEMU', hasil: null, kandidat: [] };
  }

  // 1. Sama persis setelah normalisasi, atau di tabel alias, atau kode persis
  if (kodeMap) {
    const qKode = String(query || '').trim().toUpperCase();
    if (kodeMap.has(qKode)) {
      const hit = kodeMap.get(qKode);
      return { status: 'COCOK', hasil: hit, kandidat: [hit], metode: 'kode' };
    }
  }
  if (aliasMap.has(qNorm)) {
    const hit = aliasMap.get(qNorm);
    return { status: 'COCOK', hasil: hit, kandidat: [hit], metode: 'alias' };
  }
  for (const item of daftar) {
    if (item.nama_norm === qNorm) {
      return { status: 'COCOK', hasil: item, kandidat: [item], metode: 'exact' };
    }
  }

  // 2. Semua token kueri ada di nama master
  const qTokens = tokenize(qNorm);
  if (qTokens.length > 0) {
    const tokenHits = [];
    for (const item of daftar) {
      const mTokens = new Set(item.nama_norm.split(' ').filter(Boolean));
      const semuaAda = qTokens.every((t) => mTokens.has(t));
      if (semuaAda) {
        const skor = skorKemiripan(qNorm, item.nama_norm);
        tokenHits.push({ item, skor });
      }
    }
    if (tokenHits.length === 1) {
      return { status: 'COCOK', hasil: tokenHits[0].item, kandidat: [tokenHits[0].item], metode: 'token' };
    }
    if (tokenHits.length > 1) {
      tokenHits.sort((a, b) => b.skor - a.skor);
      // Lebih dari satu master mengandung semua token kueri -> kembalikan kandidat (jangan pilih diam-diam)
      return {
        status: 'AMBIGU',
        hasil: null,
        kandidat: tokenHits.slice(0, 3).map((x) => x.item),
        metode: 'token',
      };
    }
  }

  // 3. Kemiripan (Jaccard token + Levenshtein) >= 0.75
  const fuzzy = [];
  for (const item of daftar) {
    const skor = skorKemiripan(qNorm, item.nama_norm);
    if (skor >= AMBANG_KEMIRIPAN) {
      fuzzy.push({ item, skor });
    }
  }
  // Cek juga kemiripan terhadap alias
  for (const [aliasNorm, item] of aliasMap.entries()) {
    const skor = skorKemiripan(qNorm, aliasNorm);
    if (skor >= AMBANG_KEMIRIPAN) {
      const existing = fuzzy.find((f) => f.item.id === item.id);
      if (!existing) fuzzy.push({ item, skor });
      else if (skor > existing.skor) existing.skor = skor;
    }
  }

  if (fuzzy.length === 0) {
    return { status: 'TIDAK_KETEMU', hasil: null, kandidat: [] };
  }

  fuzzy.sort((a, b) => b.skor - a.skor);
  if (fuzzy.length === 1 || fuzzy[0].skor - fuzzy[1].skor >= SELISIH_JELAS) {
    return {
      status: 'COCOK',
      hasil: fuzzy[0].item,
      kandidat: fuzzy.slice(0, 3).map((x) => x.item),
      metode: 'fuzzy',
    };
  }

  return {
    status: 'AMBIGU',
    hasil: null,
    kandidat: fuzzy.slice(0, 3).map((x) => x.item),
    metode: 'fuzzy',
  };
}

function cocokkanToko(db, query) {
  const daftar = db.prepare('SELECT * FROM toko WHERE aktif = 1').all();
  const byId = new Map(daftar.map((t) => [t.id, t]));
  const aliasRows = db.prepare('SELECT alias_norm, toko_id FROM toko_alias').all();
  const aliasMap = new Map();
  for (const r of aliasRows) {
    const t = byId.get(r.toko_id);
    if (t) aliasMap.set(r.alias_norm, t);
  }
  const kodeMap = new Map();
  for (const t of daftar) {
    if (t.kode) kodeMap.set(t.kode.toUpperCase(), t);
  }
  return cocokkanDaftar(query, daftar, aliasMap, kodeMap);
}

function cocokkanProduk(db, query) {
  const daftar = db.prepare('SELECT * FROM produk WHERE aktif = 1').all();
  const byId = new Map(daftar.map((p) => [p.id, p]));
  const aliasRows = db.prepare('SELECT alias_norm, produk_id FROM produk_alias').all();
  const aliasMap = new Map();
  for (const r of aliasRows) {
    const p = byId.get(r.produk_id);
    if (p) aliasMap.set(r.alias_norm, p);
  }
  return cocokkanDaftar(query, daftar, aliasMap, null);
}

function cariKandidatMaster(db, jenis, kataKunci, limit = 10) {
  const j = String(jenis || '').toLowerCase();
  const qNorm = normalTeks(kataKunci);
  const tbl = j === 'produk' ? 'produk' : 'toko';
  const rows = db.prepare(`SELECT * FROM ${tbl} WHERE aktif = 1`).all();
  if (!qNorm) return rows.slice(0, limit);

  const qTokens = tokenize(qNorm);
  const scored = rows
    .map((r) => {
      const semuaAda = qTokens.every((t) => r.nama_norm.includes(t));
      const skor = skorKemiripan(qNorm, r.nama_norm) + (semuaAda ? 0.5 : 0);
      return { row: r, skor, semuaAda };
    })
    .filter((x) => x.semuaAda || x.skor >= 0.45)
    .sort((a, b) => b.skor - a.skor);

  return scored.slice(0, limit).map((x) => x.row);
}

module.exports = {
  AMBANG_KEMIRIPAN,
  cocokkanToko,
  cocokkanProduk,
  cariKandidatMaster,
};
