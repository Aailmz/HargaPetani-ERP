// Mengunggah lampiran laporan ke Google Drive lewat skrip penerima (scripts/penerima-foto.gs), satu per satu di latar belakang.
// Tautannya disimpan di tabel unggah_drive, lalu catat-sheets.js menulisnya di kolom Foto.
// Akun Google bot tidak punya ruang simpan di Drive, jadi filenya disimpan oleh skrip di akun pemilik sheet.

const fs = require('fs');
const path = require('path');

const JEDA_CEK_MS = 60 * 1000;
const MAKS_SEKALI = 10; // file per putaran
const BATAS_WAKTU_MS = 120 * 1000;
const JEDA_GAGAL_MENIT = [1, 5, 15, 30];
const MAKS_JEDA_FILE = 10; // 2^10 menit, sekitar 17 jam
const TIDAK_DICOBA_LAGI = '9999-12-31 00:00:00';

const LABEL = { gambar: 'Foto', pdf: 'PDF', excel: 'Excel', voice: 'Voice note', video: 'Video' };

const aturan = () => ({ url: (process.env.DRIVE_FOTO_URL || '').trim(), kunci: (process.env.DRIVE_FOTO_KUNCI || '').trim() });
const bulanWib = (utc) => new Date(Date.parse(`${utc.replace(' ', 'T')}Z`) + 7 * 3600000).toISOString().slice(0, 7);
const utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

/** Error yang kena semua file (jaringan, alamat atau kunci salah), bukan salah satu file saja. */
const soalLayanan = (pesan) => Object.assign(new Error(pesan), { soalLayanan: true });

async function kirimKeDrive(data) {
  const { url, kunci } = aturan();
  let teks;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kunci, ...data }), signal: AbortSignal.timeout(BATAS_WAKTU_MS) });
    teks = await r.text();
    if (!r.ok) throw new Error(`jawaban ${r.status}`);
  } catch (err) {
    throw soalLayanan(`Google Drive tidak bisa dihubungi (${err.message})`);
  }
  let hasil;
  try {
    hasil = JSON.parse(teks);
  } catch {
    throw soalLayanan('jawaban skrip penerima bukan yang diharapkan. Cek DRIVE_FOTO_URL dan pengaturan Web app (Who has access: Anyone)');
  }
  if (hasil.error === 'kunci salah') throw soalLayanan('DRIVE_FOTO_KUNCI beda dengan kunci di skrip penerima');
  if (!hasil.ok || !hasil.url) throw new Error(hasil.error || 'tidak ada tautan di jawabannya');
  return hasil.url;
}

/** Lampiran laporan yang sudah terkirim, dan file dari dump lama. Yang terbaru didahulukan. */
function antrian(db) {
  return db.prepare(`
    SELECT x.* FROM (
      SELECT printf('LAP-%04d', l.id) AS sumber, f.id AS urut, f.path, f.mimetype, f.tipe, COALESCE(l.dikirim_at, l.created_at) AS waktu
      FROM laporan_file f JOIN laporan l ON l.id = f.laporan_id
      WHERE l.status = 'TERKIRIM' AND f.versi_kirim IS NOT NULL
      UNION ALL
      SELECT printf('DUMP-%04d', e.id), f.id, f.path, f.mimetype, f.tipe, e.created_at
      FROM entri_file f JOIN entri e ON e.id = f.entri_id
      WHERE e.status = 'AKTIF'
    ) x LEFT JOIN unggah_drive u ON u.path = x.path
    WHERE u.url IS NULL AND (u.coba_lagi_at IS NULL OR u.coba_lagi_at <= datetime('now'))
    ORDER BY x.waktu DESC, x.urut LIMIT ?
  `).all(MAKS_SEKALI);
}

