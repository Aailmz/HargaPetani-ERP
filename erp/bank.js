// Tahap 4: adapter mutasi bank. Bank dan API-nya belum diketahui, jadi adapter pertama membaca file mutasi
// (CSV atau Excel hasil unduhan internet banking) yang dikirim keuangan ke bot. Adapter API bank cukup
// didaftarkan lewat daftarkanAdapter({ nama, ambilMutasi(dari, sampai) }) tanpa mengubah bagian lain.
// Mutasi TIDAK langsung jadi pembayaran: bot menyarankan invoice yang cocok, keuangan yang memutuskan.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { parseTanggalIndo, rupiah, tglDMY } = require('../utils');

const adapter = new Map();

function daftarkanAdapter(a) {
  if (!a?.nama || typeof a.ambilMutasi !== 'function') throw new Error('Adapter bank butuh nama dan ambilMutasi().');
  adapter.set(a.nama, a);
}

function getAdapter(nama = process.env.BANK_ADAPTER) {
  return nama ? adapter.get(nama) || null : null;
}

// ========== BACA FILE ==========

/** "1.260.000,00", "1,260,000.00", "Rp 1.260.000", "1260000 CR" -> 1260000 (bulat rupiah). */
function parseAngka(v) {
  if (typeof v === 'number') return Math.round(v);
  let s = String(v ?? '').trim().replace(/rp\.?|idr|\s/gi, '').replace(/(cr|db|dr)$/i, '');
  if (!s) return null;
  const neg = /^-|^\(.*\)$/.test(s);
  s = s.replace(/[()\-+]/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(neg ? -n : n);
}

function parseTanggalMutasi(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return parseTanggalIndo(s);
}

function pecahCsv(text) {
  const baris = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!baris.length) return [];
  const pemisah = [';', '\t', ','].sort((a, b) => baris[0].split(b).length - baris[0].split(a).length)[0];
  return baris.map((l) => {
    const sel = [];
    let cur = '';
    let kutip = false;
    for (const ch of l) {
      if (ch === '"') kutip = !kutip;
      else if (ch === pemisah && !kutip) {
        sel.push(cur);
        cur = '';
      } else cur += ch;
    }
    sel.push(cur);
    return sel.map((x) => x.trim());
  });
}

const POLA = {
  tanggal: /^(tanggal|tgl|date|tanggal transaksi|posting date|trans(action)? date)/i,
  keterangan: /(keterangan|deskripsi|description|uraian|remark|berita|narasi)/i,
  kredit: /^(kredit|credit|cr|masuk|mutasi masuk)$/i,
  debit: /^(debit|debet|db|dr|keluar|mutasi keluar)$/i,
  jumlah: /^(jumlah|amount|nominal|mutasi|nilai)$/i,
  jenis: /^(db\/cr|d\/k|cr\/db|jenis|tipe|type)$/i,
  ref: /(no\.? ?ref|reference|referensi|no transaksi|transaction id)/i,
};

/** Baris tabel (array of array) -> mutasi masuk [{ tanggal, jumlah, keterangan, ref }]. Mutasi keluar diabaikan. */
function barisKeMutasi(rows) {
  const idxHeader = rows.findIndex((r) => r.some((c) => POLA.tanggal.test(String(c))) && r.some((c) => POLA.kredit.test(String(c)) || POLA.jumlah.test(String(c))));
  if (idxHeader < 0) throw new Error('Kolom tanggal dan kredit/jumlah tidak ketemu di file mutasi.');
  const h = rows[idxHeader].map((c) => String(c).trim());
  const cari = (pola) => h.findIndex((c) => pola.test(c));
  const kol = { tanggal: cari(POLA.tanggal), keterangan: cari(POLA.keterangan), kredit: cari(POLA.kredit), debit: cari(POLA.debit), jumlah: cari(POLA.jumlah), jenis: cari(POLA.jenis), ref: cari(POLA.ref) };
  const hasil = [];
  for (const r of rows.slice(idxHeader + 1)) {
    const tanggal = parseTanggalMutasi(r[kol.tanggal]);
    if (!tanggal) continue;
    let jumlah = null;
    if (kol.kredit >= 0) jumlah = parseAngka(r[kol.kredit]);
    else if (kol.jumlah >= 0) {
      const raw = String(r[kol.jumlah] ?? '');
      const jenis = kol.jenis >= 0 ? String(r[kol.jenis] ?? '') : raw;
      const n = parseAngka(raw);
      jumlah = /\b(db|dr|d)\b/i.test(jenis) && !/\b(cr|k)\b/i.test(jenis) ? null : n;
    }
    if (!jumlah || jumlah <= 0) continue;
    hasil.push({ tanggal, jumlah, keterangan: kol.keterangan >= 0 ? String(r[kol.keterangan] ?? '').trim() : '', ref: kol.ref >= 0 ? String(r[kol.ref] ?? '').trim() : '' });
  }
  return hasil;
}

