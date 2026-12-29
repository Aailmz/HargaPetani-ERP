// Tugas antar orang: siapa mengerjakan apa, dari siapa, kapan, dan sudah sampai mana. Semua waktu WIB.

const { TIM } = require('./konfig');
const { getPengguna, daftarPengguna, normalNomor } = require('../erp/pengguna');
const { waktuWib } = require('../erp/pengingat');
const { potong, BULAN_MAP } = require('../utils');

const STATUS = { BELUM: 'BELUM', KENDALA: 'KENDALA', SELESAI: 'SELESAI', BATAL: 'BATAL' };
const TERBUKA = `status IN ('BELUM', 'KENDALA')`;
// Kesepakatan tenggat. MENUNGGU: ditunggu jawaban yang ditugasi. NEGO: dia tidak setuju, ditunggu jawaban pemberi tugas.
const SEPAKAT = { SETUJU: 'SETUJU', MENUNGGU: 'MENUNGGU', NEGO: 'NEGO' };

const pad = (n) => String(n).padStart(2, '0');

// Nomor tugas: bulan dibuat + urutan di bulan itu, mulai lagi dari 1 tiap bulan. Satu urutan untuk semua tim.
const BULAN = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];
const formatId = (t) => `${BULAN[Number(t.periode.slice(5)) - 1]}-${pad(t.nomor)}`;
/** Nomor tugas di awal pesan orang: "des-02", "Des 2", atau nomor lama "T12". Sumber regex, tanpa membedakan huruf besar. */
const POLA_NOMOR = `(?:t\\d+|(?:${Object.keys(BULAN_MAP).join('|')})[a-z]*[\\s-]*\\d+)`;

/** Tugas dari nomornya, atau null. Bulan yang sama di beberapa tahun: yang terbaru. Angka saja ditolak karena bulannya tidak jelas. */
function cariNomor(db, teks) {
  const s = String(teks ?? '').trim().toLowerCase();
  const lama = s.match(/^t(\d+)$/);
  if (lama) return db.prepare('SELECT * FROM tugas WHERE nomor_lama = ?').get(Number(lama[1])) || null;
  const m = s.match(/^([a-z]{3})[a-z]*[\s-]*(\d+)$/);
  const bulan = m && BULAN_MAP[m[1]];
  if (!bulan) return null;
  return db.prepare('SELECT * FROM tugas WHERE substr(periode, 6) = ? AND nomor = ? ORDER BY periode DESC LIMIT 1').get(pad(bulan), Number(m[2])) || null;
}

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

/** Tenggat tanpa jam berlaku sampai akhir hari itu. */
function sudahLewat(w, refDate) {
  const kini = sekarang(refDate);
  return w.length > 10 ? w <= kini : w < kini.slice(0, 10);
}

const JAM_INGAT = '08:00'; // pengingat untuk tenggat tanpa jam

/**
 * Kapan orangnya diingatkan lewat chat pribadi: 1 jam sebelum tenggat (pengingat untuk diri sendiri tepat pada jamnya),
 * atau 08:00 di hari itu kalau tenggatnya tanpa jam. null kalau waktunya sudah lewat.
 */
function waktuIngat(tenggat, sendiri, refDate) {
  let w = `${tenggat} ${JAM_INGAT}`;
  if (tenggat.length > 10) w = sendiri ? tenggat : new Date(Date.parse(`${tenggat.replace(' ', 'T')}:00Z`) - 3600000).toISOString().slice(0, 16).replace('T', ' ');
  return sudahLewat(w, refDate) ? null : w;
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

/** Tim tugas terakhir orang ini, untuk menebak timnya kalau dia ada di beberapa tim dan timnya tidak disebut. */
const timTerakhir = (db, nomor) => db.prepare('SELECT tim FROM tugas WHERE untuk_nomor = ? AND tim IS NOT NULL ORDER BY id DESC LIMIT 1').get(nomor)?.tim;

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
  return { error: `"${teks}" tidak ada di daftar orang yang bisa dihubungi pengirim ini lewat bot. Yang bisa: ${kandidat.map((p) => p.nama || p.nomor).join(', ') || '(tidak ada)'}. Kalau orangnya belum terdaftar, minta operator mendaftarkan.` };
}

// ========== DATA ==========

const getTugas = (db, id) => (id && db.prepare('SELECT * FROM tugas WHERE id = ?').get(id)) || null;

