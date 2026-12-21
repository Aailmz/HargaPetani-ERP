// Tahap 4: pengingat tagihan rutin (bawaan Senin 08:00 WIB). Tidak ada jatuh tempo; cukup daftar invoice yang
// belum lunas: ke tiap sales untuk tokonya sendiri, ke keuangan untuk semua (plus giro jatuh tempo,
// pembayaran yang menunggu konfirmasi, dan mutasi bank yang belum dicocokkan).
// Atur lewat PENGINGAT_TAGIHAN="senin 08:00" (hari Indonesia + jam WIB) atau "off".
// Tahap 5: pengingat laporan konsinyasi bulanan (bawaan tanggal 1 jam 09:00 WIB, PENGINGAT_KONSINYASI="1 09:00" atau "off"):
// ke sales untuk toko konsinyasinya yang belum melapor penjualan bulan lalu (plus invoice yang titipannya habis = siap tukar faktur),
// ke operator & keuangan ringkasannya.

const { daftarTagihan, formatTagihan, daftarPembayaran, barisPembayaran } = require('./pembayaran');
const { daftarPengguna, nomorDenganPeran } = require('./pengguna');
const { hariIniWIB, geserHari, rupiah } = require('../utils');

const HARI = { minggu: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4, jumat: 5, sabtu: 6 };
const JENIS = 'TAGIHAN_MINGGUAN';
const JENIS_KONSINYASI = 'KONSINYASI_BULANAN';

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

function sudahTerkirim(db, periode, nomor, jenis = JENIS) {
  return !!db.prepare('SELECT 1 FROM pengingat_log WHERE jenis = ? AND periode = ? AND nomor = ?').get(jenis, periode, nomor);
}

function tandai(db, periode, nomor, jenis = JENIS) {
  db.prepare('INSERT OR IGNORE INTO pengingat_log (jenis, periode, nomor) VALUES (?, ?, ?)').run(jenis, periode, nomor);
}

/** "1 09:00" / "tgl 1 09:00" -> { tgl: 1, jam: 9, menit: 0 }; "off" -> null. Tanggal 1-28. */
function bacaJadwalBulanan(teks = process.env.PENGINGAT_KONSINYASI) {
  const s = String(teks ?? '1 09:00').trim().toLowerCase();
  if (!s || ['off', 'mati', 'false', '0'].includes(s)) return null;
  const m = s.match(/^(?:tgl\.?|tanggal)?\s*(\d{1,2})\s+(\d{1,2})[:.](\d{2})$/);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 28) throw new Error(`PENGINGAT_KONSINYASI tidak terbaca: "${teks}" (contoh: "1 09:00" atau "off")`);
  return { tgl: Number(m[1]), jam: Number(m[2]), menit: Number(m[3]) };
}

/** Isi pengingat laporan konsinyasi untuk periode bulan lalu (relatif refDate). */
function susunPengingatKonsinyasi(db, refDate = new Date()) {
  const kons = require('./konsinyasi');
  const periode = kons.geserBulan(kons.bulanIni(refDate), -1);
  const label = kons.labelPeriode(periode);
  const semua = kons.daftarTitipan(db, { periode }, refDate).filter((r) => r.sisa > 0);
  const belum = semua.filter((r) => !r.sudah_lapor);
  const siapTf = kons.siapTukarFaktur(db);
  const pesan = [];
  const perSales = new Map();
  const grup = (nomor) => {
    if (!perSales.has(nomor)) perSales.set(nomor, { toko: [], tf: [] });
    return perSales.get(nomor);
  };
  for (const r of belum) if (r.sales_nomor) grup(r.sales_nomor).toko.push(r);
  for (const iv of siapTf) if (iv.sales_nomor) grup(iv.sales_nomor).tf.push(iv);
  for (const [nomor, g] of perSales) {
    const bagian = [];
    if (g.toko.length) {
      const baris = g.toko.map((r) => `*${r.toko_nama}* · titipan: ${r.produk.map((p) => `${p.produk} ${p.sisa}`).join(', ')}`);
      bagian.push(`⏰ *LAPORAN KONSINYASI ${label.toUpperCase()}* · belum dilaporkan\n${baris.join('\n')}\n\nKabari ke sini per toko: tiap produk terjual berapa dan rusak berapa (atau sisa di rak berapa).`);
    }
    if (g.tf.length) bagian.push(`🧾 *Titipan habis, siap tukar faktur:*\n${g.tf.map((iv) => `• ${iv.no_inv} (${iv.toko_nama}) · ${rupiah(iv.tagihan)}`).join('\n')}`);
    pesan.push({ nomor, peran: 'SALES', jumlah: g.toko.length, teks: bagian.join('\n\n') });
  }
  const retur = kons.daftarRetur(db, { status: kons.STATUS_RETUR.DICATAT, limit: 50 });
  if (belum.length || retur.length || siapTf.length) {
    const bagian = [kons.formatTitipan(semua, { judul: `⏰ *KONSINYASI ${label.toUpperCase()}*`, periode, tampilSales: true, siapTf })];
    if (retur.length) bagian.push(`↩️ *Retur belum sampai gudang:*\n${retur.map((r) => `• ${kons.barisRetur(r)}`).join('\n')}`);
    const ringkas = bagian.join('\n\n');
    const tujuan = new Set([...nomorDenganPeran(db, 'OPERATOR'), ...nomorDenganPeran(db, 'KEUANGAN')]);
    for (const nomor of tujuan) pesan.push({ nomor, peran: 'OPERATOR', jumlah: belum.length, teks: ringkas });
  }
  const adaRingkas = new Set(pesan.filter((p) => p.peran === 'OPERATOR').map((p) => p.nomor));
  return { periode, pesan: pesan.filter((p) => p.peran === 'OPERATOR' || !adaRingkas.has(p.nomor)) };
}

