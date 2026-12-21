// Tahap 4: pengingat tagihan rutin (bawaan Senin 08:00 WIB). Tidak ada jatuh tempo; cukup daftar invoice yang
// belum lunas: ke tiap sales untuk tokonya sendiri, ke keuangan untuk semua (plus giro jatuh tempo,
// pembayaran yang menunggu konfirmasi, dan mutasi bank yang belum dicocokkan).
// Atur lewat PENGINGAT_TAGIHAN="senin 08:00" (hari Indonesia + jam WIB) atau "off".

const { daftarTagihan, formatTagihan, daftarPembayaran, barisPembayaran } = require('./pembayaran');
const { daftarPengguna, nomorDenganPeran } = require('./pengguna');
const { hariIniWIB, geserHari } = require('../utils');

const HARI = { minggu: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, sabtu: 6 };
const JENIS = 'TAGIHAN_MINGGUAN';

/** "senin 08:00" -> { hari: 1, jam: 8, menit: 0 }; "off" -> null. */
function bacaJadwal(teks = process.env.PENGINGAT_TAGIHAN) {
  const s = String(teks ?? 'senin 08:00').trim().toLowerCase();
  if (!s || ['off', 'mati', 'false', '0'].includes(s)) return null;
  const m = s.match(/^([a-z']+)\s+(\d{1,2})[:.](\d{2})$/);
  if (!m || !(m[1].replace("'", '') in HARI)) throw new Error(`PENGINGAT_TAGIHAN tidak terbaca: "${teks}" (contoh: "senin 08:00" atau "off")`);
  return { hari: HARI[m[1].replace("'", '')], jam: Number(m[2]), menit: Number(m[3]) };
}

function waktuWib(refDate = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(refDate);
  const ambil = (t) => p.find((x) => x.type === t).value;
  const hari = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(ambil('weekday'));
  return { hari, jam: Number(ambil('hour')), menit: Number(ambil('minute')), tanggal: hariIniWIB(refDate) };
}

/** Periode = tanggal hari pengingat (WIB), jadi satu kali kirim per minggu per orang. */
function periodeDari(refDate = new Date()) {
  return hariIniWIB(refDate);
}

function sudahTerkirim(db, periode, nomor) {
  return !!db.prepare('SELECT 1 FROM pengingat_log WHERE jenis = ? AND periode = ? AND nomor = ?').get(JENIS, periode, nomor);
}

function tandai(db, periode, nomor) {
  db.prepare('INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor) VALUES (?, ?, ?)').run(JENIS, periode, nomor);
}

/** Susun isi pengingat per penerima. Dipisah dari pengiriman supaya mudah diuji dan dipratinjau. */
function susunPengingat(db, refDate = new Date()) {
  const pesan = [];
  for (const s of daftarPengguna(db, { peran: 'SALES' })) {
    const rows = daftarTagihan(db, { sales_nomor: s.nomor }, refDate);
    if (!rows.length) continue;
    pesan.push({
      nomor: s.nomor,
      peran: 'SALES',
      jumlah: rows.length,
      teks: `${formatTagihan(rows, { judul: `⏰ *PENGINGAT TAGIHAN* · toko${s.nama ? ` ${s.nama}` : 'mu'} yang belum lunas` })}\n\nKalau toko sudah bayar atau sudah tukar faktur, kabari ke sini ya (sebut invoice dan nominalnya).`,
    });
  }

  const keuangan = nomorDenganPeran(db, 'KEUANGAN');
  if (keuangan.length) {
    const semua = daftarTagihan(db, {}, refDate);
    const sampai = geserHari(hariIniWIB(refDate), 7);
    const giro = daftarPembayaran(db, { status: 'MENUNGGU_CAIR', jatuh_tempo_sampai: sampai, limit: 50 });
    const menunggu = daftarPembayaran(db, { status: 'MENUNGGU_KONFIRMASI', limit: 50 });
    const mutasi = db.prepare("SELECT COUNT(*) AS c FROM bank_mutasi WHERE status = 'BARU'").get().c;
    const bagian = [formatTagihan(semua, { judul: '⏰ *PENGINGAT TAGIHAN MINGGUAN* · semua toko', tampilSales: true })];
    if (giro.length) bagian.push(`🧾 *Giro jatuh tempo s.d. ${sampai.split('-').reverse().join('/')}:*\n${giro.map((b) => `• ${barisPembayaran(b)}`).join('\n')}`);
    if (menunggu.length) bagian.push(`📨 *Pembayaran menunggu konfirmasi:*\n${menunggu.map((b) => `• ${barisPembayaran(b)}`).join('\n')}`);
    if (mutasi) bagian.push(`🏦 ${mutasi} mutasi bank belum dicocokkan. Tanya "mutasi bank yang belum cocok".`);
    if (semua.length || giro.length || menunggu.length || mutasi) {
      for (const nomor of keuangan) pesan.push({ nomor, peran: 'KEUANGAN', jumlah: semua.length, teks: bagian.join('\n\n') });
    }
  }
  // satu orang dengan dua peran (sales + keuangan) cukup dapat versi keuangan
  const adaKeuangan = new Set(pesan.filter((p) => p.peran === 'KEUANGAN').map((p) => p.nomor));
  return pesan.filter((p) => p.peran === 'KEUANGAN' || !adaKeuangan.has(p.nomor));
}

/**
 * Kirim pengingat sekarang. Tanpa `paksa`, orang yang sudah dapat pengingat di periode ini dilewati.
 */
async function kirimPengingatTagihan(db, { refDate = new Date(), paksa = false, notif = require('./notif') } = {}) {
  const periode = periodeDari(refDate);
  const terkirim = [];
  const dilewati = [];
  for (const p of susunPengingat(db, refDate)) {
    if (!paksa && sudahTerkirim(db, periode, p.nomor)) {
      dilewati.push(p.nomor);
      continue;
    }
    const r = await notif.kirimKeNomor(p.nomor, p.teks);
    if (r) {
      tandai(db, periode, p.nomor);
      terkirim.push({ nomor: p.nomor, peran: p.peran, jumlah: p.jumlah });
    }
  }
  return { ok: true, periode, terkirim, dilewati };
}

let timer = null;

/** Cek tiap menit; begitu lewat jadwal di hari yang ditentukan, kirim (sekali per orang per minggu). */
function jadwalkanPengingat(db, opts = {}) {
  hentikanPengingat();
  let jadwal;
  try {
    jadwal = bacaJadwal(opts.jadwal);
  } catch (err) {
    console.error('❌', err.message);
    return null;
  }
  if (!jadwal) return null;
  let periodeSelesai = null;
  const cek = async () => {
    const w = waktuWib(new Date());
    if (w.hari !== jadwal.hari || w.jam * 60 + w.menit < jadwal.jam * 60 + jadwal.menit || periodeSelesai === w.tanggal) return;
    periodeSelesai = w.tanggal;
    try {
      const r = await kirimPengingatTagihan(db, opts);
      if (r.terkirim.length) console.log(`⏰ Pengingat tagihan terkirim ke ${r.terkirim.length} orang.`);
    } catch (err) {
      periodeSelesai = null;
      console.error('❌ Pengingat tagihan gagal:', err.message);
    }
  };
  timer = setInterval(cek, 60 * 1000);
  if (timer.unref) timer.unref();
  cek();
  return jadwal;
}

function hentikanPengingat() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { bacaJadwal, waktuWib, susunPengingat, kirimPengingatTagihan, jadwalkanPengingat, hentikanPengingat };
