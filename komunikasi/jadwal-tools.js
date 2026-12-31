// Tool agent untuk mengatur pesan otomatis: libur, stop, nyalakan lagi, dan ganti jam. Hanya untuk owner di chat pribadi.

const A = require('./atur-jadwal');
const T = require('./tugas');
const { TIM } = require('./konfig');
const { geserHari } = require('../utils');

const SETERUSNYA = 'SETERUSNYA';
const PESAN = { type: 'array', items: { type: 'string', enum: Object.keys(A.PESAN) }, description: Object.entries(A.PESAN).map(([k, p]) => `${k} = ${p.nama}`).join('; ') + '.' };
const BERJAM = Object.keys(A.PESAN).filter((k) => !A.PESAN[k].tanpaJam);
const GRUP_TIM = { type: 'array', items: { type: 'string', enum: Object.keys(TIM) }, description: 'Isi kalau cuma untuk grup tim tertentu. Kosong = semua tim.' };
const DARI = { type: 'string', description: 'Tanggal mulai YYYY-MM-DD. Kosong = hari ini.' };
const SAMPAI = { type: 'string', description: `Tanggal terakhir YYYY-MM-DD, ikut dihitung (sama dengan tanggal mulai kalau cuma sehari). "${SETERUSNYA}" = berlaku terus sampai diubah lagi.` };
const tool = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TOOLS_JADWAL = [
  tool('stop_pesan_otomatis', 'Hentikan pesan otomatis bot, misalnya karena libur. Langsung berlaku dan bisa dinyalakan lagi.', { pesan: { ...PESAN, description: `Kosong = semua pesan otomatis (pakai ini untuk libur). ${PESAN.description}` }, tim: GRUP_TIM, dari: DARI, sampai: SAMPAI }, ['sampai']),
  tool('nyalakan_pesan_otomatis', 'Jalankan lagi pesan otomatis yang di-stop, atau batalkan libur yang sudah dijadwalkan.', {
    pesan: { ...PESAN, description: `Kosong = semua. ${PESAN.description}` },
    tim: GRUP_TIM,
    dari: { type: 'string', description: 'Isi (YYYY-MM-DD) hanya kalau yang dinyalakan tanggal tertentu, misalnya libur Jumat batal. Kosong = akhiri stop yang sedang berjalan mulai sekarang.' },
    sampai: { type: 'string', description: 'Tanggal terakhir YYYY-MM-DD. Kosong = sama dengan dari.' },
  }),
  tool('ubah_jam_pesan', 'Ganti jam kirim pesan otomatis, untuk seterusnya atau tanggal tertentu saja. Langsung berlaku.', { pesan: { ...PESAN, items: { type: 'string', enum: BERJAM } }, tim: GRUP_TIM, jam: { type: 'string', description: 'Jam baru HH:MM (WIB, 24 jam).' }, dari: DARI, sampai: SAMPAI }, ['pesan', 'jam', 'sampai']),
];

/** Kunci jadwal yang dimaksud. Menyebut tim saja berarti pesan di grup tim itu, bukan pesan ke chat pribadi. */
function pilihKunci(pesan, tim) {
  const larik = (x) => (Array.isArray(x) ? x : x ? [x] : []).map((y) => String(y).trim().toUpperCase()).filter(Boolean);
  const p = larik(pesan);
  const t = larik(tim);
  const asing = p.find((x) => !A.PESAN[x]) || t.find((x) => !TIM[x]);
  if (asing) return { error: `"${asing}" tidak dikenal. Pesan yang ada: ${Object.keys(A.PESAN).join(', ')}. Tim: ${Object.keys(TIM).join(', ')}.` };
  return { kunci: A.DAFTAR.filter((x) => (p.length ? p.includes(x.pesan) : !t.length || x.tim) && (!x.tim || !t.length || t.includes(x.tim))).map((x) => x.kunci) };
}

/** Mengembalikan { dari, sampai } (sampai null = seterusnya) atau { error }. */
function bacaRentang(dari, sampai) {
  const hariIni = T.sekarang().slice(0, 10);
  const tanggal = (x) => (T.bacaWaktu(x)?.length === 10 ? T.bacaWaktu(x) : null);
  const awal = dari ? tanggal(dari) : hariIni;
  const terus = String(sampai || '').trim().toUpperCase() === SETERUSNYA;
  if (!sampai) return { error: 'Belum jelas sampai kapan. Tanyakan untuk tanggal berapa saja, atau berlaku terus sampai dia mengubahnya lagi.' };
  const akhir = terus ? null : tanggal(sampai);
  if (!awal || (!terus && !akhir)) return { error: 'Tanggal tidak terbaca, pakai YYYY-MM-DD.' };
  const mulai = awal < hariIni ? hariIni : awal;
  if (terus) return { dari: mulai, sampai: null };
  if (akhir < hariIni) return { error: `Tanggal ${akhir} sudah lewat. Hari ini ${hariIni}.` };
  if (akhir < mulai) return { error: 'Tanggal akhirnya sebelum tanggal mulainya.' };
  if (akhir > geserHari(mulai, A.MAKS_HARI)) return { error: `Paling lama ${A.MAKS_HARI} hari sekali atur. Untuk yang lebih lama pakai "${SETERUSNYA}".` };
  if (!A.tanggalKerja(mulai, akhir).length) return { error: 'Tanggal itu Sabtu atau Minggu, memang tidak ada pesan otomatis.' };
  return { dari: mulai, sampai: akhir };
}