async function kirimPengingatKonsinyasi(db, { refDate = new Date(), paksa = false, notif = require('./notif') } = {}) {
  const { periode, pesan } = susunPengingatKonsinyasi(db, refDate);
  const terkirim = [];
  const dilewati = [];
  for (const p of pesan) {
    if (!paksa && sudahTerkirim(db, periode, p.nomor, JENIS_KONSINYASI)) {
      dilewati.push(p.nomor);
      continue;
    }
    const r = await notif.kirimKeNomor(p.nomor, p.teks);
    if (r) {
      tandai(db, periode, p.nomor, JENIS_KONSINYASI);
      terkirim.push({ nomor: p.nomor, peran: p.peran, jumlah: p.jumlah });
    }
  }
  return { ok: true, periode, terkirim, dilewati };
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

function bacaAman(fn, teks) {
  try {
    return fn(teks);
  } catch (err) {
    console.error('❌', err.message);
    return null;
  }
}

/**
 * Cek tiap menit: pengingat tagihan mingguan (sekali per orang per minggu) dan pengingat laporan konsinyasi
 * bulanan (sekali per orang per bulan). Mengembalikan jadwal tagihan; jadwal konsinyasi ada di .konsinyasi.
 */
function jadwalkanPengingat(db, opts = {}) {
  hentikanPengingat();
  const jadwal = bacaAman(bacaJadwal, opts.jadwal);
  const bulanan = bacaAman(bacaJadwalBulanan, opts.jadwalKonsinyasi);
  if (!jadwal && !bulanan) return null;
  let periodeSelesai = null;
  let bulanSelesai = null;
  const lewat = (w, j) => w.jam * 60 + w.menit >= j.jam * 60 + j.menit;
  const cek = async () => {
    const w = waktuWib(new Date());
    if (jadwal && w.hari === jadwal.hari && lewat(w, jadwal) && periodeSelesai !== w.tanggal) {
      periodeSelesai = w.tanggal;
      try {
        const r = await kirimPengingatTagihan(db, opts);
        if (r.terkirim.length) console.log(`⏰ Pengingat tagihan terkirim ke ${r.terkirim.length} orang.`);
      } catch (err) {
        periodeSelesai = null;
        console.error('❌ Pengingat tagihan gagal:', err.message);
      }
    }
    if (bulanan && Number(w.tanggal.slice(8, 10)) >= bulanan.tgl && (Number(w.tanggal.slice(8, 10)) > bulanan.tgl || lewat(w, bulanan)) && bulanSelesai !== w.tanggal.slice(0, 7)) {
      bulanSelesai = w.tanggal.slice(0, 7);
      try {
        const r = await kirimPengingatKonsinyasi(db, opts);
        if (r.terkirim.length) console.log(`⏰ Pengingat konsinyasi terkirim ke ${r.terkirim.length} orang.`);
      } catch (err) {
        bulanSelesai = null;
        console.error('❌ Pengingat konsinyasi gagal:', err.message);
      }
    }
  };
  timer = setInterval(cek, 60 * 1000);
  if (timer.unref) timer.unref();
  cek();
  return jadwal ? { ...jadwal, konsinyasi: bulanan } : { konsinyasi: bulanan };
}

function hentikanPengingat() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  bacaJadwal,
  bacaJadwalBulanan,
  waktuWib,
  susunPengingat,
  kirimPengingatTagihan,
  susunPengingatKonsinyasi,
  kirimPengingatKonsinyasi,
  jadwalkanPengingat,
  hentikanPengingat,
};
