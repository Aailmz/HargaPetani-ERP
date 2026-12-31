// Semua yang berjalan berdasarkan jam di mode komunikasi, dicek tiap menit: pengingat tugas (kapan saja), daftar tugas pagi
// (grup dan chat pribadi), rekap sore, ringkasan operator, pengingat expired, dan jadwal canvassing (rutin.js).
// Jam dan liburnya di atur-jadwal.js.

const T = require('./tugas');
const A = require('./atur-jadwal');
const rutin = require('./rutin');
const { susunPagiPribadi } = require('./rekap-tugas');
const { kirimRekap, sejakTerakhir } = require('./kirim-rekap');
const { kirimRingkasan } = require('./ringkasan');
const { kirimExpired } = require('./batch');
const { TIM, grupUntuk, dokumenAktif } = require('./konfig');
const { waktuWib } = require('../erp/pengingat');

const MAKS_GAGAL = 5;
const SIANG = '12:00'; // bot baru nyala siang: daftar pagi sudah tidak berguna

const keUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

function buatJadwal({ db, wa }) {
  let timer = null;
  let sibuk = false;

  /** Pengingat 08:00 untuk tenggat tanpa jam cukup lewat daftar pagi, juga kalau daftar paginya digeser sedikit lebih siang. */
  function ikutDaftarPagi(t, refDate) {
    const [tanggal, kini] = T.sekarang(refDate).split(' ');
    const pagi = A.jamPada(db, 'TUGAS_PRIBADI', tanggal);
    return pagi && kini < pagi && pagi < SIANG && t.tenggat === tanggal && t.ingatkan_at === `${tanggal} ${T.JAM_INGAT}` && !T.fileTugas(db, t.id).length;
  }

  async function kirimPengingat(refDate) {
    const kini = T.sekarang(refDate);
    const rows = db
      .prepare(`SELECT * FROM tugas WHERE status IN ('BELUM', 'KENDALA') AND ingatkan_at <= ? AND diingatkan_at IS NULL AND gagal_ingat < ? ORDER BY ingatkan_at, id`)
      .all(kini, MAKS_GAGAL)
      .filter((t) => !ikutDaftarPagi(t, refDate));
    for (const t of rows) {
      if (await wa.kirimTugas(t.untuk_nomor, T.kartuTugas(db, t, '⏰ *Pengingat*'), [t.id], { tanya: t.persetujuan === T.SEPAKAT.MENUNGGU ? [t.id] : [], files: T.fileTugas(db, t.id) })) {
        T.perbarui(db, t.id, { diingatkan_at: kini });
        continue;
      }
      T.perbarui(db, t.id, { gagal_ingat: t.gagal_ingat + 1 });
      if (t.gagal_ingat + 1 === MAKS_GAGAL && t.dari_nomor !== t.untuk_nomor) {
        await wa.kirimTugas(t.dari_nomor, `⚠️ Aku gagal mengingatkan ${T.namaDari(db, t.untuk_nomor, t.untuk_nama)} soal ${T.formatId(t)}: ${t.isi}. Tolong hubungi langsung ya.`, [t.id]);
      }
    }
    return rows.length;
  }

  /**
   * Tugas yang sudah tertulis di pesan pagi tidak diingatkan lagi pada jam yang sama (tenggat tanpa jam: juga kalau pesan
   * paginya lebih awal). Yang gagal terkirim, dan yang punya file (pesan pagi cuma teks), tetap ditangani kirimPengingat.
   */
  async function kirimPagiPribadi(refDate) {
    const kini = T.sekarang(refDate);
    const tanggal = kini.slice(0, 10);
    const tandai = db.prepare('UPDATE tugas SET diingatkan_at = ? WHERE id = ? AND untuk_nomor = ? AND (ingatkan_at <= ? OR (tenggat = ? AND ingatkan_at = ?)) AND diingatkan_at IS NULL AND NOT EXISTS (SELECT 1 FROM tugas_file WHERE tugas_id = tugas.id)');
    for (const p of susunPagiPribadi(db, refDate)) {
      if (!(await wa.kirimTugas(p.nomor, p.teks, p.ids, { tanya: p.tanya }))) continue;
      for (const id of p.ids) tandai.run(kini, id, p.nomor, kini, tanggal, `${tanggal} ${T.JAM_INGAT}`);
    }
  }

  async function cek(refDate = new Date()) {
    if (sibuk) return;
    sibuk = true;
    try {
      const { tanggal } = waktuWib(refDate);
      const kini = T.sekarang(refDate).slice(11);
      /** Jalankan sekali di hari itu. Kalau gagal, dicoba lagi menit berikutnya. */
      const sekali = async (kunci, fn) => {
        if (A.sudahJalan(db, kunci, tanggal)) return;
        try {
          await fn();
          db.prepare("INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor, waktu) VALUES (?, ?, 'jadwal', ?)").run(kunci, tanggal, keUtc(refDate));
        } catch (err) {
          console.error(`❌ Jadwal ${kunci} gagal, dicoba lagi:`, err.message);
        }
      };
      const kalauWaktunya = async (kunci, fn) => {
        const jam = A.jamPada(db, kunci, tanggal);
        if (!jam || kini < jam) return;
        if (/^TUGAS_(PAGI|PRIBADI)/.test(kunci) && jam < SIANG && kini >= SIANG) return;
        await sekali(kunci, fn);
      };

      await kalauWaktunya('TUGAS_PRIBADI', () => kirimPagiPribadi(refDate));
      await kirimPengingat(refDate);
      for (const tim of Object.keys(TIM)) {
        if (!grupUntuk(tim)) continue;
        for (const pesan of ['TUGAS_PAGI', 'TUGAS_SORE']) await kalauWaktunya(`${pesan}:${tim}`, () => kirimRekap(db, wa, { tim, pesan, tanggal, refDate }));
      }
      for (const r of rutin.jatuhTempo(db, tanggal, kini)) await sekali(`RUTIN:${r.id}`, () => rutin.kirim(db, wa, r, tanggal));
      if (dokumenAktif()) await kalauWaktunya('EXPIRED', () => kirimExpired(db, wa, tanggal, A.hariKerjaBerikut(tanggal)));
      await kalauWaktunya('RINGKASAN', () => kirimRingkasan(db, wa, sejakTerakhir(db, 'RINGKASAN', tanggal, refDate), refDate));
    } catch (err) {
      console.error('❌ Jadwal gagal:', err.message);
    } finally {
      sibuk = false;
    }
  }

  return {
    cek,
    /** Aman dipanggil ulang saat bot tersambung lagi. Mengembalikan jadwal yang berlaku, untuk log. */
    mulai() {
      clearInterval(timer);
      timer = setInterval(cek, 60 * 1000);
      timer.unref?.();
      cek();
      return A.kartuJadwal(db);
    },
  };
}

module.exports = { buatJadwal };
