// Semua yang berjalan berdasarkan jam di mode komunikasi, dicek tiap menit:
// pengingat tugas (kapan saja), daftar tugas pagi (grup dan chat pribadi), rekap sore, dan ringkasan operator (Senin sampai Jumat).

const T = require('./tugas');
const { susunPagi, susunSore, susunPagiPribadi } = require('./rekap-tugas');
const { kirimRingkasan } = require('./ringkasan');
const { TIM, grupUntuk } = require('./konfig');
const { waktuWib } = require('../erp/pengingat');

const MAKS_GAGAL = 5;
const PAGI_SAMPAI_JAM = 12; // bot baru nyala siang: daftar pagi sudah tidak berguna

/** "08:00" -> { jam, menit }; "off" -> null. */
function bacaJam(env, bawaan) {
  const s = String(process.env[env] || bawaan).trim().toLowerCase();
  if (['off', 'mati', 'false', '0'].includes(s)) return null;
  const m = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (m && Number(m[1]) <= 23 && Number(m[2]) <= 59) return { jam: Number(m[1]), menit: Number(m[2]) };
  console.error(`❌ ${env} tidak terbaca: "${process.env[env]}" (contoh: "${bawaan}" atau "off"). Dipakai ${bawaan}.`);
  return { jam: Number(bawaan.slice(0, 2)), menit: Number(bawaan.slice(3)) };
}

const teksJam = (j) => (j ? `${String(j.jam).padStart(2, '0')}:${String(j.menit).padStart(2, '0')} WIB` : 'mati');

function buatJadwal({ db, wa }) {
  const atur = { pagi: bacaJam('JAM_TUGAS_PAGI', '08:00'), sore: bacaJam('JAM_TUGAS_SORE', '17:00'), ringkasan: bacaJam('RINGKASAN_OPERATOR', '17:00') };
  let timer = null;
  let sibuk = false;

  async function kirimPengingat(refDate) {
    const kini = T.sekarang(refDate);
    const rows = db.prepare(`SELECT * FROM tugas WHERE status IN ('BELUM', 'KENDALA') AND ingatkan_at <= ? AND diingatkan_at IS NULL AND gagal_ingat < ? ORDER BY ingatkan_at, id`).all(kini, MAKS_GAGAL);
    for (const t of rows) {
      if (await wa.kirimTugas(t.untuk_nomor, T.kartuTugas(db, t, '⏰ *Pengingat*'), [t.id], { tanya: t.persetujuan === T.SEPAKAT.MENUNGGU ? [t.id] : [], files: T.fileTugas(db, t.id) })) {
        T.perbarui(db, t.id, { diingatkan_at: kini });
        continue;
      }
      T.perbarui(db, t.id, { gagal_ingat: t.gagal_ingat + 1 });
      if (t.gagal_ingat + 1 === MAKS_GAGAL && t.dari_nomor !== t.untuk_nomor) {
        await wa.kirimTugas(t.dari_nomor, `⚠️ Aku gagal mengingatkan ${T.namaDari(db, t.untuk_nomor, t.untuk_nama)} soal ${T.formatId(t.id)}: ${t.isi}. Tolong hubungi langsung ya.`, [t.id]);
      }
    }
    return rows.length;
  }

  /**
   * Tugas yang sudah tertulis di pesan pagi tidak diingatkan lagi pada jam yang sama. Yang gagal terkirim, dan yang punya
   * file (pesan pagi cuma teks), tetap ditangani kirimPengingat.
   */
  async function kirimPagiPribadi(refDate) {
    const kini = T.sekarang(refDate);
    for (const p of susunPagiPribadi(db, refDate)) {
      if (!(await wa.kirimTugas(p.nomor, p.teks, p.ids, { tanya: p.tanya }))) continue;
      for (const id of p.ids) db.prepare('UPDATE tugas SET diingatkan_at = ? WHERE id = ? AND untuk_nomor = ? AND ingatkan_at <= ? AND diingatkan_at IS NULL AND NOT EXISTS (SELECT 1 FROM tugas_file WHERE tugas_id = tugas.id)').run(kini, id, p.nomor, kini);
    }
  }

  /** Jalankan sekali per hari. Kalau gagal, dicoba lagi menit berikutnya. */
  async function sekaliSehari(kunci, tanggal, fn) {
    if (db.prepare("SELECT 1 FROM pengingat_log WHERE jenis = ? AND periode = ? AND nomor = 'jadwal'").get(kunci, tanggal)) return;
    try {
      await fn();
      db.prepare("INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor) VALUES (?, ?, 'jadwal')").run(kunci, tanggal);
    } catch (err) {
      console.error(`❌ Jadwal ${kunci} gagal, dicoba lagi:`, err.message);
    }
  }

  async function cek(refDate = new Date()) {
    if (sibuk) return;
    sibuk = true;
    try {
      const w = waktuWib(refDate);
      const hariKerja = w.hari >= 1 && w.hari <= 5;
      const lewat = (j) => j && w.jam * 60 + w.menit >= j.jam * 60 + j.menit;
      const waktuPagi = lewat(atur.pagi) && (w.jam < PAGI_SAMPAI_JAM || atur.pagi.jam >= PAGI_SAMPAI_JAM);
      if (hariKerja && waktuPagi) await sekaliSehari('TUGAS_PRIBADI', w.tanggal, () => kirimPagiPribadi(refDate));
      await kirimPengingat(refDate);
      if (!hariKerja) return;
      for (const tim of Object.keys(TIM)) {
        const grup = grupUntuk(tim);
        if (!grup) continue;
        const kirim = async (susun) => {
          const isi = susun(await wa.anggotaGrup(grup));
          if (isi) await wa.kirimDaftarTugas(grup, isi);
          if (isi) console.log(`🗓️ Daftar tugas ${TIM[tim].nama} terkirim ke grup (${isi.ids.length} tugas).`);
        };
        if (waktuPagi) await sekaliSehari(`TUGAS_PAGI:${tim}`, w.tanggal, () => kirim((a) => susunPagi(db, tim, a, refDate)));
        if (lewat(atur.sore)) await sekaliSehari(`TUGAS_SORE:${tim}`, w.tanggal, () => kirim((a) => susunSore(db, tim, atur.sore, a, refDate)));
      }
      if (lewat(atur.ringkasan)) await sekaliSehari('RINGKASAN', w.tanggal, () => kirimRingkasan(db, wa, atur.ringkasan, refDate));
    } catch (err) {
      console.error('❌ Jadwal gagal:', err.message);
    } finally {
      sibuk = false;
    }
  }

  return {
    cek,
    /** Aman dipanggil ulang saat bot tersambung lagi. */
    mulai() {
      clearInterval(timer);
      timer = setInterval(cek, 60 * 1000);
      timer.unref?.();
      cek();
      return `Senin-Jumat: tugas pagi ${teksJam(atur.pagi)}, rekap sore ${teksJam(atur.sore)}, ringkasan operator ${teksJam(atur.ringkasan)}`;
    },
  };
}

module.exports = { buatJadwal, bacaJam };
