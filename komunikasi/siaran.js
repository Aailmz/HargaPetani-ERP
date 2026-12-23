// Siaran: pengumuman atau pesan dari owner ke grup dan/atau orang. Isinya boleh beda per tujuan.
// Sasaran disimpan sebagai kode grup ("PO") atau nomor WA ("628...").

const fs = require('fs');
const path = require('path');
const lapLib = require('./laporan');
const { namaDari } = require('./tugas');
const { GRUP, jidGrup, grupUji } = require('./konfig');
const { jidDariNomor } = require('../erp/notif');

const STATUS = { DRAF: 'DRAF', TERKIRIM: 'TERKIRIM', BATAL: 'BATAL', DITARIK: 'DITARIK' };
const MAKS_NAMA = 10;

const formatId = (id) => `S${id}`;
const parseId = (x) => Number(String(x ?? '').match(/(\d+)\s*$/)?.[1]) || null;
const utc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

// ========== DATA ==========

const bentuk = (row) => (row ? { ...row, pesan: JSON.parse(row.pesan_json), files: JSON.parse(row.file_json) } : null);
const getSiaran = (db, id) => bentuk(id && db.prepare('SELECT * FROM siaran WHERE id = ?').get(id));

/** pesan: [{ isi, grup: [kode], orang: [nomor] }] */
function buatSiaran(db, { dari, pesan }) {
  const r = db.prepare('INSERT INTO siaran (dari_nomor, dari_nama, pesan_json) VALUES (?, ?, ?)').run(dari.nomor, dari.nama || null, JSON.stringify(pesan));
  return getSiaran(db, r.lastInsertRowid);
}

function perbarui(db, id, kolom) {
  const k = Object.keys(kolom);
  db.prepare(`UPDATE siaran SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE id = ?`).run(...k.map((x) => kolom[x]), id);
  return getSiaran(db, id);
}

/** Pindahkan lampiran pesan ini ke folder data, menggantikan lampiran siaran yang lama. */
function gantiFile(db, id, lampiran, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const files = lampiran.map((lp, i) => {
    const tujuan = path.join(dir, `${formatId(id)}-${i + 1}-${Date.now().toString(36)}${path.extname(lp.path)}`);
    fs.copyFileSync(lp.path, tujuan);
    fs.unlinkSync(lp.path);
    lp.dipakai = true;
    return { path: tujuan, nama_asli: lp.namaAsli || null, mimetype: lp.mimetype || null, tipe: lp.tipe, ukuran: lp.ukuran || 0 };
  });
  return perbarui(db, id, { file_json: JSON.stringify(files) });
}

/** Draf siaran terakhir milik nomor ini (maksimal 2 hari), termasuk yang baru terkirim sebagian. */
function drafTerbuka(db, nomor) {
  return bentuk(db.prepare("SELECT * FROM siaran WHERE dari_nomor = ? AND status = 'DRAF' AND created_at >= ? ORDER BY id DESC LIMIT 1").get(nomor, utc(new Date(Date.now() - 2 * 86400000))));
}

function terakhirTerkirim(db, nomor) {
  return bentuk(db.prepare("SELECT * FROM siaran WHERE dari_nomor = ? AND status = 'TERKIRIM' AND dikirim_at >= ? ORDER BY id DESC LIMIT 1").get(nomor, utc(new Date(Date.now() - 2 * 86400000))));
}

function catatPesan(db, id, sasaran, chatJid, pesanId) {
  const ins = db.prepare('INSERT OR IGNORE INTO siaran_pesan (siaran_id, sasaran, chat_jid, pesan_id) VALUES (?, ?, ?, ?)');
  for (const s of sasaran) ins.run(id, s, chatJid, pesanId || '-');
}

const pesanTerkirim = (db, id) => db.prepare('SELECT * FROM siaran_pesan WHERE siaran_id = ?').all(id);

