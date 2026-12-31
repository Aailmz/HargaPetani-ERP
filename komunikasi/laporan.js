// Penyimpanan laporan: draf -> terkirim -> dikoreksi / ditarik, berikut file dan pesan WA yang membahasnya.

const fs = require('fs');
const path = require('path');
const { normalNomor, LABEL_PERAN, getPengguna } = require('../erp/pengguna');
const { formatWaktu, formatWaktuDb, potong } = require('../utils');
const { JENIS, BELUM_JELAS, labelTujuan } = require('./konfig');

const STATUS = { DRAF: 'DRAF', KOREKSI: 'KOREKSI', MENGIRIM: 'MENGIRIM', TERKIRIM: 'TERKIRIM', BATAL: 'BATAL', DITARIK: 'DITARIK' };
const DRAF_JAM = 24; // draf yang didiamkan lebih lama dari ini tidak ditawarkan lagi
const MAKS_PERTANYAAN = 3;

const formatId = (id) => `LAP-${String(id).padStart(4, '0')}`;

function parseId(x) {
  const m = String(x ?? '').match(/(\d+)\s*$/);
  return m ? Number(m[1]) : null;
}

const namaJenis = (jenis) => JENIS[jenis]?.label || 'Belum jelas jenisnya';
const jenisSah = (jenis) => jenis in JENIS || jenis === BELUM_JELAS;

function rapikanDaftar(arr) {
  return (Array.isArray(arr) ? arr : []).map((x) => String(x).trim()).filter(Boolean).slice(0, MAKS_PERTANYAAN);
}

function getLaporan(db, id) {
  const row = db.prepare('SELECT * FROM laporan WHERE id = ?').get(id);
  if (!row) return null;
  return {
    ...row,
    pertanyaan: row.pertanyaan_json ? JSON.parse(row.pertanyaan_json) : [],
    dok: row.dok_json ? JSON.parse(row.dok_json) : null, // { po }, { terima }, { bayar }, atau { batch }, lihat dokumen.js, bayar.js, dan batch.js
    files: db.prepare('SELECT * FROM laporan_file WHERE laporan_id = ? ORDER BY id').all(id),
  };
}

/** Foto nota pembelian: tidak ikut ke grup, dikirim batch.js ke operator dan keuangan saja. */
const fileTertutup = (lap) => lap.dok?.batch?.aksi === 'BELI';

const simpanDok = (dok) => (dok ? JSON.stringify(dok) : null);

