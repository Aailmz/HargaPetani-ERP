// Jadwal canvassing: pesan berulang ke grup Canvassing ("tiap Senin jam 8 ..."), dibuat dan diubah lewat chat oleh operator atau
// tim canvassing. Dikirim jadwal.js tiap menit; liburnya ikut atur-jadwal.js (kunci RUTIN).

const T = require('./tugas');
const A = require('./atur-jadwal');
const { jidGrup } = require('./konfig');
const { punyaPeran } = require('../erp/pengguna');
const { geserHari, potong } = require('../utils');

const PERAN = ['OPERATOR', 'SALES'];
const MAKS_TELAT_MENIT = 180; // bot baru nyala lebih lama dari ini setelah jamnya: hari itu dilewati
const MAKS_CARI_HARI = 400;
const MAKS_ISI = 3000;
const HARI = ['MINGGU', 'SENIN', 'SELASA', 'RABU', 'KAMIS', 'JUMAT', 'SABTU'];
const SETERUSNYA = 'SETERUSNYA';

const kode = (id) => `J-${id}`;
const bacaKode = (x) => Number(String(x ?? '').match(/(\d+)\s*$/)?.[1]) || null;
const judul = (s) => s[0] + s.slice(1).toLowerCase();
const gabung = (arr) => (arr.length > 1 ? `${arr.slice(0, -1).join(', ')} dan ${arr.at(-1)}` : arr[0]);
const angka = (csv) => (csv ? csv.split(',').map(Number) : []);
const menit = (jam) => Number(jam.slice(0, 2)) * 60 + Number(jam.slice(3));
const urutMinggu = (h) => (h + 6) % 7; // Senin dulu

const ambil = (db, id) => (id ? db.prepare('SELECT * FROM pesan_rutin WHERE id = ?').get(id) : null) || null;
const semua = (db) => db.prepare('SELECT * FROM pesan_rutin ORDER BY id').all();
const boleh = (peran) => punyaPeran(peran, ...PERAN);

// ========== KAPAN ==========

function cocok(r, tanggal) {
  const d = new Date(`${tanggal}T00:00:00Z`);
  if (r.hari) return angka(r.hari).includes(d.getUTCDay());
  const akhirBulan = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return angka(r.tanggal).some((t) => Math.min(t, akhirBulan) === d.getUTCDate()); // tanggal 31 di bulan pendek = hari terakhirnya
}

const berlaku = (r, tanggal) => !!r.aktif && r.mulai <= tanggal && (!r.sampai || tanggal <= r.sampai) && cocok(r, tanggal);

/** Tanggal kirim berikutnya, melewati hari libur. null kalau tidak ada lagi. */
function berikutnya(db, r, refDate) {
  const [hariIni, kini] = T.sekarang(refDate).split(' ');
  let t = r.mulai > hariIni ? r.mulai : hariIni;
  for (let i = 0; i < MAKS_CARI_HARI && (!r.sampai || t <= r.sampai); i++, t = geserHari(t, 1)) {
    if (berlaku(r, t) && A.rutinJalan(db, t) && !(t === hariIni && (r.jam <= kini || A.sudahJalan(db, `RUTIN:${r.id}`, t)))) return t;
  }
  return null;
}

/** Yang jamnya sudah tiba di tanggal itu. Yang sudah terkirim disaring jadwal.js. */
function jatuhTempo(db, tanggal, kini) {
  return semua(db).filter((r) => berlaku(r, tanggal) && r.jam <= kini && menit(kini) - menit(r.jam) <= MAKS_TELAT_MENIT);
}

/** Saat libur dilewati tapi tetap dianggap selesai, supaya tidak menyusul begitu pesan otomatis dinyalakan lagi. */
async function kirim(db, wa, r, tanggal) {
  if (!A.rutinJalan(db, tanggal)) return;
  const jid = jidGrup('CANVASSING');
  if (!jid) throw new Error('GRUP_CANVASSING belum diisi');
  await wa.kirimGrup(jid, r.isi);
}

// ========== TAMPILAN ==========

function tampilKapan(r) {
  const hari = angka(r.hari).sort((a, b) => urutMinggu(a) - urutMinggu(b));
  const kapan = !r.hari ? `tanggal ${gabung(angka(r.tanggal))}` : hari.length === 7 ? 'hari' : hari.join() === '1,2,3,4,5' ? 'hari kerja' : gabung(hari.map((h) => judul(HARI[h])));
  return `tiap ${kapan} jam ${r.jam}${r.sampai ? ` sampai ${T.tampilWaktu(r.sampai)}` : ''}`;
}

function kartu(db, r, awalan, refDate) {
  const t = berikutnya(db, r, refDate);
  return `${awalan} *${kode(r.id)}* · ${tampilKapan(r)}\n${r.aktif ? (t ? `Kirim berikutnya: ${T.tampilWaktu(t)}` : 'Tidak ada tanggal kirim lagi.') : '_Sedang berhenti._'}\n\n${r.isi}`;
}

