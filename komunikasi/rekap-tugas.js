// Daftar tugas pagi dan rekap sore untuk grup tim, dikelompokkan per orang dengan tag nama.

const T = require('./tugas');
const lapLib = require('./laporan');
const { TIM } = require('./konfig');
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

const keUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const laporanSejak = (db, tim, sejak, sampai) => lapLib.daftarLaporan(db, { jenis: [tim], sejakUtc: keUtc(sejak), sampaiUtc: sampai && keUtc(sampai), limit: 100 });

/** Jumlah laporan tim per orang: "Budi (2), Rani (1)", atau null kalau tidak ada. */
function laporanMasuk(db, tim, sejak, sampai) {
  const hitung = new Map();
  for (const l of laporanSejak(db, tim, sejak, sampai)) hitung.set(lapLib.namaPengirim(db, l), (hitung.get(lapLib.namaPengirim(db, l)) || 0) + 1);
  return hitung.size ? [...hitung].map(([n, j]) => `${n} (${j})`).join(', ') : null;
}

/**
 * Tim dengan `hr`: per orang, tugas yang belum selesai (tenggatnya sampai hari ini), yang selesai sejak rekap sebelumnya,
 * dan jumlah laporannya. Yang ditag cuma yang masih punya tugas belum selesai. null kalau tidak ada apa-apa.
 */
function susunSoreHr(db, tim, sejak, anggota, refDate, sampai) {
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: tanggal, selesaiSejak: T.sekarang(sejak), limit: 200 });
  const laporan = laporanSejak(db, tim, sejak, sampai);
  if (!rows.length && !laporan.length) return null;

  const orang = new Map(); // nomor -> { nama, belum, selesai, laporan }
  const milik = (nomor, nama) => orang.get(nomor) || orang.set(nomor, { nama, belum: [], selesai: [], laporan: 0 }).get(nomor);
  const belum = rows.filter(T.terbuka);
  const selesai = rows.filter((t) => !T.terbuka(t)).sort((a, b) => a.id - b.id);
  // yang belum didahulukan, jadi orang yang masih ditunggu ada di atas
  for (const t of belum) milik(t.untuk_nomor, T.namaDari(db, t.untuk_nomor, t.untuk_nama)).belum.push(t);
  for (const t of selesai) milik(t.untuk_nomor, T.namaDari(db, t.untuk_nomor, t.untuk_nama)).selesai.push(t);
  for (const l of laporan) milik(l.pengirim_nomor, lapLib.namaPengirim(db, l)).laporan += 1;

  const teratas = (o) => String(o.nama).split(' ')[0].toLowerCase() === TIM[tim].teratas?.toLowerCase();
  const urut = [...orang].sort(([, a], [, b]) => teratas(b) - teratas(a)); // sisanya tetap di urutannya
  const mentions = [];
  const bagian = urut.map(([nomor, o]) => {
    const jid = o.belum.length ? anggota.get(nomor) : null;
    if (jid) mentions.push(jid);
    return [
      `*${o.nama}*${jid ? ` @${jid.split('@')[0]}` : ''}`,
      ...(o.belum.length ? [`🔴 *Belum (${o.belum.length})*`, ...o.belum.map((t) => T.barisTugas(db, t, { tagih: true, refDate }))] : []),
      ...(o.selesai.length ? [`✅ *Selesai (${o.selesai.length})*`, ...o.selesai.map((t) => `• ${T.formatId(t)} ${t.isi}`)] : []),
      o.laporan ? `📝 Laporan masuk: ${o.laporan}` : null,
    ].filter(Boolean).join('\n');
  });
  const teks = [
    `🌇 *Rekap tugas ${TIM[tim].nama}* · ${judulTanggal(tanggal)}\n${belum.length ? `✅ Selesai ${selesai.length} · 🔴 Belum ${belum.length}` : '👍 Tidak ada tugas yang lewat.'}`,
    ...bagian,
    belum.length ? `Ada yang sebenarnya sudah selesai? Balas pesan ini, misalnya "${belum.slice(0, 2).map(T.formatId).join(' dan ')} selesai".` : null,
  ].filter(Boolean).join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/** Pagi di grup cuma tugas yang sudah lewat tenggat; tugas hari ini dikirim ke orangnya (susunPagiPribadi). null kalau kosong. */
function susunPagi(db, tim, anggota = new Map(), refDate = new Date()) {
  const { tanggal } = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: tanggal, limit: 200 }).filter((t) => T.telat(t, refDate));
  if (!rows.length) return null;
  const { bagian, mentions } = perOrang(db, rows, anggota, refDate);
  const teks = [`☀️ *Tugas tim ${TIM[tim].nama}* · ${judulTanggal(tanggal)}`, '🔴 *TERLEWAT, BELUM SELESAI*', ...bagian, `_Sudah selesai atau ada kendala? Balas pesan ini, misalnya "${T.formatId(rows[0])} selesai", atau chat pribadi ke nomor ini._`].join('\n\n');
  return { teks, mentions, ids: rows.map((t) => t.id) };
}

/**
 * Yang selesai sejak rekap sebelumnya (Date), dan yang masih terbuka. null kalau tidak ada apa-apa.
 * `sampai` diisi saat rekap lama dikirim ulang, supaya laporan yang masuk sesudahnya tidak ikut dihitung.
 */
function susunSore(db, tim, sejak, anggota = new Map(), refDate = new Date(), sampai) {
  if (TIM[tim].hr) return susunSoreHr(db, tim, sejak, anggota, refDate, sampai);
  const w = waktuWib(refDate);
  const rows = T.daftarTugas(db, { tim: [tim], sampaiTanggal: w.tanggal, selesaiSejak: T.sekarang(sejak), limit: 200 }).sort((a, b) => (a.status !== 'SELESAI') - (b.status !== 'SELESAI'));
  const laporan = laporanMasuk(db, tim, sejak, sampai);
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
