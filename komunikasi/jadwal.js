// Semua yang berjalan berdasarkan jam di mode komunikasi, dicek tiap menit: pengingat tugas (kapan saja), daftar tugas pagi
// (grup dan chat pribadi), rekap sore, dan ringkasan operator. Jam dan liburnya di atur-jadwal.js.

const T = require('./tugas');
const A = require('./atur-jadwal');
const { susunPagi, susunSore, susunPagiPribadi } = require('./rekap-tugas');
const { kirimRingkasan } = require('./ringkasan');
const { TIM, grupUntuk } = require('./konfig');
const { waktuWib } = require('../erp/pengingat');
const { geserHari } = require('../utils');

const MAKS_GAGAL = 5;
const SIANG = '12:00'; // bot baru nyala siang: daftar pagi sudah tidak berguna
const REKAP_MAKS_HARI = 14; // setelah lama berhenti, rekap tidak menumpuk lebih dari ini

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
        await wa.kirimTugas(t.dari_nomor, `⚠️ Aku gagal mengingatkan ${T.namaDari(db, t.untuk_nomor, t.untuk_nama)} soal ${T.formatId(t.id)}: ${t.isi}. Tolong hubungi langsung ya.`, [t.id]);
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

  /**
   * Kapan rekap ini terakhir jalan. Dibaca dari catatannya, bukan dihitung dari jam: jamnya bisa berubah dan bisa ada libur.
   * Belum pernah jalan: hari kerja sebelumnya di jam yang sama.
   */
  function sejakTerakhir(kunci, tanggal, refDate) {
    const r = db.prepare("SELECT waktu FROM pengingat_log WHERE jenis = ? AND nomor = 'jadwal' AND periode < ? ORDER BY periode DESC LIMIT 1").get(kunci, tanggal);
    if (r) return new Date(Math.max(Date.parse(`${r.waktu.replace(' ', 'T')}Z`), refDate - REKAP_MAKS_HARI * 86400000));
    let sebelum = geserHari(tanggal, -1);
    while (!A.hariKerja(sebelum)) sebelum = geserHari(sebelum, -1);
    return new Date(`${sebelum}T${A.jamPada(db, kunci, tanggal)}:00+07:00`);
  }

  async function cek(refDate = new Date()) {
    if (sibuk) return;
    sibuk = true;
    try {
      const { tanggal } = waktuWib(refDate);
      const kini = T.sekarang(refDate).slice(11);
      /** Jalankan sekali di hari itu kalau jamnya sudah tiba. Kalau gagal, dicoba lagi menit berikutnya. */
      const kalauWaktunya = async (kunci, fn) => {
        const jam = A.jamPada(db, kunci, tanggal);
        if (!jam || kini < jam || A.sudahJalan(db, kunci, tanggal)) return;
        if (/^TUGAS_(PAGI|PRIBADI)/.test(kunci) && jam < SIANG && kini >= SIANG) return;
        try {
          await fn();
          db.prepare("INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor, waktu) VALUES (?, ?, 'jadwal', ?)").run(kunci, tanggal, keUtc(refDate));
        } catch (err) {
          console.error(`❌ Jadwal ${kunci} gagal, dicoba lagi:`, err.message);
        }
      };

      await kalauWaktunya('TUGAS_PRIBADI', () => kirimPagiPribadi(refDate));
      await kirimPengingat(refDate);
      for (const tim of Object.keys(TIM)) {
        const grup = grupUntuk(tim);
        if (!grup) continue;
        const kirim = async (susun) => {
          const isi = susun(await wa.anggotaGrup(grup));
          if (isi) await wa.kirimDaftarTugas(grup, isi);
          if (isi) console.log(`🗓️ Daftar tugas ${TIM[tim].nama} terkirim ke grup (${isi.ids.length} tugas).`);
        };
        await kalauWaktunya(`TUGAS_PAGI:${tim}`, () => kirim((a) => susunPagi(db, tim, a, refDate)));
        await kalauWaktunya(`TUGAS_SORE:${tim}`, () => kirim((a) => susunSore(db, tim, sejakTerakhir(`TUGAS_SORE:${tim}`, tanggal, refDate), a, refDate)));
      }
      await kalauWaktunya('RINGKASAN', () => kirimRingkasan(db, wa, sejakTerakhir('RINGKASAN', tanggal, refDate), refDate));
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
