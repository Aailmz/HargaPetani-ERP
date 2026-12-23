// Tugas antar orang: siapa mengerjakan apa, dari siapa, kapan, dan sudah sampai mana. Semua waktu WIB.

const { TIM } = require('./konfig');
const { getPengguna, daftarPengguna, normalNomor } = require('../erp/pengguna');
const { waktuWib } = require('../erp/pengingat');
const { potong } = require('../utils');

const STATUS = { BELUM: 'BELUM', KENDALA: 'KENDALA', SELESAI: 'SELESAI', BATAL: 'BATAL' };
const TERBUKA = `status IN ('BELUM', 'KENDALA')`;

const formatId = (id) => `T${id}`;
function parseId(x) {
  const m = String(x ?? '').match(/(\d+)\s*$/);
  return m ? Number(m[1]) : null;
}

const pad = (n) => String(n).padStart(2, '0');
/** "2026-12-24 10:00" (WIB). */
function sekarang(refDate = new Date()) {
  const w = waktuWib(refDate);
  return `${w.tanggal} ${pad(w.jam)}:${pad(w.menit)}`;
}

/** Terima "YYYY-MM-DD" atau "YYYY-MM-DD HH:MM"; selain itu null. */
function bacaWaktu(teks) {
  const m = String(teks ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2})[:.](\d{2}))?$/);
  if (!m) return null;
  const tgl = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${tgl}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== tgl) return null;
  if (m[4] === undefined) return tgl;
  if (Number(m[4]) > 23 || Number(m[5]) > 59) return null;
  return `${tgl} ${pad(m[4])}:${m[5]}`;
}

function tampilWaktu(w) {
  if (!w) return '';
  const tgl = new Date(`${w.slice(0, 10)}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return w.length > 10 ? `${tgl} jam ${w.slice(11)}` : tgl;
}

// ========== ORANG DAN TIM ==========

/** Tim berdasarkan peran yang didaftarkan. Owner yang tidak didaftarkan tidak ikut tim mana pun. */
function timDari(db, nomor) {
  const p = getPengguna(db, nomor);
  return p?.aktif ? Object.keys(TIM).filter((t) => p.peran.includes(TIM[t].peran)) : [];
}

const anggotaTim = (db, tim) => daftarPengguna(db, { peran: TIM[tim].peran });
const namaDari = (db, nomor, cadangan) => getPengguna(db, nomor)?.nama || cadangan || nomor;

/** Orang yang boleh diberi tugas oleh nomor ini: operator ke siapa saja, lainnya ke sesama anggota tim. */
function bolehDitugasi(db, nomor, operator) {
  const semua = operator ? daftarPengguna(db).filter((p) => p.aktif && p.peran.length) : timDari(db, nomor).flatMap((t) => anggotaTim(db, t));
  return [...new Map(semua.map((p) => [p.nomor, p])).values()];
}

/** Cari satu orang dari nama atau nomor. Mengembalikan { orang } atau { error }. */
function cariOrang(kandidat, teks) {
  const s = String(teks || '').trim().replace(/^@/, '').toLowerCase();
  const nomor = /^[\d+\s-]{8,}$/.test(s) ? normalNomor(s) : null;
  const nama = (p) => String(p.nama || '').toLowerCase();
  const cocok = [
    (p) => nomor && p.nomor === nomor,
    (p) => nama(p) === s,
    (p) => nama(p).split(/\s+/).includes(s),
    (p) => s.length >= 3 && nama(p).startsWith(s),
  ];
  for (const f of cocok) {
    const hasil = s ? kandidat.filter(f) : [];
    if (hasil.length === 1) return { orang: hasil[0] };
    if (hasil.length > 1) return { error: `Ada beberapa orang bernama "${teks}": ${hasil.map((p) => `${p.nama} (${p.nomor})`).join(', ')}. Tanyakan yang mana.` };
  }
  return { error: `"${teks}" tidak ada di daftar orang yang bisa diberi tugas oleh pengirim ini. Yang bisa: ${kandidat.map((p) => p.nama || p.nomor).join(', ') || '(tidak ada)'}. Kalau orangnya belum terdaftar, minta operator mendaftarkan.` };
}

// ========== DATA ==========

const getTugas = (db, id) => (id && db.prepare('SELECT * FROM tugas WHERE id = ?').get(id)) || null;

function buatTugas(db, t, refDate) {
  const r = db
    .prepare('INSERT INTO tugas (isi, untuk_nomor, untuk_nama, dari_nomor, dari_nama, tim, tenggat, ingatkan_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(potong(String(t.isi).trim(), 500), t.untuk.nomor, t.untuk.nama || null, t.dari.nomor, t.dari.nama || null, t.tim || null, t.tenggat || null, t.ingatkanAt || null, sekarang(refDate));
  return getTugas(db, r.lastInsertRowid);
}

function perbarui(db, id, kolom) {
  const k = Object.keys(kolom);
  db.prepare(`UPDATE tugas SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map((x) => kolom[x]), id);
  return getTugas(db, id);
}