async function bacaFileMutasi(filePath, namaAsli) {
  const ext = path.extname(namaAsli || filePath).toLowerCase();
  if (ext === '.xlsx' || ext === '.xlsm') {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(filePath);
    const ws = wb.worksheets[0];
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      rows.push(row.values.slice(1).map((v) => (v && typeof v === 'object' && !(v instanceof Date) ? v.result ?? v.text ?? '' : v ?? '')));
    });
    return barisKeMutasi(rows);
  }
  return barisKeMutasi(pecahCsv(fs.readFileSync(filePath, 'utf8')));
}

// ========== SIMPAN & COCOKKAN ==========

/** Simpan mutasi masuk; yang sudah pernah diimpor (ref sama) dilewati. */
function simpanMutasi(db, mutasi, sumber = 'FILE') {
  const ins = db.prepare('INSERT OR IGNORE INTO bank_mutasi (sumber, ref_unik, tanggal, jumlah, keterangan) VALUES (?, ?, ?, ?, ?)');
  const kembar = new Map();
  let baru = 0;
  db.transaction(() => {
    for (const m of mutasi) {
      const dasar = m.ref ? `REF|${m.ref}` : `${m.tanggal}|${m.jumlah}|${m.keterangan}`;
      const ke = (kembar.get(dasar) || 0) + 1; // dua transfer identik di hari yang sama tetap dua mutasi
      kembar.set(dasar, ke);
      const ref = crypto.createHash('sha1').update(`${dasar}|${ke}`).digest('hex');
      baru += ins.run(sumber, ref, m.tanggal, m.jumlah, m.keterangan || null).changes;
    }
  })();
  return { baru, duplikat: mutasi.length - baru };
}

/** Saran invoice untuk satu mutasi: satu invoice dengan sisa persis sama, atau total sisa satu toko. */
function saranCocok(db, mutasi) {
  const { daftarTagihan } = require('./pembayaran');
  const buka = daftarTagihan(db);
  const saran = [];
  for (const t of buka) if (t.sisa_tagih === mutasi.jumlah) saran.push({ jenis: 'invoice', no_inv: [t.no_inv], toko: t.toko_nama });
  const perToko = new Map();
  for (const t of buka) {
    if (t.sisa_tagih <= 0) continue;
    const g = perToko.get(t.toko_id) || { toko: t.toko_nama, no_inv: [], total: 0 };
    g.no_inv.push(t.no_inv);
    g.total += t.sisa_tagih;
    perToko.set(t.toko_id, g);
  }
  for (const g of perToko.values()) if (g.no_inv.length > 1 && g.total === mutasi.jumlah) saran.push({ jenis: 'semua invoice toko', no_inv: g.no_inv, toko: g.toko });
  const ket = String(mutasi.keterangan || '').toUpperCase();
  return saran
    .map((s) => ({ ...s, nama_cocok: ket && s.toko && ket.includes(String(s.toko).toUpperCase().split(' ')[0]) }))
    .sort((a, b) => Number(b.nama_cocok) - Number(a.nama_cocok))
    .slice(0, 3);
}

function daftarMutasi(db, { status = 'BARU', limit = 30 } = {}) {
  return db
    .prepare('SELECT * FROM bank_mutasi WHERE status = ? ORDER BY tanggal, id LIMIT ?')
    .all(status, Math.min(limit, 100))
    .map((m) => ({ ...m, saran: status === 'BARU' ? saranCocok(db, m) : [] }));
}

function barisMutasi(m) {
  const saran = m.saran?.length ? ` · cocok: ${m.saran.map((s) => `${s.no_inv.join(' + ')} (${s.toko})`).join(' / ')}` : ' · belum ada invoice yang cocok';
  return `#${m.id} · ${tglDMY(m.tanggal)} · ${rupiah(m.jumlah)} · ${m.keterangan || '-'}${saran}`;
}

function abaikanMutasi(db, id, alasan) {
  const r = db.prepare("UPDATE bank_mutasi SET status = 'DIABAIKAN', keterangan = COALESCE(keterangan, '') || ? WHERE id = ? AND status = 'BARU'").run(alasan ? ` [diabaikan: ${alasan}]` : ' [diabaikan]', id);
  return r.changes ? { ok: true, pesan: `Mutasi #${id} diabaikan.` } : { ok: false, pesan: `Mutasi #${id} tidak ada atau sudah diproses.` };
}

/** Tarik mutasi lewat adapter API (kalau sudah dikonfigurasi). */
async function tarikMutasi(db, { dari, sampai } = {}) {
  const a = getAdapter();
  if (!a) return { ok: false, pesan: 'Adapter API bank belum dikonfigurasi. Untuk sekarang kirim file mutasi (CSV/Excel) ke bot.' };
  const mutasi = await a.ambilMutasi(dari, sampai);
  return { ok: true, ...simpanMutasi(db, mutasi, a.nama) };
}

module.exports = {
  daftarkanAdapter,
  getAdapter,
  parseAngka,
  pecahCsv,
  barisKeMutasi,
  bacaFileMutasi,
  simpanMutasi,
  saranCocok,
  daftarMutasi,
  barisMutasi,
  abaikanMutasi,
  tarikMutasi,
};