function buatLaporan(db, { jenis, judul, isi, teksAsli, pertanyaan, pengirim, dok = null }) {
  const r = db
    .prepare('INSERT INTO laporan (jenis, judul, isi, teks_asli, pertanyaan_json, pengirim_nomor, pengirim_nama, dok_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(jenis, potong(String(judul).trim(), 100), String(isi).trim(), teksAsli || '', JSON.stringify(rapikanDaftar(pertanyaan)), normalNomor(pengirim.nomor), pengirim.nama || null, simpanDok(dok));
  return getLaporan(db, r.lastInsertRowid);
}

/** Ubah draf. Laporan yang sudah terkirim masuk status KOREKSI; isi lamanya disimpan supaya koreksi bisa dibatalkan. dok undefined = tetap. */
function ubahLaporan(db, id, { jenis, judul, isi, pertanyaan, tambahanAsli, dok }) {
  const lama = getLaporan(db, id);
  if (![STATUS.DRAF, STATUS.KOREKSI, STATUS.TERKIRIM].includes(lama.status)) return null;
  const mulaiKoreksi = lama.status === STATUS.TERKIRIM;
  db.prepare(`
    UPDATE laporan SET jenis = ?, judul = ?, isi = ?, pertanyaan_json = ?, teks_asli = ?, status = ?, isi_lama_json = ?, dok_json = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    jenis || lama.jenis,
    judul ? potong(String(judul).trim(), 100) : lama.judul,
    isi ? String(isi).trim() : lama.isi,
    JSON.stringify(pertanyaan === undefined ? lama.pertanyaan : rapikanDaftar(pertanyaan)),
    tambahanAsli ? `${lama.teks_asli}\n--- Tambahan ${formatWaktu()} ---\n${tambahanAsli}` : lama.teks_asli,
    mulaiKoreksi ? STATUS.KOREKSI : lama.status,
    mulaiKoreksi ? JSON.stringify({ judul: lama.judul, isi: lama.isi, pertanyaan: lama.pertanyaan, dok: lama.dok }) : lama.isi_lama_json,
    simpanDok(dok === undefined ? lama.dok : dok),
    id,
  );
  return getLaporan(db, id);
}

/** Draf dibatalkan. Koreksi yang dibatalkan mengembalikan isi yang sudah terkirim ke grup. */
function batalkanDraf(db, id) {
  const lap = getLaporan(db, id);
  if (lap?.status === STATUS.DRAF) {
    db.prepare('UPDATE laporan SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(STATUS.BATAL, id);
  } else if (lap?.status === STATUS.KOREKSI) {
    const lama = JSON.parse(lap.isi_lama_json);
    db.prepare('UPDATE laporan SET status = ?, judul = ?, isi = ?, pertanyaan_json = ?, dok_json = ?, isi_lama_json = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(STATUS.TERKIRIM, lama.judul, lama.isi, JSON.stringify(lama.pertanyaan), simpanDok(lama.dok), id);
    db.prepare('DELETE FROM laporan_file WHERE laporan_id = ? AND versi_kirim IS NULL').run(id);
  } else return null;
  return { koreksi: lap.status === STATUS.KOREKSI, laporan: getLaporan(db, id) };
}

/** Pindahkan file sementara ke folder laporan dan kaitkan ke laporan ini. */
function simpanFile(db, id, lampiran, dir) {
  fs.mkdirSync(dir, { recursive: true });
  let urut = db.prepare('SELECT COUNT(*) AS n FROM laporan_file WHERE laporan_id = ?').get(id).n;
  for (const lp of lampiran) {
    if (!lp.path || lp.dipakai || !fs.existsSync(lp.path)) continue;
    const tujuan = path.join(dir, `${formatId(id)}-${++urut}-${Date.now().toString(36)}${path.extname(lp.path)}`);
    fs.copyFileSync(lp.path, tujuan);
    fs.unlinkSync(lp.path);
    lp.dipakai = true;
    lp.path = tujuan; // masih bisa ikut ke pemberi tugas di giliran yang sama
    db.prepare('INSERT INTO laporan_file (laporan_id, path, nama_asli, mimetype, tipe, ukuran) VALUES (?, ?, ?, ?, ?, ?)').run(id, tujuan, lp.namaAsli || null, lp.mimetype || null, lp.tipe, lp.ukuran || 0);
  }
}

function lepasFile(db, id) {
  return db.prepare('DELETE FROM laporan_file WHERE laporan_id = ? AND versi_kirim IS NULL').run(id).changes;
}

// ========== PENGIRIMAN ==========

/** Kunci laporan untuk dikirim; false kalau sudah dikirim atau sedang dikirim oleh giliran lain. */
function kunciKirim(db, id) {
  return db.prepare(`UPDATE laporan SET status = 'MENGIRIM' WHERE id = ? AND status IN ('DRAF', 'KOREKSI')`).run(id).changes === 1;
}

function gagalKirim(db, id) {
  db.prepare(`UPDATE laporan SET status = CASE WHEN isi_lama_json IS NULL THEN 'DRAF' ELSE 'KOREKSI' END WHERE id = ? AND status = 'MENGIRIM'`).run(id);
}

function tandaiTerkirim(db, id, grupJid) {
  db.prepare(`
    UPDATE laporan SET status = 'TERKIRIM', grup_jid = ?, isi_lama_json = NULL, updated_at = CURRENT_TIMESTAMP,
      versi = CASE WHEN dikirim_at IS NULL THEN versi ELSE versi + 1 END, dikirim_at = COALESCE(dikirim_at, CURRENT_TIMESTAMP)
    WHERE id = ?
  `).run(grupJid, id);
}

/** Bot mati di tengah pengiriman: kembalikan ke draf supaya pengirim bisa mengulang. */
function pulihkanMengirim(db) {
  db.prepare(`UPDATE laporan SET status = CASE WHEN isi_lama_json IS NULL THEN 'DRAF' ELSE 'KOREKSI' END WHERE status = 'MENGIRIM'`).run();
}

// ========== PESAN WA ==========

function catatPesan(db, { chatJid, pesanId, laporanId, peran, dariBot = true, penulisJid = null, teks = null, balasKe = null }) {
  if (!pesanId) return;
  db.prepare(`
    INSERT OR REPLACE INTO laporan_pesan (chat_jid, pesan_id, laporan_id, peran, dari_bot, penulis_jid, teks, balas_ke) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(chatJid, pesanId, laporanId, peran, dariBot ? 1 : 0, penulisJid, teks ? potong(teks, 1000) : null, balasKe);
}

function cariPesan(db, pesanId) {
  return (pesanId && db.prepare('SELECT * FROM laporan_pesan WHERE pesan_id = ?').get(pesanId)) || null;
}

function pesanLaporan(db, laporanId, peran = 'LAPORAN') {
  return db.prepare('SELECT * FROM laporan_pesan WHERE laporan_id = ? AND peran = ? ORDER BY rowid').all(laporanId, peran);
}

/** Bentuk pesan minimal untuk mengutip (quoted) pesan lama. */
function untukDikutip(row) {
  if (!row) return null;
  return { key: { remoteJid: row.chat_jid, id: row.pesan_id, fromMe: !!row.dari_bot, participant: row.penulis_jid || undefined }, message: { conversation: row.teks || 'Laporan' } };
}

// ========== CARI ==========

function drafTerbuka(db, nomor) {
  return db
    .prepare(`SELECT id FROM laporan WHERE pengirim_nomor = ? AND status IN ('DRAF', 'KOREKSI') AND updated_at >= datetime('now', ?) ORDER BY id`)
    .all(nomor, `-${DRAF_JAM} hours`)
    .map((r) => getLaporan(db, r.id));
}

/** Batas UTC (format SQLite) untuk tengah malam WIB tanggal itu. */
function awalHariUtc(iso) {
  return new Date(`${iso}T00:00:00+07:00`).toISOString().slice(0, 19).replace('T', ' ');
}

/** Laporan terkirim. `jenis`: daftar jenis yang boleh dilihat; `nomor`: laporan milik nomor ini selalu ikut. */
function daftarLaporan(db, { jenis = [], nomor = null, hanyaJenis, sejakUtc, sampaiUtc, kataKunci, status = [STATUS.TERKIRIM, STATUS.KOREKSI], limit = 20 }) {
  const where = [`status IN (${status.map(() => '?').join(',')})`, 'dikirim_at IS NOT NULL'];
  const val = [...status];
  where.push(`(${jenis.length ? `jenis IN (${jenis.map(() => '?').join(',')})` : '0'} OR pengirim_nomor = ?)`);
  val.push(...jenis, nomor || '');
  if (hanyaJenis) where.push('jenis = ?') && val.push(hanyaJenis);
  if (sejakUtc) where.push('dikirim_at >= ?') && val.push(sejakUtc);
  if (sampaiUtc) where.push('dikirim_at < ?') && val.push(sampaiUtc);
  if (kataKunci) where.push("(judul || ' ' || isi || ' ' || COALESCE(pengirim_nama, '')) LIKE ?") && val.push(`%${kataKunci}%`);
  return db.prepare(`SELECT id FROM laporan WHERE ${where.join(' AND ')} ORDER BY dikirim_at DESC, id DESC LIMIT ?`).all(...val, Math.min(limit, 100)).map((r) => getLaporan(db, r.id));
}

// ========== TAMPILAN ==========

function ringkasFile(files) {
  const nama = { gambar: 'foto', voice: 'voice note', video: 'video', pdf: 'PDF', excel: 'Excel' };
  const jumlah = {};
  for (const f of files) jumlah[nama[f.tipe] || 'file'] = (jumlah[nama[f.tipe] || 'file'] || 0) + 1;
  return Object.entries(jumlah).map(([k, n]) => `${n} ${k}`).join(', ');
}

function namaDenganPeran(db, lap) {
  const p = getPengguna(db, lap.pengirim_nomor);
  const nama = p?.nama || lap.pengirim_nama || lap.pengirim_nomor;
  return p?.peran.length ? `${nama} (${p.peran.map((x) => LABEL_PERAN[x]).join(', ')})` : nama;
}

const namaPengirim = (db, lap) => getPengguna(db, lap.pengirim_nomor)?.nama || lap.pengirim_nama || lap.pengirim_nomor;

/** rincian: bagian yang dihitung sistem untuk surat jalan dan invoice (dokumen.js). */
function kartuPratinjau(lap, { peringatan = [], rincian } = {}) {
  const koreksi = lap.status === STATUS.KOREKSI;
  const fileBaru = lap.files.filter((f) => f.versi_kirim == null);
  const bagian = [
    `📝 *${koreksi ? 'Koreksi, cek dulu ya' : 'Cek dulu ya'}* · ${formatId(lap.id)}\nJenis: ${namaJenis(lap.jenis)}\nKe: ${labelTujuan(lap.jenis)}${fileBaru.length ? `\nLampiran: ${ringkasFile(fileBaru)}${fileTertutup(lap) ? ' (cuma ke operator dan keuangan)' : ''}` : ''}`,
    `*${lap.judul}*\n${lap.isi}`,
  ];
  if (rincian) bagian.push(rincian);
  const cek = [...lap.pertanyaan.map((x, i) => `${i + 1}. ${x}`), ...peringatan.map((x) => `⚠️ ${x}`)];
  if (cek.length) bagian.push(`*Perlu dicek:*\n${cek.join('\n')}`);
  bagian.push(
    lap.jenis === BELUM_JELAS
      ? 'Ini mau dikirim ke mana?'
      : `Balas *ok* untuk kirim${cek.length ? ' apa adanya' : ''}, atau tulis yang perlu dibetulkan. *Batal* kalau tidak jadi.`,
  );
  return bagian.join('\n\n');
}

/** tambahan: yang dihitung sistem, misalnya nomor batch dan expired (batch.js). */
function teksGrup(db, lap, { koreksi = false, tambahan = '' } = {}) {
  const j = JENIS[lap.jenis];
  const bagian = [
    `${j.emoji} *${koreksi ? 'KOREKSI ' : ''}${j.label.toUpperCase()}* · ${formatId(lap.id)}\nDari: ${namaDenganPeran(db, lap)} · ${formatWaktu()}`,
    `*${lap.judul}*\n${lap.isi}`,
  ];
  if (tambahan) bagian.push(tambahan);
  if (lap.pertanyaan.length) bagian.push(`⚠️ *Belum dipastikan:*\n${lap.pertanyaan.map((x) => `• ${x}`).join('\n')}`);
  bagian.push(`_Balas pesan ini untuk menjawab ${namaPengirim(db, lap)}._`);
  return bagian.join('\n\n');
}

function barisLaporan(db, lap) {
  return `${formatId(lap.id)} · ${namaJenis(lap.jenis)} · ${lap.judul} · ${namaPengirim(db, lap)} · ${formatWaktuDb(lap.dikirim_at)}`;
}

module.exports = {
  STATUS,
  DRAF_JAM,
  formatId,
  parseId,
  namaJenis,
  jenisSah,
  getLaporan,
  buatLaporan,
  ubahLaporan,
  batalkanDraf,
  fileTertutup,
  simpanFile,
  lepasFile,
  kunciKirim,
  gagalKirim,
  tandaiTerkirim,
  pulihkanMengirim,
  catatPesan,
  cariPesan,
  pesanLaporan,
  untukDikutip,
  drafTerbuka,
  daftarLaporan,
  awalHariUtc,
  ringkasFile,
  namaPengirim,
  kartuPratinjau,
  teksGrup,
  barisLaporan,
};