/** Tugas terbuka: yang bertenggat duluan, tanpa tenggat di belakang. */
function daftarTugas(db, { untuk, dari, tim, terbuka = true, selesaiSejak, sampaiTanggal, limit = 50 } = {}) {
  const where = [];
  const val = [];
  const syarat = [terbuka ? TERBUKA : null, selesaiSejak ? `(status = 'SELESAI' AND selesai_at >= ?)` : null].filter(Boolean);
  if (syarat.length) where.push(`(${syarat.join(' OR ')})`);
  if (selesaiSejak) val.push(selesaiSejak);
  if (untuk) where.push('untuk_nomor = ?') && val.push(untuk);
  if (dari) where.push('dari_nomor = ?') && val.push(dari);
  if (tim) where.push(`tim IN (${tim.map(() => '?').join(',') || 'NULL'})`) && val.push(...tim);
  if (sampaiTanggal) where.push("(status = 'SELESAI' OR tenggat IS NULL OR substr(tenggat, 1, 10) <= ?)") && val.push(sampaiTanggal);
  return db.prepare(`SELECT * FROM tugas ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY tenggat IS NULL, tenggat, id LIMIT ?`).all(...val, limit);
}

function catatPesan(db, chatJid, pesanId, ids) {
  if (!pesanId) return;
  const ins = db.prepare('INSERT OR IGNORE INTO tugas_pesan (chat_jid, pesan_id, tugas_id) VALUES (?, ?, ?)');
  for (const id of ids) ins.run(chatJid, pesanId, id);
}

function cariByPesan(db, pesanId) {
  if (!pesanId) return [];
  return db.prepare('SELECT t.* FROM tugas_pesan tp JOIN tugas t ON t.id = tp.tugas_id WHERE tp.pesan_id = ? ORDER BY t.id').all(pesanId);
}

// ========== TAMPILAN ==========

const terbuka = (t) => t.status === STATUS.BELUM || t.status === STATUS.KENDALA;
const telat = (t, refDate) => terbuka(t) && !!t.tenggat && (t.tenggat.length > 10 ? t.tenggat < sekarang(refDate) : t.tenggat < sekarang(refDate).slice(0, 10));

/** Satu baris di daftar. `untukSiapa`: tulis juga nama orangnya. */
function barisTugas(db, t, { untukSiapa = false, refDate } = {}) {
  const hariIni = sekarang(refDate).slice(0, 10);
  const info = [];
  if (untukSiapa) info.push(namaDari(db, t.untuk_nomor, t.untuk_nama));
  if (t.tenggat && t.status !== STATUS.SELESAI) {
    const sama = t.tenggat.slice(0, 10) === hariIni;
    info.push(telat(t, refDate) && !sama ? `telat, tenggat ${tampilWaktu(t.tenggat)}` : sama ? (t.tenggat.length > 10 ? `jam ${t.tenggat.slice(11)}` : 'hari ini') : tampilWaktu(t.tenggat));
  }
  if (t.dari_nomor !== t.untuk_nomor) info.push(`dari ${namaDari(db, t.dari_nomor, t.dari_nama)}`);
  if (t.status === STATUS.KENDALA) info.push(`kendala: ${t.kendala}`);
  if (t.status === STATUS.SELESAI && t.catatan) info.push(t.catatan);
  const tanda = t.status === STATUS.SELESAI ? '✅' : t.status === STATUS.KENDALA ? '⚠️' : t.status === STATUS.BATAL ? '🚫' : telat(t, refDate) ? '🔴' : '▫️';
  return `${tanda} *${formatId(t.id)}* ${t.isi}${info.length ? ` (${info.join(' · ')})` : ''}`;
}

/** Pesan pribadi ke orang yang ditugasi. */
function kartuTugas(db, t, judul) {
  return [
    `${judul} · ${formatId(t.id)}`,
    [`*${t.isi}*`, t.dari_nomor !== t.untuk_nomor ? `Dari: ${namaDari(db, t.dari_nomor, t.dari_nama)}` : null, t.tenggat ? `Tenggat: ${tampilWaktu(t.tenggat)}` : null].filter(Boolean).join('\n'),
    'Balas *selesai* kalau sudah, atau ceritakan kalau ada kendala.',
  ].join('\n\n');
}

module.exports = {
  STATUS,
  formatId,
  parseId,
  sekarang,
  bacaWaktu,
  tampilWaktu,
  timDari,
  anggotaTim,
  namaDari,
  bolehDitugasi,
  cariOrang,
  getTugas,
  buatTugas,
  perbarui,
  daftarTugas,
  catatPesan,
  cariByPesan,
  terbuka,
  barisTugas,
  kartuTugas,
};