function buatEksekutorJadwal(ctx) {
  const { db } = ctx;
  const selesai = (...baris) => {
    ctx.kabar.push(baris.filter(Boolean).join('\n'));
    ctx.jadwalBerubah = true; // jadwal lengkapnya ditampilkan sekali di akhir giliran (agent.js)
    console.log(`🗓️ Jadwal diubah ${ctx.pengirim.nama}: ${baris[0]}`);
    return { ok: true, pesan: 'Sudah berlaku. Kabar dan jadwal terbarunya sudah ditampilkan otomatis.' };
  };
  const telanjur = (r) => (r.sudah.length ? `Yang hari ini sudah telanjur terkirim: ${A.namaPesan(r.sudah)}.` : null);

  return {
    async stop_pesan_otomatis({ pesan, tim, dari, sampai }) {
      const { kunci, error } = pilihKunci(pesan, tim);
      const r = error ? { error } : bacaRentang(dari, sampai);
      if (r.error) return r;
      const hasil = A.stop(db, { kunci, ...r });
      return selesai(
        `🔕 Oke, ${A.namaPesan(kunci)} stop ${r.sampai ? A.rentang(r.dari, r.sampai) : `mulai ${T.tampilWaktu(r.dari)} sampai kamu minta nyalakan lagi`}.`,
        telanjur(hasil),
        '_Pengingat tenggat tugas tetap masuk ke chat pribadi orangnya._',
      );
    },

    async nyalakan_pesan_otomatis({ pesan, tim, dari, sampai }) {
      const { kunci, error } = pilihKunci(pesan, tim);
      const r = error ? { error } : dari || sampai ? bacaRentang(dari, sampai || dari) : {};
      if (r.error) return r;
      if (r.sampai === null) return { error: `"${SETERUSNYA}" tidak berlaku di sini. Untuk menyalakan mulai sekarang, kosongkan dari dan sampai.` };
      const hasil = A.nyalakan(db, { kunci, ...r });
      if (!hasil.berubah.length && hasil.lewat.length) return { error: 'Jam kirimnya hari ini sudah lewat, jadi hari ini tetap tidak dikirim. Kalau dia tetap mau dikirim hari ini, minta jam baru yang belum lewat lalu pakai ubah_jam_pesan untuk hari ini.' };
      if (!hasil.berubah.length) return { error: 'Tidak ada yang sedang stop. Lihat JADWAL PESAN OTOMATIS; kalau maksudnya libur yang belum mulai, isi tanggalnya.' };
      return selesai(`🔔 Oke, ${A.namaPesan(hasil.berubah)} jalan lagi${r.dari ? ` ${A.rentang(r.dari, r.sampai)}` : ''}.`, hasil.lewat.length ? `Hari ini jamnya sudah lewat untuk ${A.namaPesan(hasil.lewat)}, jadi mulai hari kerja berikutnya.` : null);
    },

    async ubah_jam_pesan({ pesan, tim, jam, dari, sampai }) {
      if (!pesan?.length) return { error: 'Belum jelas pesan yang mana. Tanyakan.' };
      if ([].concat(pesan).some((p) => A.PESAN[String(p).trim().toUpperCase()]?.tanpaJam)) return { error: 'Jam jadwal canvassing diatur per jadwal, pakai atur_jadwal_canvassing.' };
      const j = A.bacaJam(jam);
      if (!j) return { error: 'Jamnya tidak terbaca, pakai HH:MM.' };
      const { kunci, error } = pilihKunci(pesan, tim);
      const r = error ? { error } : bacaRentang(dari, sampai);
      if (r.error) return r;
      const hasil = A.ubahJam(db, { kunci, jam: j, ...r });
      const stop = hasil.tetapStop.map((t) => T.tampilWaktu(t)).join(', ');
      if (!hasil.berubah.length) return { error: stop ? `Semua tanggal itu sedang stop (${stop}). Tanyakan apa mau dinyalakan.` : `Jam ${j} hari ini sudah lewat. Tanyakan jam lain, atau mulai hari kerja berikutnya.` };
      return selesai(
        `⏰ Oke, ${A.namaPesan(hasil.berubah)} jadi jam ${j}, ${r.sampai ? A.rentang(hasil.mulai, r.sampai) : `mulai ${T.tampilWaktu(hasil.mulai)}`}.`,
        hasil.lewat.length ? `Hari ini jam ${j} sudah lewat, jadi hari ini tidak ikut berubah.` : telanjur(hasil),
        stop ? `Tetap stop di ${stop}.` : null,
      );
    },
  };
}

module.exports = { TOOLS_JADWAL, buatEksekutorJadwal };
