// Ringkasan laporan harian ke chat pribadi operator, Senin sampai Jumat (bawaan 17:00 WIB).
// Atur lewat RINGKASAN_OPERATOR="17:00" atau "off".

const lapLib = require('./laporan');
const { JENIS } = require('./konfig');
const { nomorDenganPeran } = require('../erp/pengguna');
const { waktuWib } = require('../erp/pengingat');
const { geserHari } = require('../utils');

const JENIS_LOG = 'RINGKASAN_OPERATOR';
const PERLU_DIJAWAB = ['STOK', 'KENDALA'];
const MAKS_BARIS = 15; // per jenis, supaya pesannya tidak kepanjangan

function bacaJam(teks = process.env.RINGKASAN_OPERATOR) {
  const s = String(teks || '17:00').trim().toLowerCase();
  if (['off', 'mati', 'false', '0'].includes(s)) return null;
  const m = s.match(/^(\d{1,2})[:.](\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`RINGKASAN_OPERATOR tidak terbaca: "${teks}" (contoh: "17:00" atau "off")`);
  return { jam: Number(m[1]), menit: Number(m[2]) };
}

const hariKerja = (hari) => hari >= 1 && hari <= 5;

/** Laporan sejak ringkasan hari kerja sebelumnya, jadi laporan malam dan akhir pekan tidak terlewat. */
function susunRingkasan(db, jadwal, refDate = new Date()) {
  const w = waktuWib(refDate);
  const mundur = w.hari === 1 ? 3 : w.hari === 0 ? 2 : 1;
  const jamTeks = `${String(jadwal.jam).padStart(2, '0')}:${String(jadwal.menit).padStart(2, '0')}`;
  const sejak = new Date(`${geserHari(w.tanggal, -mundur)}T${jamTeks}:00+07:00`);
  const rows = lapLib.daftarLaporan(db, { jenis: Object.keys(JENIS), sejakUtc: sejak.toISOString().slice(0, 19).replace('T', ' '), limit: 100 }).reverse();
  if (!rows.length) return null;

  const baris = (l) => `• ${lapLib.formatId(l.id)} ${l.judul} (${lapLib.namaPengirim(db, l)})`;
  const tanggal = refDate.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
  const bagian = [`📋 *Ringkasan laporan* · ${tanggal}\n${rows.length} laporan masuk`];
  for (const [kode, j] of Object.entries(JENIS)) {
    const milik = rows.filter((l) => l.jenis === kode);
    if (!milik.length) continue;
    const lebih = milik.length > MAKS_BARIS ? [`… dan ${milik.length - MAKS_BARIS} lagi`] : [];
    bagian.push([`${j.emoji} *${j.label}: ${milik.length}*`, ...milik.slice(-MAKS_BARIS).map(baris), ...lebih].join('\n'));
  }
  const menunggu = rows.filter((l) => PERLU_DIJAWAB.includes(l.jenis) && !l.dibalas_at);
  if (menunggu.length) bagian.push(`⏳ *Belum dibalas:*\n${menunggu.map(baris).join('\n')}`);
  bagian.push('_Mau lihat isinya? Sebut saja nomornya, misalnya "detail LAP-0012"._');
  return bagian.join('\n\n');
}

async function kirimRingkasan(db, wa, jadwal, refDate = new Date()) {
  const { tanggal } = waktuWib(refDate);
  const teks = susunRingkasan(db, jadwal, refDate);
  if (!teks) return 0;
  let n = 0;
  for (const nomor of nomorDenganPeran(db, 'OPERATOR')) {
    if (db.prepare('SELECT 1 FROM pengingat_log WHERE jenis = ? AND periode = ? AND nomor = ?').get(JENIS_LOG, tanggal, nomor)) continue;
    try {
      await wa.kirimPribadi(nomor, teks);
      db.prepare('INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor) VALUES (?, ?, ?)').run(JENIS_LOG, tanggal, nomor);
      n++;
    } catch (err) {
      console.error(`❌ Ringkasan ke ${nomor} gagal:`, err.message);
    }
  }
  return n;
}

let timer = null;

/** Cek tiap menit. Aman dipanggil ulang saat bot tersambung lagi. */
function jadwalkan(db, wa) {
  if (timer) clearInterval(timer);
  timer = null;
  let jadwal;
  try {
    jadwal = bacaJam();
  } catch (err) {
    console.error('❌', err.message);
    return null;
  }
  if (!jadwal) return null;
  let sibuk = false;
  const cek = async () => {
    const w = waktuWib(new Date());
    if (sibuk || !hariKerja(w.hari) || w.jam * 60 + w.menit < jadwal.jam * 60 + jadwal.menit) return;
    sibuk = true;
    try {
      const n = await kirimRingkasan(db, wa, jadwal);
      if (n) console.log(`📋 Ringkasan laporan terkirim ke ${n} operator.`);
    } catch (err) {
      console.error('❌ Ringkasan laporan gagal:', err.message);
    } finally {
      sibuk = false;
    }
  };
  timer = setInterval(cek, 60 * 1000);
  timer.unref?.();
  cek();
  return jadwal;
}

module.exports = { bacaJam, susunRingkasan, kirimRingkasan, jadwalkan };
