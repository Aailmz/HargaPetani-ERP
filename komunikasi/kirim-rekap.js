// Mengirim daftar pagi dan rekap sore ke grup tim, dan mengirim ulang yang terakhir kalau isinya keliru
// (tugasnya tercatat di tim yang salah). Satu rekap = { tim, pesan: 'TUGAS_PAGI' | 'TUGAS_SORE', tanggal, refDate }.

const T = require('./tugas');
const A = require('./atur-jadwal');
const PG = require('./pesan-grup');
const { susunPagi, susunSore } = require('./rekap-tugas');
const { TIM, grupUntuk } = require('./konfig');
const { geserHari } = require('../utils');

const REKAP_MAKS_HARI = 14; // setelah lama berhenti, rekap tidak menumpuk lebih dari ini
const NAMA = { TUGAS_PAGI: 'Daftar tugas pagi', TUGAS_SORE: 'Rekap sore' };

const kunci = (r) => `${r.pesan}:${r.tim}`;
const kode = (r) => `${kunci(r)} ${r.tanggal}`;
const dariUtc = (s) => new Date(`${s.replace(' ', 'T')}Z`);
const nama = (r) => `${NAMA[r.pesan]} ${T.tampilWaktu(r.tanggal)} di grup ${TIM[r.tim].nama}`;

/**
 * Kapan rekap ini terakhir jalan sebelum `tanggal`. Dibaca dari catatannya, bukan dihitung dari jam: jamnya bisa berubah
 * dan bisa ada libur. Belum pernah jalan: hari kerja sebelumnya di jam yang sama.
 */
function sejakTerakhir(db, k, tanggal, refDate) {
  const r = db.prepare("SELECT waktu FROM pengingat_log WHERE jenis = ? AND nomor = 'jadwal' AND periode < ? ORDER BY periode DESC LIMIT 1").get(k, tanggal);
  if (r) return new Date(Math.max(dariUtc(r.waktu), refDate - REKAP_MAKS_HARI * 86400000));
  let sebelum = geserHari(tanggal, -1);
  while (!A.hariKerja(sebelum)) sebelum = geserHari(sebelum, -1);
  return new Date(`${sebelum}T${A.jamPada(db, k, tanggal) || A.PESAN[k.split(':')[0]].bawaan}:00+07:00`);
}

function susun(db, r, { anggota, ulang = false } = {}) {
  if (r.pesan === 'TUGAS_PAGI') return susunPagi(db, r.tim, anggota, r.refDate);
  return susunSore(db, r.tim, sejakTerakhir(db, kunci(r), r.tanggal, r.refDate), anggota, r.refDate, ulang ? r.refDate : undefined);
}

/** Mengembalikan isi yang dikirim, atau null kalau tidak ada yang perlu dikirim. Melempar error kalau WhatsApp bermasalah. */
async function kirimRekap(db, wa, r, opsi) {
  const grup = grupUntuk(r.tim);
  const isi = susun(db, r, { ...opsi, anggota: await wa.anggotaGrup(grup) });
  if (!isi) return null;
  await wa.kirimDaftarTugas(grup, isi, kode(r));
  console.log(`🗓️ ${nama(r)} terkirim (${isi.ids.length} tugas).`);
  return isi;
}

/** Rekap tim ini yang sudah jalan dan pesannya masih bisa dihapus, terbaru dulu. refDate = waktu kirim aslinya. */
function rekapTerkirim(db, tim, pesan = Object.keys(NAMA)) {
  const sejak = new Date(Date.now() - PG.HAPUS_MAKS_JAM * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  return db
    .prepare(`SELECT jenis, periode, waktu FROM pengingat_log WHERE nomor = 'jadwal' AND jenis IN (${pesan.map(() => '?').join(',')}) AND waktu >= ? ORDER BY waktu DESC, jenis DESC`)
    .all(...pesan.map((p) => `${p}:${tim}`), sejak)
    .map((x) => ({ tim, pesan: x.jenis.split(':')[0], tanggal: x.periode, refDate: dariUtc(x.waktu) }));
}

/**
 * Kirim ulang dengan isi terbaru. Yang baru dikirim dulu, jadi kalau gagal grupnya tidak kehilangan rekapnya.
 * r.kosong: waktu itu memang tidak ada yang dikirim ke grupnya. Mengembalikan kabarnya.
 */
async function kirimUlang(db, wa, r) {
  const lama = PG.cariRekap(db, kode(r));
  let isi;
  try {
    isi = await kirimRekap(db, wa, r, { ulang: true });
  } catch (err) {
    console.error(`❌ Kirim ulang ${kode(r)} gagal:`, err.message);
    return `⚠️ ${nama(r)} gagal dikirim ulang. Coba lagi sebentar lagi dengan bilang "kirim ulang rekapnya".`;
  }
  const kabar = isi ? `♻️ ${nama(r)} sudah kukirim ulang` : `${nama(r)} sekarang kosong, jadi tidak kukirim ulang`;
  if (lama ? lama.dihapus_at : r.kosong) return `${kabar}.`;
  if (lama && (await wa.hapusPesan(lama.chat_jid, lama.pesan_id))) return `${kabar}. Yang lama sudah kuhapus.`;
  return `${kabar}. ${lama ? 'Yang lama gagal kuhapus' : 'Kalau yang lama masih ada, aku tidak bisa menghapusnya sendiri karena pesannya tidak tercatat'}: balas (reply) pesannya di grup dengan "hapus".`;
}

/** Rekap terakhir tim ini yang memuat salah satu tugas itu, atau null. */
function rekapMemuat(db, tim, ids) {
  return rekapTerkirim(db, tim).find((r) => {
    const lama = PG.cariRekap(db, kode(r));
    const isi = lama ? T.idDiPesan(db, lama.pesan_id) : susun(db, r)?.ids || [];
    return isi.some((id) => ids.includes(id));
  }) || null;
}

/** Pindahkan tugas ke tim lain, lalu betulkan rekap terakhir yang telanjur memuatnya, di grup lama dan grup barunya. Mengembalikan kabar rekapnya. */
async function pindahTim(db, wa, tugas, tim) {
  const ids = tugas.map((t) => t.id);
  // dicari sebelum pindah: sesudahnya tugas ini tidak ada lagi di rekap tim lamanya
  const salah = [...new Set(tugas.map((t) => t.tim).filter(Boolean))].map((lama) => rekapMemuat(db, lama, ids)).filter(Boolean);
  const diTujuan = salah
    .flatMap(({ pesan, tanggal }) => rekapTerkirim(db, tim, [pesan]).filter((r) => r.tanggal === tanggal))
    .map((r) => ({ ...r, kosong: !susun(db, r) }));
  db.transaction(() => ids.forEach((id) => T.perbarui(db, id, { tim })))();

  // rekap lama yang sudah dihapus orang tidak dimunculkan lagi
  const ulang = [...salah.filter((r) => !PG.cariRekap(db, kode(r))?.dihapus_at), ...diTujuan.filter((r) => susun(db, r)?.ids.some((id) => ids.includes(id)))].filter((r) => grupUntuk(r.tim));
  const kabar = [];
  for (const r of new Map(ulang.map((x) => [kode(x), x])).values()) kabar.push(await kirimUlang(db, wa, r));
  return kabar;
}

module.exports = { sejakTerakhir, kirimRekap, rekapTerkirim, kirimUlang, pindahTim };
