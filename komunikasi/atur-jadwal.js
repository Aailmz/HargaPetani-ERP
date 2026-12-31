// Pengaturan pesan otomatis: jam tiap pesan dan kapan berhenti. Bawaannya dari .env, owner mengubahnya lewat chat.
// Yang berlaku di satu tanggal: jadwal_khusus (tanggal itu saja), lalu jadwal_tetap (mulai tanggal tertentu), lalu .env.
// Jam ditulis "HH:MM" WIB, null = tidak dikirim. Sabtu dan Minggu tidak pernah ada pesan otomatis, kecuali jadwal canvassing
// (rutin.js) yang memang diminta di hari itu. Jamnya sendiri-sendiri, jadi di sini cuma jalan atau berhenti.

const T = require('./tugas');
const { TIM } = require('./konfig');
const { geserHari } = require('../utils');

// Kodenya juga dipakai di pengingat_log
const PESAN = {
  TUGAS_PAGI: { nama: 'daftar tugas pagi di grup', env: 'JAM_TUGAS_PAGI', bawaan: '08:00', perTim: true },
  TUGAS_PRIBADI: { nama: 'daftar tugas pagi ke chat pribadi', env: 'JAM_TUGAS_PAGI', bawaan: '08:00' },
  TUGAS_SORE: { nama: 'rekap sore di grup', env: 'JAM_TUGAS_SORE', bawaan: '17:00', perTim: true },
  RINGKASAN: { nama: 'ringkasan laporan ke operator', env: 'RINGKASAN_OPERATOR', bawaan: '17:00' },
  EXPIRED: { nama: 'pengingat expired ke produksi dan operator', env: 'JAM_EXPIRED', bawaan: '08:00' },
  RUTIN: { nama: 'jadwal canvassing di grup', tanpaJam: true, tim: 'CANVASSING' },
};
const JALAN = '24:00'; // pengganti jam untuk yang tanpaJam
// Grup tiap tim diatur sendiri-sendiri: "TUGAS_PAGI:GROWTH"
const DAFTAR = Object.entries(PESAN).flatMap(([pesan, p]) => (p.perTim ? Object.keys(TIM).map((tim) => ({ kunci: `${pesan}:${tim}`, pesan, tim })) : [{ kunci: pesan, pesan, tim: p.tim || null }]));
const SEMUA = DAFTAR.map((x) => x.kunci);
const MAKS_HARI = 100;