// ========== TOOL ==========

const ID = { type: 'string', description: 'Nomor jadwal, contoh "J-3".' };
const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const TOOLS_RUTIN = [
  tool('atur_jadwal_canvassing', 'Buat jadwal pesan berulang ke grup Canvassing, atau ubah yang sudah ada (isi id). Langsung berlaku. Yang tidak disebut saat mengubah dikosongkan supaya tetap.', {
    id: { ...ID, description: `${ID.description} Kosong = jadwal baru.` },
    isi: { type: 'string', description: 'Pesan lengkap yang dikirim ke grup, rapi, format WhatsApp. Tidak perlu menyebut harinya atau dari siapa. Jangan menambah hal yang tidak dia sebut.' },
    hari: { type: 'array', items: { type: 'string', enum: HARI }, description: 'Untuk yang berulang tiap minggu. Hari kerja = SENIN sampai JUMAT.' },
    tanggal: { type: 'array', items: { type: 'integer' }, description: 'Untuk yang berulang tiap bulan, contoh [1, 15]. Jangan diisi bersama hari.' },
    jam: { type: 'string', description: 'HH:MM (WIB, 24 jam).' },
    mulai: { type: 'string', description: 'YYYY-MM-DD, hanya kalau disebut mulai tanggal tertentu.' },
    sampai: { type: 'string', description: `YYYY-MM-DD terakhir kirim, hanya kalau disebut. "${SETERUSNYA}" untuk menghapus batasnya.` },
    aktif: { type: 'boolean', description: 'false = berhenti dulu tanpa dihapus, true = jalan lagi.' },
  }, []),
  tool('hapus_jadwal_canvassing', 'Hapus jadwal pesan berulang di grup Canvassing.', { id: ID }, ['id']),
];

/** Data jadwal yang sudah diperiksa, atau { error } untuk model. lama: jadwal yang sedang diubah. */
function susun(a, lama, refDate) {
  const [hariIni, kini] = T.sekarang(refDate).split(' ');
  const r = { ...(lama || { hari: null, tanggal: null, sampai: null, aktif: 1, mulai: hariIni }) };
  if (a.isi !== undefined) r.isi = String(a.isi || '').trim();
  if (!r.isi) return { error: 'Isi pesannya belum ada. Tanya mau menyampaikan apa.' };
  if (r.isi.length > MAKS_ISI) return { error: `Isinya terlalu panjang, maksimal ${MAKS_ISI} huruf.` };
  const hari = [].concat(a.hari ?? []).map((h) => HARI.indexOf(String(h).trim().toUpperCase().replace("'", '')));
  const tanggal = [].concat(a.tanggal ?? []).map(Number);
  if (hari.includes(-1)) return { error: `Hari tidak dikenal. Pakai ${HARI.join(', ')}.` };
  if (tanggal.some((t) => !Number.isInteger(t) || t < 1 || t > 31)) return { error: 'Tanggal harus angka 1 sampai 31.' };
  if (hari.length && tanggal.length) return { error: 'Isi hari atau tanggal, jangan dua-duanya. Kalau memang perlu dua-duanya, buat dua jadwal.' };
  if (hari.length) Object.assign(r, { hari: [...new Set(hari)].sort().join(','), tanggal: null });
  if (tanggal.length) Object.assign(r, { tanggal: [...new Set(tanggal)].sort((x, y) => x - y).join(','), hari: null });
  if (!r.hari && !r.tanggal) return { error: 'Harinya belum disebut. Tanya tiap hari apa.' };
  if (a.jam) {
    r.jam = A.bacaJam(a.jam);
    if (!r.jam) return { error: 'Jamnya tidak terbaca, pakai HH:MM.' };
  }
  if (!r.jam) return { error: 'Jamnya belum disebut. Tanya mau dikirim jam berapa.' };
  const bacaTanggal = (x) => (T.bacaWaktu(x)?.length === 10 ? T.bacaWaktu(x) : null);
  if (a.mulai) {
    r.mulai = bacaTanggal(a.mulai);
    if (!r.mulai) return { error: 'Tanggal mulai tidak terbaca, pakai YYYY-MM-DD.' };
  }
  if (a.sampai) {
    r.sampai = String(a.sampai).trim().toUpperCase() === SETERUSNYA ? null : bacaTanggal(a.sampai);
    if (!r.sampai && String(a.sampai).trim().toUpperCase() !== SETERUSNYA) return { error: 'Tanggal terakhirnya tidak terbaca, pakai YYYY-MM-DD.' };
    if (r.sampai && r.sampai < hariIni) return { error: `Tanggal terakhirnya ${r.sampai} sudah lewat. Hari ini ${hariIni}.` };
  }
  if (typeof a.aktif === 'boolean') r.aktif = a.aktif ? 1 : 0;
  // jam yang hari ini sudah lewat tidak berlaku surut: tanpa ini, menyimpan jadwal langsung memicu kiriman ke grup
  const waktuBerubah = !lama || ['hari', 'tanggal', 'jam', 'aktif', 'mulai'].some((k) => r[k] !== lama[k]);
  if (waktuBerubah && r.mulai <= hariIni) r.mulai = r.jam <= kini ? geserHari(hariIni, 1) : hariIni;
  if (r.sampai && r.sampai < r.mulai) return { error: 'Tanggal terakhirnya sebelum kiriman pertamanya.' };
  return { r };
}