function buatTugas(db, t, refDate) {
  const kini = sekarang(refDate);
  const periode = kini.slice(0, 7);
  const r = db
    .prepare('INSERT INTO tugas (periode, nomor, isi, untuk_nomor, untuk_nama, dari_nomor, dari_nama, tim, tenggat, ingatkan_at, persetujuan, created_at) VALUES (?, (SELECT COALESCE(MAX(nomor), 0) + 1 FROM tugas WHERE periode = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(periode, periode, potong(String(t.isi).trim(), 500), t.untuk.nomor, t.untuk.nama || null, t.dari.nomor, t.dari.nama || null, t.tim || null, t.tenggat || null, t.ingatkanAt || null, t.persetujuan || SEPAKAT.SETUJU, kini);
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

const fileTugas = (db, id) => db.prepare('SELECT * FROM tugas_file WHERE tugas_id = ? ORDER BY id').all(id);

/** files dari salinFile(). */
function catatFile(db, id, files) {
  const ins = db.prepare('INSERT INTO tugas_file (tugas_id, path, nama_asli, mimetype, tipe, ukuran) VALUES (?, ?, ?, ?, ?, ?)');
  for (const f of files) ins.run(id, f.path, f.nama_asli, f.mimetype, f.tipe, f.ukuran);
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

const idDiPesan = (db, pesanId) => db.prepare('SELECT tugas_id FROM tugas_pesan WHERE pesan_id = ?').all(pesanId).map((r) => r.tugas_id);

// ========== TAMPILAN ==========

const terbuka = (t) => t.status === STATUS.BELUM || t.status === STATUS.KENDALA;
const telat = (t, refDate) => terbuka(t) && !!t.tenggat && sudahLewat(t.tenggat, refDate);
/** Nomor yang ditunggu jawabannya soal tenggat, atau null kalau sudah sepakat. */
const giliran = (t) => (!terbuka(t) || t.persetujuan === SEPAKAT.SETUJU ? null : t.persetujuan === SEPAKAT.MENUNGGU ? t.untuk_nomor : t.dari_nomor);

/**
 * Satu baris di daftar. `untukSiapa`: tulis juga nama orangnya. `tagih`: untuk daftar di bawah judul "Belum",
 * jadi cukup poin biasa dan tenggatnya, tanpa pemberi tugas.
 */
function barisTugas(db, t, { untukSiapa = false, tagih = false, refDate } = {}) {
  const hariIni = sekarang(refDate).slice(0, 10);
  const info = [];
  if (untukSiapa) info.push(namaDari(db, t.untuk_nomor, t.untuk_nama));
  if (tagih) info.push(!t.tenggat ? 'tanpa tenggat' : t.tenggat.startsWith(hariIni) ? `hari ini${t.tenggat.length > 10 ? ` jam ${t.tenggat.slice(11)}` : ''}` : `tenggat ${tampilWaktu(t.tenggat).replace(/ \d{4}(?= jam|$)/, '')}`);
  else if (t.tenggat && t.status !== STATUS.SELESAI) {
    const sama = t.tenggat.slice(0, 10) === hariIni;
    info.push(telat(t, refDate) && !sama ? `telat, tenggat ${tampilWaktu(t.tenggat)}` : sama ? (t.tenggat.length > 10 ? `jam ${t.tenggat.slice(11)}` : 'hari ini') : tampilWaktu(t.tenggat));
  }
  if (!tagih && t.dari_nomor !== t.untuk_nomor) info.push(`dari ${namaDari(db, t.dari_nomor, t.dari_nama)}`);
  if (terbuka(t) && t.persetujuan === SEPAKAT.MENUNGGU) info.push('tenggat belum disetujui');
  if (terbuka(t) && t.persetujuan === SEPAKAT.NEGO) info.push(t.usul_tenggat ? `minta tenggat ${tampilWaktu(t.usul_tenggat)}` : `keberatan dengan tenggatnya: ${t.alasan_tenggat}`);
  if (t.status === STATUS.KENDALA) info.push(`kendala: ${t.kendala}`);
  if (t.status === STATUS.SELESAI && t.catatan) info.push(t.catatan);
  if (terbuka(t) && fileTugas(db, t.id).length) info.push('📎 ada file');
  const tanda = tagih ? '•' : t.status === STATUS.SELESAI ? '✅' : t.status === STATUS.KENDALA ? '⚠️' : t.status === STATUS.BATAL ? '🚫' : telat(t, refDate) ? '🔴' : '▫️';
  return `${tanda} ${tagih ? formatId(t) : `*${formatId(t)}*`} ${t.isi}${info.length ? ` (${info.join(' · ')})` : ''}`;
}

const PENUTUP_KARTU = {
  SETUJU: () => 'Balas *selesai* kalau sudah, atau ceritakan kalau ada kendala.',
  MENUNGGU: () => 'Setuju dengan tenggat ini? Balas *setuju*. Kalau tidak bisa, tulis bisanya kapan atau alasannya.',
  NEGO: (db, t) => `_Tenggatnya belum disepakati, masih menunggu jawaban ${namaDari(db, t.dari_nomor, t.dari_nama)}._\nBalas *selesai* kalau sudah.`,
};

/** Pesan pribadi ke orang yang ditugasi. */
function kartuTugas(db, t, judul, catatan) {
  return [
    `${judul} · ${formatId(t)}`,
    [`*${t.isi}*`, t.dari_nomor !== t.untuk_nomor ? `Dari: ${namaDari(db, t.dari_nomor, t.dari_nama)}` : null, t.tenggat ? `Tenggat: ${tampilWaktu(t.tenggat)}` : null].filter(Boolean).join('\n'),
    catatan,
    PENUTUP_KARTU[t.persetujuan](db, t),
  ].filter(Boolean).join('\n\n');
}

module.exports = {
  STATUS,
  SEPAKAT,
  formatId,
  POLA_NOMOR,
  cariNomor,
  sekarang,
  bacaWaktu,
  tampilWaktu,
  sudahLewat,
  JAM_INGAT,
  waktuIngat,
  timDari,
  timTerakhir,
  anggotaTim,
  namaDari,
  bolehDitugasi,
  cariOrang,
  getTugas,
  buatTugas,
  perbarui,
  daftarTugas,
  fileTugas,
  catatFile,
  catatPesan,
  cariByPesan,
  idDiPesan,
  terbuka,
  telat,
  giliran,
  barisTugas,
  kartuTugas,
};
