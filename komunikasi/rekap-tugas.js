// Daftar tugas pagi dan rekap sore untuk grup tim, dikelompokkan per orang dengan tag nama.

const T = require('./tugas');
const lapLib = require('./laporan');
const { TIM } = require('./konfig');
const { hariKerjaSebelum } = require('./ringkasan');
const { waktuWib } = require('../erp/pengingat');

const judulTanggal = (tanggal) => new Date(`${tanggal}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Kelompokkan per orang; yang ada di grup ditag, yang tidak cukup disebut namanya. */
function perOrang(db, rows, anggota, refDate) {
  const grup = new Map();
  for (const t of rows) grup.set(t.untuk_nomor, [...(grup.get(t.untuk_nomor) || []), t]);
  const mentions = [];
  const bagian = [...grup].map(([nomor, milik]) => {
    const jid = anggota.get(nomor);
    if (jid) mentions.push(jid);
    return `*${T.namaDari(db, nomor, milik[0].untuk_nama)}*${jid ? ` @${jid.split('@')[0]}` : ''}\n${milik.map((t) => T.barisTugas(db, t, { refDate })).join('\n')}`;
  });
  return { bagian, mentions };
}

/** Tugas terbuka yang tenggatnya hari ini atau sudah telat (tugas lama tanpa tenggat ikut). null kalau kosong. */
function susunPagi(db, tim, anggota = new Map(), refDate = new Date()) {
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: tanggal, limit: 200 });
  if (!rows.length) return null;
  const { bagian, mentions } = perOrang(db, rows, anggota, refDate);
  const teks = [`☀️ *Tugas tim ${TIM[tim].nama}* · ${judulTanggal(tanggal)}`, ...bagian, `_Sudah selesai atau ada kendala? Balas pesan ini, misalnya "${T.formatId(rows[0].id)} selesai", atau chat pribadi ke nomor ini._`].join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/** Yang selesai sejak rekap hari kerja sebelumnya, dan yang masih terbuka. null kalau tidak ada apa-apa. */
function susunSore(db, tim, jadwal, anggota = new Map(), refDate = new Date()) {
  const w = waktuWib(refDate);
  const jam = `${String(jadwal.jam).padStart(2, '0')}:${String(jadwal.menit).padStart(2, '0')}`;
  const sejak = `${hariKerjaSebelum(w)} ${jam}`;
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: w.tanggal, selesaiSejak: sejak, limit: 200 }).sort((a, b) => (a.status !== 'SELESAI') - (b.status !== 'SELESAI'));
  const laporan = lapLib.daftarLaporan(db, { jenis: [tim], sejakUtc: new Date(`${sejak.replace(' ', 'T')}:00+07:00`).toISOString().slice(0, 19).replace('T', ' '), limit: 100 });
  if (!rows.length && !laporan.length) return null;

  const selesai = rows.filter((t) => t.status === 'SELESAI').length;
  const { bagian, mentions } = perOrang(db, rows, anggota, refDate);
  const hitung = new Map();
  for (const l of laporan) hitung.set(lapLib.namaPengirim(db, l), (hitung.get(lapLib.namaPengirim(db, l)) || 0) + 1);
  const teks = [
    `🌇 *Rekap tim ${TIM[tim].nama}* · ${judulTanggal(w.tanggal)}${rows.length ? `\n✅ Selesai ${selesai} · ⏳ Belum ${rows.length - selesai}` : ''}`,
    ...bagian,
    laporan.length ? `📝 *Laporan masuk:* ${[...hitung].map(([n, j]) => `${n} (${j})`).join(', ')}` : null,
    rows.length > selesai ? '_Yang belum selesai muncul lagi di daftar hari kerja berikutnya._' : null,
  ].filter(Boolean).join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/**
 * Pesan pagi lewat chat pribadi, satu per orang: tugasnya hari ini dan yang telat, tenggat yang menunggu jawabannya
 * sejak kemarin atau sebelumnya, dan tugas darinya yang lewat tenggat (hanya yang tidak tampil di grup mana pun).
 */
function susunPagiPribadi(db, refDate = new Date()) {
  const { tanggal } = waktuWib(refDate);
  const orang = new Map(); // nomor -> { tugas, jawab, titipan }
  const milik = (nomor) => orang.get(nomor) || orang.set(nomor, { tugas: [], jawab: [], titipan: [] }).get(nomor);
  for (const t of T.daftarTugas(db, { limit: 500 })) {
    const hari = t.tenggat?.slice(0, 10);
    const sendiri = t.untuk_nomor === t.dari_nomor;
    const ditunggu = t.created_at.slice(0, 10) < tanggal ? T.giliran(t) : null;
    if (ditunggu) milik(ditunggu).jawab.push(t);
    // pengingat pribadi yang harinya sudah lewat tidak ditagih terus
    const basi = sendiri && !t.tim && hari !== tanggal;
    if (ditunggu !== t.untuk_nomor && !basi && (!hari || hari <= tanggal)) milik(t.untuk_nomor).tugas.push(t);
    if (ditunggu !== t.dari_nomor && !sendiri && !t.tim && hari < tanggal) milik(t.dari_nomor).titipan.push(t);
  }
  return [...orang].map(([nomor, { tugas, jawab, titipan }]) => {
    const bagian = (judul, rows, penutup) => (rows.length ? [judul, ...rows.map((t) => T.barisTugas(db, t, { untukSiapa: t.untuk_nomor !== nomor, refDate })), penutup].filter(Boolean).join('\n') : null);
    const awalan = (rows) => (rows.length > 1 ? `${T.formatId(rows[0].id)} ` : '');
    const teks = [
      bagian(`☀️ *Tugasmu hari ini* · ${judulTanggal(tanggal)}`, tugas, `_Balas "${awalan(tugas)}selesai", atau ceritakan kalau ada kendala._`),
      bagian('🕓 *Tenggat yang menunggu jawabanmu*', jawab, `_Balas "${awalan(jawab)}setuju", atau tulis tenggat lain._`),
      bagian('🔴 *Tugas darimu yang lewat tenggat*', titipan),
    ].filter(Boolean).join('\n\n');
    return { nomor, teks, ids: [...tugas, ...jawab, ...titipan].map((t) => t.id), tanya: jawab.map((t) => t.id) };
  });
}

module.exports = { susunPagi, susunSore, susunPagiPribadi };