function buatEksekutorRutin(ctx) {
  const { db, pengirim } = ctx;
  const selesai = (kabar) => {
    ctx.kabar.push(kabar);
    console.log(`📅 Jadwal canvassing diubah ${pengirim.nama}: ${potong(kabar.replace(/\s+/g, ' '), 120)}`);
    return { ok: true, pesan: 'Sudah berlaku. Kabarnya sudah ditampilkan otomatis.' };
  };
  const cari = (id) => {
    const r = ambil(db, bacaKode(id));
    return r ? { lama: r } : { error: `Jadwal ${id} tidak ada. Yang ada: ${semua(db).map((x) => kode(x.id)).join(', ') || 'belum ada'}.` };
  };

  return {
    async atur_jadwal_canvassing({ id, ...a }) {
      const { lama = null, error } = id ? cari(id) : {};
      if (error) return { error };
      if (!jidGrup('CANVASSING')) return { error: 'Grup Canvassing belum diatur di bot, jadi belum bisa.' };
      const s = susun(a, lama);
      if (s.error) return s;
      const { r } = s;
      const nilai = [r.isi, r.hari, r.tanggal, r.jam, r.mulai, r.sampai, r.aktif];
      if (lama) db.prepare('UPDATE pesan_rutin SET isi = ?, hari = ?, tanggal = ?, jam = ?, mulai = ?, sampai = ?, aktif = ?, diubah_nama = ? WHERE id = ?').run(...nilai, pengirim.nama, lama.id);
      const baru = lama ? lama.id : db.prepare('INSERT INTO pesan_rutin (isi, hari, tanggal, jam, mulai, sampai, aktif, dibuat_nomor, dibuat_nama) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...nilai, pengirim.nomor, pengirim.nama).lastInsertRowid;
      return selesai(kartu(db, ambil(db, Number(baru)), lama ? '📅 Jadwal canvassing diubah:' : '📅 Jadwal canvassing dibuat:'));
    },
    async hapus_jadwal_canvassing({ id }) {
      const { lama, error } = cari(id);
      if (error) return { error };
      db.prepare('DELETE FROM pesan_rutin WHERE id = ?').run(lama.id);
      return selesai(`🗑️ Jadwal canvassing *${kode(lama.id)}* (${tampilKapan(lama)}) dihapus.\nIsinya tadi: ${potong(lama.isi, 200)}`);
    },
  };
}

/** Bagian prompt. Daftarnya ikut di sini, jadi pertanyaan "jadwalnya apa aja" dijawab tanpa tool. */
function aturan(ctx) {
  if (!boleh(ctx.peran)) return '- Pesan berulang di grup Canvassing (jadwal canvassing) cuma bisa diatur operator atau tim canvassing.';
  const rows = semua(ctx.db);
  return `
JADWAL CANVASSING (pesan berulang ke grup Canvassing, dan pengirim ini boleh mengaturnya). Yang ada sekarang:
${rows.map((r) => { const t = berikutnya(ctx.db, r); return `${kode(r.id)} · ${tampilKapan(r)}${r.aktif ? (t ? ` · berikutnya ${T.tampilWaktu(t)}` : ' · sudah habis') : ' · sedang berhenti'} · dibuat ${r.dibuat_nama} · isi: ${potong(r.isi.replace(/\n/g, ' / '), 300)}`; }).join('\n') || '(belum ada)'}
- Minta pesan, pengingat, atau rute berulang untuk tim canvassing ("tiap Senin jam 8 ingetin ...", "jadwal canvassing: Senin Bekasi, Selasa Depok"): atur_jadwal_canvassing, satu jadwal per isi yang berbeda. Hari atau jamnya belum disebut: tanya dulu. Selain itu langsung kerjakan tanpa minta konfirmasi. Ini bukan laporan.
- Ganti isi, hari, atau jam, berhenti dulu, atau jalan lagi: atur_jadwal_canvassing dengan id-nya. Tidak dipakai lagi: hapus_jadwal_canvassing. Tidak jelas yang mana: tanya sambil menyebut nomornya.
- Cuma sekali kirim, atau untuk grup lain: bukan jadwal canvassing.`;
}

module.exports = { TOOLS_RUTIN, buatEksekutorRutin, aturan, boleh, jatuhTempo, kirim, berikutnya, susun, tampilKapan };