/** "8.00" -> "08:00"; tidak terbaca -> null. */
function bacaJam(teks) {
  const m = String(teks ?? '').trim().match(/^(\d{1,2})[:.](\d{2})$/);
  return m && Number(m[1]) <= 23 && Number(m[2]) <= 59 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

const dariEnv = new Map();
function jamEnv(pesan) {
  if (PESAN[pesan].tanpaJam) return JALAN;
  if (!dariEnv.has(pesan)) {
    const { env, bawaan } = PESAN[pesan];
    const s = String(process.env[env] || bawaan).trim().toLowerCase();
    const jam = ['off', 'mati', 'false', '0'].includes(s) ? null : bacaJam(s) || bawaan;
    if (jam && !bacaJam(s)) console.error(`❌ ${env} tidak terbaca: "${process.env[env]}" (contoh: "${bawaan}" atau "off"). Dipakai ${bawaan}.`);
    dariEnv.set(pesan, jam);
  }
  return dariEnv.get(pesan);
}

const nomorHari = (tanggal) => new Date(`${tanggal}T00:00:00Z`).getUTCDay();
const hariKerja = (tanggal) => nomorHari(tanggal) >= 1 && nomorHari(tanggal) <= 5;
function hariKerjaBerikut(tanggal) {
  let t = geserHari(tanggal, 1);
  while (!hariKerja(t)) t = geserHari(t, 1);
  return t;
}
function tanggalKerja(dari, sampai) {
  const hasil = [];
  for (let t = dari; t <= sampai; t = geserHari(t, 1)) if (hariKerja(t)) hasil.push(t);
  return hasil;
}

// ========== JADWAL YANG BERLAKU ==========

const khusus = (db, kunci, tanggal) => db.prepare('SELECT jam FROM jadwal_khusus WHERE tanggal = ? AND kunci = ?').get(tanggal, kunci);

function jamTetap(db, kunci, tanggal) {
  const r = db.prepare('SELECT jam, aktif FROM jadwal_tetap WHERE kunci = ? AND mulai <= ? ORDER BY mulai DESC LIMIT 1').get(kunci, tanggal);
  return r ? (r.aktif ? r.jam : null) : jamEnv(kunci.split(':')[0]);
}

/** Jam pesan ini di tanggal itu, atau null kalau tidak dikirim. */
function jamPada(db, kunci, tanggal) {
  if (!hariKerja(tanggal)) return null;
  const k = khusus(db, kunci, tanggal);
  return k ? k.jam : jamTetap(db, kunci, tanggal);
}

/** Jadwal canvassing jalan di tanggal itu? Sabtu dan Minggu ikut libur kalau hari kerja sebelum dan sesudahnya libur. */
function rutinJalan(db, tanggal) {
  if (hariKerja(tanggal)) return !!jamPada(db, 'RUTIN', tanggal);
  let sebelum = geserHari(tanggal, -1);
  while (!hariKerja(sebelum)) sebelum = geserHari(sebelum, -1);
  return !!jamTetap(db, 'RUTIN', tanggal) && [sebelum, hariKerjaBerikut(tanggal)].some((t) => jamPada(db, 'RUTIN', t));
}

/** Jam terakhir yang pernah diatur, untuk menyalakan lagi yang sedang mati. */
function jamTerakhir(db, kunci) {
  const pesan = kunci.split(':')[0];
  return db.prepare('SELECT jam FROM jadwal_tetap WHERE kunci = ? ORDER BY mulai DESC LIMIT 1').get(kunci)?.jam || jamEnv(pesan) || PESAN[pesan].bawaan;
}

const sudahJalan = (db, kunci, tanggal) => !!db.prepare("SELECT 1 FROM pengingat_log WHERE jenis = ? AND periode = ? AND nomor = 'jadwal'").get(kunci, tanggal);

// ========== MENGUBAH ==========
// Jam yang sudah lewat tidak berlaku surut: tanpa ini, mengubah jadwal malam hari langsung memicu kiriman ke grup.
// Semua mengembalikan { berubah, sudah, lewat }: kunci yang berubah, yang hari ini telanjur terkirim, dan yang jamnya hari ini sudah lewat.

function simpanTetap(db, kunci, mulai, jam, aktif) {
  db.prepare('DELETE FROM jadwal_tetap WHERE kunci = ? AND mulai >= ?').run(kunci, mulai);
  db.prepare('INSERT INTO jadwal_tetap (kunci, mulai, jam, aktif) VALUES (?, ?, ?, ?)').run(kunci, mulai, jam, aktif ? 1 : 0);
}
const simpanKhusus = (db, kunci, tanggal, jam) => db.prepare('INSERT INTO jadwal_khusus (tanggal, kunci, jam) VALUES (?, ?, ?) ON CONFLICT (tanggal, kunci) DO UPDATE SET jam = excluded.jam').run(tanggal, kunci, jam);

/** sampai null = seterusnya. */
function stop(db, { kunci, dari, sampai }, refDate) {
  const hariIni = T.sekarang(refDate).slice(0, 10);
  db.transaction(() => {
    for (const k of kunci) {
      if (!sampai) simpanTetap(db, k, dari, jamTerakhir(db, k), false);
      // berhenti seterusnya juga membatalkan jam khusus yang sudah dijadwalkan sesudahnya
      if (!sampai) db.prepare('DELETE FROM jadwal_khusus WHERE kunci = ? AND tanggal >= ? AND jam IS NOT NULL').run(k, dari);
      else for (const t of tanggalKerja(dari, sampai)) simpanKhusus(db, k, t, null);
    }
  })();
  return { berubah: kunci, lewat: [], sudah: dari === hariIni ? kunci.filter((k) => sudahJalan(db, k, hariIni)) : [] };
}

/** sampai null = seterusnya. `mulai`: tanggal mulai berlakunya. `tetapStop`: tanggal libur di dalam rentang, tidak ikut dinyalakan. */
function ubahJam(db, { kunci, jam, dari, sampai }, refDate) {
  const [hariIni, kini] = T.sekarang(refDate).split(' ');
  const lewat = dari === hariIni && hariKerja(hariIni) && jam <= kini;
  const mulai = lewat ? hariKerjaBerikut(hariIni) : dari;
  const hasil = { berubah: [], mulai, lewat: lewat ? kunci : [], sudah: [], tetapStop: [] };
  const tanggal = sampai ? tanggalKerja(mulai, sampai) : [];
  if (sampai && !tanggal.length) return hasil;
  const libur = new Set();
  const berubah = new Set(sampai ? [] : kunci);
  db.transaction(() => {
    for (const k of kunci) {
      if (!sampai) simpanTetap(db, k, mulai, jam, true);
      for (const t of tanggal) {
        const ada = khusus(db, k, t);
        if (tanggal.length > 1 && ada && !ada.jam) libur.add(t);
        else {
          simpanKhusus(db, k, t, jam);
          berubah.add(k);
        }
      }
    }
  })();
  hasil.berubah = [...berubah];
  hasil.tetapStop = [...libur].sort();
  if (dari === hariIni) hasil.sudah = kunci.filter((k) => sudahJalan(db, k, hariIni));
  return hasil;
}

/** Tanpa tanggal: akhiri stop yang sedang berjalan mulai sekarang; libur lain yang belum mulai dibiarkan. */
function nyalakan(db, { kunci, dari, sampai }, refDate) {
  const [hariIni, kini] = T.sekarang(refDate).split(' ');
  const hasil = { berubah: [], lewat: [], sudah: [] };
  const terlambat = (k, t, jam) => t === hariIni && jam <= kini && !sudahJalan(db, k, t);
  db.transaction(() => {
    for (const k of kunci) {
      const terakhir = jamTerakhir(db, k);
      let berubah = false;
      let lewat = false;
      const buka = (t) => {
        const tetap = jamTetap(db, k, t);
        if (terlambat(k, t, tetap || terakhir)) return (lewat = true);
        if (tetap) db.prepare('DELETE FROM jadwal_khusus WHERE kunci = ? AND tanggal = ?').run(k, t);
        else simpanKhusus(db, k, t, terakhir);
        return (berubah = true);
      };
      if (dari) {
        for (const t of tanggalKerja(dari, sampai)) if (!jamPada(db, k, t)) buka(t);
      } else {
        berubah = db.prepare('DELETE FROM jadwal_tetap WHERE kunci = ? AND mulai > ? AND aktif = 0').run(k, hariIni).changes > 0;
        if (!jamTetap(db, k, hariIni)) {
          lewat = hariKerja(hariIni) && terlambat(k, hariIni, terakhir);
          simpanTetap(db, k, lewat ? hariKerjaBerikut(hariIni) : hariIni, terakhir, true);
          berubah = true;
        }
        for (let t = hariKerja(hariIni) ? hariIni : hariKerjaBerikut(hariIni); khusus(db, k, t)?.jam === null; t = hariKerjaBerikut(t)) buka(t);
      }
      if (berubah) hasil.berubah.push(k);
      if (lewat) hasil.lewat.push(k);
    }
  })();
  return hasil;
}

// ========== TAMPILAN ==========

const gabung = (arr, kata = 'dan') => (arr.length > 1 ? `${arr.slice(0, -1).join(', ')} ${kata} ${arr.at(-1)}` : arr[0] || '');

/** "daftar tugas pagi di grup Canvassing dan Growth" */
function namaPesan(kunci) {
  if (SEMUA.every((k) => kunci.includes(k))) return 'semua pesan otomatis';
  const nama = Object.entries(PESAN).map(([pesan, p]) => {
    const milik = DAFTAR.filter((x) => x.pesan === pesan && kunci.includes(x.kunci));
    return milik.length ? `${p.nama}${p.perTim ? ` ${gabung(milik.map((x) => TIM[x.tim].nama))}` : ''}` : null;
  });
  return gabung(nama.filter(Boolean), 'serta');
}

const rentang = (dari, sampai) => (dari === sampai ? T.tampilWaktu(dari) : `${T.tampilWaktu(dari)} sampai ${T.tampilWaktu(sampai)}`);

/** [{ kunci, jam }] -> "rekap sore di grup Growth jam 16:00; ringkasan laporan ke operator stop" */
function uraikan(rows) {
  const perJam = new Map();
  for (const r of rows) perJam.set(r.jam, [...(perJam.get(r.jam) || []), r.kunci]);
  return [...perJam].map(([jam, kunci]) => `${namaPesan(kunci)} ${jam === JALAN ? 'jalan' : jam ? `jam ${jam}` : 'stop'}`).join('; ');
}

/** Jadwal yang berlaku sekarang dan semua perubahan yang akan datang. */
function kartuJadwal(db, refDate) {
  const hariIni = T.sekarang(refDate).slice(0, 10);
  const rutin = db.prepare('SELECT COUNT(*) AS n FROM pesan_rutin WHERE aktif = 1').get().n;
  const baris = Object.keys(PESAN).filter((pesan) => pesan !== 'RUTIN' || rutin).flatMap((pesan) => {
    const perJam = new Map();
    for (const { kunci } of DAFTAR.filter((x) => x.pesan === pesan)) {
      const jam = jamTetap(db, kunci, hariIni);
      perJam.set(jam, [...(perJam.get(jam) || []), kunci]);
    }
    return [...perJam].map(([jam, kunci]) => `• ${namaPesan(kunci).replace(/^./, (c) => c.toUpperCase())}: ${jam === JALAN ? `jalan (${rutin} jadwal)` : jam || 'mati'}`);
  });

  const nanti = new Map();
  for (const r of db.prepare('SELECT kunci, mulai, jam, aktif FROM jadwal_tetap WHERE mulai > ? ORDER BY mulai').all(hariIni)) nanti.set(r.mulai, [...(nanti.get(r.mulai) || []), { kunci: r.kunci, jam: r.aktif ? r.jam : null }]);
  baris.push(...[...nanti].map(([mulai, rows]) => `• Mulai ${T.tampilWaktu(mulai)}: ${uraikan(rows)}`));

  const perTanggal = new Map();
  for (const r of db.prepare('SELECT tanggal, kunci, jam FROM jadwal_khusus WHERE tanggal >= ? ORDER BY tanggal, kunci').all(hariIni)) perTanggal.set(r.tanggal, [...(perTanggal.get(r.tanggal) || []), r]);
  const blok = [];
  for (const [tanggal, rows] of perTanggal) {
    const isi = uraikan(rows);
    const akhir = blok.at(-1);
    if (akhir?.isi === isi && hariKerjaBerikut(akhir.sampai) === tanggal) akhir.sampai = tanggal;
    else blok.push({ dari: tanggal, sampai: tanggal, isi });
  }
  const bagian = [`🗓️ *Pesan otomatis* (Senin sampai Jumat, WIB)\n${baris.join('\n')}`];
  if (blok.length) bagian.push(`*Khusus tanggal tertentu:*\n${blok.map((b) => `• ${rentang(b.dari, b.sampai)}: ${b.isi}`).join('\n')}`);
  return bagian.join('\n\n');
}

module.exports = { PESAN, DAFTAR, MAKS_HARI, bacaJam, hariKerja, hariKerjaBerikut, tanggalKerja, jamPada, rutinJalan, sudahJalan, stop, ubahJam, nyalakan, namaPesan, rentang, kartuJadwal };