/** Siaran yang masuk ke chat pribadi nomor ini dalam 3 hari terakhir, terbaru dulu. */
function siaranMasuk(db, nomor) {
  return db
    .prepare("SELECT DISTINCT s.* FROM siaran_pesan sp JOIN siaran s ON s.id = sp.siaran_id WHERE sp.sasaran = ? AND sp.created_at >= ? AND s.status <> 'DITARIK' ORDER BY s.id DESC LIMIT 3")
    .all(nomor, utc(new Date(Date.now() - 3 * 86400000)))
    .map(bentuk);
}

// ========== TAMPILAN ==========

function ringkasSasaran(db, sasaran) {
  const grup = sasaran.filter((x) => GRUP[x]).map((x) => GRUP[x]);
  const orang = sasaran.filter((x) => !GRUP[x]).map((x) => namaDari(db, x));
  const nama = orang.length > MAKS_NAMA ? `${orang.slice(0, MAKS_NAMA).join(', ')}, dan ${orang.length - MAKS_NAMA} orang lagi` : orang.join(', ');
  return [grup.length ? `grup ${grup.join(', ')}` : null, nama].filter(Boolean).join('; ');
}

/** Titipan pesan untuk satu orang saja, bukan pengumuman. */
const pribadi = (s) => s.pesan.length === 1 && !s.pesan[0].grup.length && s.pesan[0].orang.length === 1;
/** Nama yang ditulis di pesannya. Pengumuman tanpa nama kecuali diminta; titipan pesan selalu bernama supaya orangnya tahu dari siapa. */
const namaTampil = (db, s) => s.atas_nama || (pribadi(s) ? namaDari(db, s.dari_nomor, s.dari_nama) : null);

/** Pesan persis seperti yang diterima. */
function teksSiaran(db, s, p) {
  const nama = namaTampil(db, s);
  const judul = pribadi(s) ? `💬 *Pesan dari ${nama}*` : `📢 *PENGUMUMAN*${nama ? `\nDari: ${nama}` : ''}`;
  return [judul, p.isi].filter(Boolean).join('\n\n');
}

/** Kiriman WA untuk satu versi pesan. Di mode percobaan semua grup jadi satu kiriman, dengan keterangan tujuan aslinya. */
function kiriman(db, s, p) {
  const teks = teksSiaran(db, s, p);
  const uji = grupUji();
  const grup = uji && p.grup.length ? [{ jid: uji, sasaran: p.grup, teks: `${teks}\n\n_(percobaan, nantinya ke ${ringkasSasaran(db, p.grup)})_` }] : p.grup.map((g) => ({ jid: jidGrup(g), sasaran: [g], teks }));
  return [...grup, ...p.orang.map((n) => ({ jid: jidDariNomor(n), sasaran: [n], nomor: n, teks: `${teks}\n\n_Balas di sini kalau ada pertanyaan, nanti kusampaikan._` }))];
}

function kartuPratinjau(db, s) {
  const sudah = new Set(pesanTerkirim(db, s.id).map((x) => x.sasaran));
  const garis = '──────────';
  return [
    `📝 *Cek siaran dulu ya* · ${formatId(s.id)}${s.files.length ? `\nLampiran: ${lapLib.ringkasFile(s.files)} (ikut ke semua tujuan)` : ''}${grupUji() ? '\n_Masih mode percobaan: yang untuk grup masuk ke grup percobaan._' : ''}`,
    ...s.pesan.flatMap((p) => [`${garis}\n➡️ *Ke ${ringkasSasaran(db, [...p.grup, ...p.orang])}*`, teksSiaran(db, s, p)]),
    garis,
    sudah.size ? `_Sudah terkirim ke ${ringkasSasaran(db, [...sudah])}. Yang itu tidak dikirimi lagi._` : null,
    'Balas *ok* untuk kirim, atau tulis yang perlu diganti. *Batal* kalau tidak jadi.',
  ].filter(Boolean).join('\n\n');
}

module.exports = {
  STATUS,
  formatId,
  parseId,
  getSiaran,
  buatSiaran,
  perbarui,
  gantiFile,
  drafTerbuka,
  terakhirTerkirim,
  catatPesan,
  pesanTerkirim,
  siaranMasuk,
  namaTampil,
  ringkasSasaran,
  kiriman,
  kartuPratinjau,
};
