// Daftar tugas pagi dan rekap sore untuk grup tim, dikelompokkan per orang dengan tag nama.

const T = require('./tugas');
const lapLib = require('./laporan');
const { TIM } = require('./konfig');
const { waktuWib } = require('../erp/pengingat');
const { geserHari } = require('../utils');

const judulTanggal = (tanggal) => new Date(`${tanggal}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Kelompokkan per orang; yang ada di grup ditag, yang tidak cukup disebut namanya. */
function perOrang(db, rows, anggota, refDate, opsi = {}) {
  const grup = new Map();
  for (const t of rows) grup.set(t.untuk_nomor, [...(grup.get(t.untuk_nomor) || []), t]);
  const mentions = [];
  const bagian = [...grup].map(([nomor, milik]) => {
    const jid = anggota.get(nomor);
    if (jid) mentions.push(jid);
    return `*${T.namaDari(db, nomor, milik[0].untuk_nama)}*${jid ? ` @${jid.split('@')[0]}` : ''}\n${milik.map((t) => T.barisTugas(db, t, { ...opsi, refDate })).join('\n')}`;
  });
  return { bagian, mentions };
}

/** Jumlah laporan tim per orang: "Budi (2), Rani (1)", atau null kalau tidak ada. */
function laporanMasuk(db, tim, sejak) {
  const hitung = new Map();
  for (const l of lapLib.daftarLaporan(db, { jenis: [tim], sejakUtc: sejak.toISOString().slice(0, 19).replace('T', ' '), limit: 100 })) hitung.set(lapLib.namaPengirim(db, l), (hitung.get(lapLib.namaPengirim(db, l)) || 0) + 1);
  return hitung.size ? [...hitung].map(([n, j]) => `${n} (${j})`).join(', ') : null;
}

/** Hari Minggu di minggu yang sama. */
const akhirMinggu = (tanggal) => geserHari(tanggal, (7 - new Date(`${tanggal}T00:00:00Z`).getUTCDay()) % 7);

/** Tim dengan `hr`: semua tugas terbuka yang terlewat, hari ini, dan sampai akhir minggu. null kalau kosong. */
function susunPagiHr(db, tim, anggota, refDate) {
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: akhirMinggu(tanggal), limit: 200 });
  if (!rows.length) return null;
  const kelompok = { '🔴 *TERLEWAT, BELUM SELESAI*': [], '📅 *HARI INI*': [], '🗓️ *MINGGU INI*': [], '📌 *TANPA TENGGAT*': [] };
  const [lewat, hariIni, mingguIni, tanpa] = Object.values(kelompok);
  for (const t of rows) (!t.tenggat ? tanpa : T.telat(t, refDate) ? lewat : t.tenggat.startsWith(tanggal) ? hariIni : mingguIni).push(t);
  const mentions = new Set();
  const isi = Object.entries(kelompok).filter(([, r]) => r.length).map(([judul, r]) => {
    const p = perOrang(db, r, anggota, refDate);
    p.mentions.forEach((m) => mentions.add(m));
    return [judul, ...p.bagian].join('\n\n');
  });
  const teks = [`☀️ *Tugas tim ${TIM[tim].nama}* · ${judulTanggal(tanggal)}`, ...isi, `_Sudah selesai atau ada kendala? Balas pesan ini, misalnya "${T.formatId(rows[0])} selesai", atau chat pribadi ke nomor ini._`].join('\n\n');
  return { teks, mentions: [...mentions], ids: rows.map((t) => t.id) };
}

/**
 * Tim dengan `hr`: tagih semua yang tenggatnya sampai hari ini dan tanyakan mana yang sudah selesai. Yang selesai sejak
 * rekap sebelumnya dan jumlah laporan masuk cukup satu baris. null kalau tidak ada apa-apa.
 */
function susunSoreHr(db, tim, sejak, anggota, refDate) {
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: tanggal, selesaiSejak: T.sekarang(sejak), limit: 200 });
  const laporan = laporanMasuk(db, tim, sejak);
  if (!rows.length && !laporan) return null;
  const lewat = rows.filter(T.terbuka);
  const selesai = rows.filter((t) => !T.terbuka(t)).map((t) => `${T.formatId(t)} (${T.namaDari(db, t.untuk_nomor, t.untuk_nama)})`);
  const { bagian, mentions } = perOrang(db, lewat, anggota, refDate, { tagih: true });
  const ringkas = [selesai.length ? `✅ Selesai: ${selesai.join(', ')}` : null, laporan ? `📝 Laporan masuk: ${laporan}` : null].filter(Boolean).join(' · ');
  const teks = [
    `🌇 *Tugas ${TIM[tim].nama}${lewat.length ? ' yang sudah lewat' : ''}* · ${judulTanggal(tanggal)}`,
    ...(lewat.length ? bagian : ['👍 Tidak ada tugas yang lewat.']),
    lewat.length ? `Mana yang sudah selesai? Balas pesan ini, misalnya "${lewat.slice(0, 2).map(T.formatId).join(' dan ')} selesai".` : null,
    ringkas ? `_${ringkas}_` : null,
  ].filter(Boolean).join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/** Tugas terbuka yang tenggatnya hari ini atau sudah telat (tugas lama tanpa tenggat ikut). null kalau kosong. */
function susunPagi(db, tim, anggota = new Map(), refDate = new Date()) {
  if (TIM[tim].hr) return susunPagiHr(db, tim, anggota, refDate);
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: tanggal, limit: 200 });
  if (!rows.length) return null;
  const { bagian, mentions } = perOrang(db, rows, anggota, refDate);
  const teks = [`☀️ *Tugas tim ${TIM[tim].nama}* · ${judulTanggal(tanggal)}`, ...bagian, `_Sudah selesai atau ada kendala? Balas pesan ini, misalnya "${T.formatId(rows[0])} selesai", atau chat pribadi ke nomor ini._`].join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/** Yang selesai sejak rekap sebelumnya (Date), dan yang masih terbuka. null kalau tidak ada apa-apa. */
function susunSore(db, tim, sejak, anggota = new Map(), refDate = new Date()) {
  if (TIM[tim].hr) return susunSoreHr(db, tim, sejak, anggota, refDate);
  const w = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: w.tanggal, selesaiSejak: T.sekarang(sejak), limit: 200 }).sort((a, b) => (a.status !== 'SELESAI') - (b.status !== 'SELESAI'));
  const laporan = laporanMasuk(db, tim, sejak);
  if (!rows.length && !laporan) return null;

  const selesai = rows.filter((t) => t.status === 'SELESAI').length;
  const { bagian, mentions } = perOrang(db, rows, anggota, refDate);
  const teks = [
    `🌇 *Rekap tim ${TIM[tim].nama}* · ${judulTanggal(w.tanggal)}${rows.length ? `\n✅ Selesai ${selesai} · ⏳ Belum ${rows.length - selesai}` : ''}`,
    ...bagian,
    laporan ? `📝 *Laporan masuk:* ${laporan}` : null,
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
    const awalan = (rows) => (rows.length > 1 ? `${T.formatId(rows[0])} ` : '');
    const teks = [
      bagian(`☀️ *Tugasmu hari ini* · ${judulTanggal(tanggal)}`, tugas, `_Balas "${awalan(tugas)}selesai", atau ceritakan kalau ada kendala._`),
      bagian('🕓 *Tenggat yang menunggu jawabanmu*', jawab, `_Balas "${awalan(jawab)}setuju", atau tulis tenggat lain._`),
      bagian('🔴 *Tugas darimu yang lewat tenggat*', titipan),
    ].filter(Boolean).join('\n\n');
    return { nomor, teks, ids: [...tugas, ...jawab, ...titipan].map((t) => t.id), tanya: jawab.map((t) => t.id) };
  });
}

module.exports = { susunPagi, susunSore, susunPagiPribadi };