function buatPengunggah({ db, kirim = kirimKeDrive }) {
  let timer = null;
  let sibuk = false;
  let gagalBeruntun = 0;
  let jedaSampai = 0;

  const simpan = (f, { url = null, gagal = 0, cobaLagi = null }) => db.prepare(`
    INSERT INTO unggah_drive (path, sumber, tipe, urut, url, gagal, coba_lagi_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET url = excluded.url, gagal = excluded.gagal, coba_lagi_at = excluded.coba_lagi_at
  `).run(f.path, f.sumber, f.tipe, f.urut, url, gagal, cobaLagi);

  async function unggah(f) {
    const nama = path.basename(f.path).replace(/[^\w.-]/g, '_');
    if (!fs.existsSync(f.path)) {
      simpan(f, { gagal: 1, cobaLagi: TIDAK_DICOBA_LAGI });
      console.error(`⚠️ ${nama} tidak ada di folder data, jadi tidak diunggah ke Drive.`);
      return 0;
    }
    try {
      const isi = await fs.promises.readFile(f.path, 'base64');
      simpan(f, { url: await kirim({ nama, bulan: bulanWib(f.waktu), mimetype: (f.mimetype || '').split(';')[0], isi }) });
      return 1;
    } catch (err) {
      if (err.soalLayanan) throw err;
      const gagal = (db.prepare('SELECT gagal FROM unggah_drive WHERE path = ?').get(f.path)?.gagal || 0) + 1;
      const menit = 2 ** Math.min(gagal, MAKS_JEDA_FILE);
      simpan(f, { gagal, cobaLagi: utc(Date.now() + menit * 60000) });
      console.error(`❌ ${nama} gagal diunggah ke Drive (${gagal}x), dicoba lagi ${menit} menit lagi: ${err.message}`);
      return 0;
    }
  }

  async function cek() {
    if (sibuk || Date.now() < jedaSampai) return;
    sibuk = true;
    let jumlah = 0;
    try {
      for (const f of antrian(db)) jumlah += await unggah(f);
      gagalBeruntun = 0;
    } catch (err) {
      const menit = JEDA_GAGAL_MENIT[Math.min(gagalBeruntun++, JEDA_GAGAL_MENIT.length - 1)];
      jedaSampai = Date.now() + menit * 60000;
      console.error(`❌ Unggah ke Drive tertunda, dicoba lagi ${menit} menit lagi: ${err.message}.`);
    } finally {
      sibuk = false;
      if (jumlah) console.log(`📎 ${jumlah} file diunggah ke Drive`);
    }
  }

  return {
    cek,
    /** Aman dipanggil ulang saat bot tersambung lagi. */
    mulai() {
      const { url, kunci } = aturan();
      if (!url || !kunci) return 'Unggah foto ke Drive: mati (isi DRIVE_FOTO_URL dan DRIVE_FOTO_KUNCI)';
      clearInterval(timer);
      timer = setInterval(cek, JEDA_CEK_MS);
      timer.unref?.();
      cek();
      return 'Unggah foto ke Drive: aktif';
    },
  };
}

/** Map sumber -> [{ teks: 'Foto 1', url }], dinomori kalau jenisnya lebih dari satu. */
function tautanPerSumber(db) {
  const hasil = new Map();
  // nota pembelian tetap tersimpan di Drive, tapi tautannya tidak ditulis di sheet karena memuat harga beli
  const nota = new Set(db.prepare("SELECT printf('LAP-%04d', id) AS sumber FROM laporan WHERE json_extract(dok_json, '$.batch.aksi') = 'BELI'").all().map((r) => r.sumber));
  for (const f of db.prepare('SELECT sumber, tipe, url FROM unggah_drive WHERE url IS NOT NULL ORDER BY sumber, urut').all()) {
    if (nota.has(f.sumber)) continue;
    if (!hasil.has(f.sumber)) hasil.set(f.sumber, []);
    hasil.get(f.sumber).push({ label: LABEL[f.tipe] || 'File', url: f.url });
  }
  for (const [sumber, daftar] of hasil) {
    const ke = {};
    hasil.set(sumber, daftar.map(({ label, url }) => {
      ke[label] = (ke[label] || 0) + 1;
      return { teks: daftar.filter((x) => x.label === label).length > 1 ? `${label} ${ke[label]}` : label, url };
    }));
  }
  return hasil;
}

module.exports = { buatPengunggah, tautanPerSumber };
