// Ringkasan laporan harian ke chat pribadi operator, Senin sampai Jumat. Jamnya diatur di jadwal.js.

const lapLib = require('./laporan');
const { JENIS } = require('./konfig');
const { nomorDenganPeran } = require('../erp/pengguna');
const { waktuWib } = require('../erp/pengingat');
const { geserHari } = require('../utils');

const JENIS_LOG = 'RINGKASAN_OPERATOR';
const PERLU_DIJAWAB = ['STOK', 'KENDALA'];
const MAKS_BARIS = 15; // per jenis, supaya pesannya tidak kepanjangan

/** Tanggal hari kerja sebelum hari ini. w dari waktuWib(). */
const hariKerjaSebelum = (w) => geserHari(w.tanggal, -(w.hari === 1 ? 3 : w.hari === 0 ? 2 : 1));

/** Laporan sejak ringkasan hari kerja sebelumnya, jadi laporan malam dan akhir pekan tidak terlewat. */
function susunRingkasan(db, jadwal, refDate = new Date()) {
  const w = waktuWib(refDate);
  const jamTeks = `${String(jadwal.jam).padStart(2, '0')}:${String(jadwal.menit).padStart(2, '0')}`;
  const sejak = new Date(`${hariKerjaSebelum(w)}T${jamTeks}:00+07:00`);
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

module.exports = { hariKerjaSebelum, susunRingkasan, kirimRingkasan };
