// Owner mengatur pesan otomatis: libur, stop, nyalakan lagi, dan ganti jam (lihat bantu-wa.js).
const { S, G, FIKRI, ADMIN, OWNER, jid, db, index, aturPengguna, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../komunikasi/tugas');
const A = require('../komunikasi/atur-jadwal');
const lapLib = require('../komunikasi/laporan');
const { hariIniWIB, geserHari } = require('../utils');

const RANI = '6285555555555';
const BUDI = '6286666666666';
const jadwal = index._komunikasi.jadwal;
const wib = (tgl, jam) => new Date(`${tgl}T${jam}:00+07:00`);
// Senin sampai Jumat minggu depan atau sesudahnya, jadi tidak bergantung pada hari tes dijalankan
let SENIN = geserHari(hariIniWIB(), 3);
while (new Date(`${SENIN}T00:00:00Z`).getUTCDay() !== 1) SENIN = geserHari(SENIN, 1);
const [SELASA, RABU, KAMIS, JUMAT] = [1, 2, 3, 4].map((n) => geserHari(SENIN, n));
const SABTU = geserHari(SENIN, 5);
const SENIN2 = geserHari(SENIN, 7);

const KE_GRUP = ['TUGAS_PAGI:CANVASSING', 'TUGAS_PAGI:GROWTH', 'TUGAS_SORE:CANVASSING', 'TUGAS_SORE:GROWTH'];
const SEMUA = A.DAFTAR.map((x) => x.kunci);
// Bawaannya sudah lewat tenggat, supaya tampil di daftar pagi grup
const langsung = (t) => T.buatTugas(db, { dari: { nomor: RANI, nama: 'Rani' }, untuk: { nomor: BUDI, nama: 'Budi' }, tim: 'GROWTH', isi: 'Cetak brosur', tenggat: geserHari(SENIN, -3), ...t });
const atur = (nama, args, lain = {}) => chat({ dari: OWNER, teks: 'atur jadwal', ...lain }, [[nama, args]], '[SELESAI]');
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const jam = (tgl, kunci = SEMUA) => kunci.map((k) => A.jamPada(db, k, tgl));
/** Jumlah pesan baru ke tujuan ini setelah jadwal dicek pada jam-jam itu. */
async function terkirim(tujuan, tgl, ...pukul) {
  const awal = ke(tujuan).length;
  for (const p of pukul) await jadwal.cek(wib(tgl, p));
  return ke(tujuan).length - awal;
}

beforeEach(() => {
  siapkan();
  aturPengguna(db, { nomor: RANI, nama: 'Rani', tambah_peran: ['GROWTH'] });
  aturPengguna(db, { nomor: BUDI, nama: 'Budi Santoso', tambah_peran: ['GROWTH'] });
});
after(bereskan);

describe('Libur dan stop', () => {
  it('libur di hari kerja: tidak ada pesan otomatis sama sekali, besoknya jalan lagi sendiri', async () => {
    langsung({});
    await atur('stop_pesan_otomatis', { dari: SENIN, sampai: SELASA });
    assert.match(teksKe(OWNER), /semua pesan otomatis stop Senin, [^\n]* sampai Selasa, [^\n]*\.\n[\s\S]*Pesan otomatis\*[\s\S]*Khusus tanggal tertentu:\*\n• Senin, .* sampai Selasa, .*: semua pesan otomatis stop$/);
    S.kiriman = [];
    for (const tgl of [SENIN, SELASA]) for (const p of ['08:00', '17:00', '20:00']) await jadwal.cek(wib(tgl, p));
    assert.equal(S.kiriman.length, 0);
    assert.equal(await terkirim(G.GROWTH, RABU, '08:00', '17:00'), 2);
    assert.match(teksKe(BUDI), /Tugasmu hari ini/);
  });

  it('pengingat tenggat tetap sampai ke orangnya saat libur', async () => {
    langsung({ tenggat: SENIN, ingatkanAt: `${SENIN} 08:00` });
    A.stop(db, { kunci: SEMUA, dari: SENIN, sampai: SENIN });
    assert.equal(await terkirim(BUDI, SENIN, '08:00', '08:01'), 1);
    assert.match(teksKe(BUDI), /Pengingat[\s\S]*Cetak brosur/);
    assert.equal(ke(G.GROWTH).length, 0);
  });

  it('cuma pesan di grup, atau cuma satu grup; yang lain tetap jalan', async () => {
    langsung({});
    langsung({ tim: 'CANVASSING', untuk: { nomor: FIKRI, nama: 'Fikri' } });
    await atur('stop_pesan_otomatis', { pesan: ['TUGAS_PAGI', 'TUGAS_SORE'], dari: SENIN, sampai: SENIN });
    await atur('stop_pesan_otomatis', { tim: ['GROWTH'], dari: SELASA, sampai: SELASA });
    assert.equal(await terkirim(G.GROWTH, SENIN, '08:00', '17:00'), 0);
    assert.equal(ke(BUDI).length, 1);
    assert.equal(await terkirim(G.GROWTH, SELASA, '08:00', '17:00'), 0);
    assert.equal(ke(G.CANVASSING).length, 2);
    assert.equal(ke(BUDI).length, 2);
  });

  it('stop sampai dikabari, lalu dinyalakan lagi: jam yang pernah diatur tidak hilang', async () => {
    langsung({});
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '09:30', dari: SENIN, sampai: 'SETERUSNYA' });
    A.stop(db, { kunci: SEMUA, dari: SENIN, sampai: null }, wib(SENIN, '07:00'));
    for (const tgl of [SENIN, SELASA, SENIN2]) assert.equal(await terkirim(G.GROWTH, tgl, '09:30', '17:00'), 0);
    A.nyalakan(db, { kunci: SEMUA }, wib(SENIN2, '18:00'));
    const besok = geserHari(SENIN2, 1);
    assert.deepEqual(jam(besok, ['TUGAS_PAGI:GROWTH', 'TUGAS_SORE:GROWTH', 'TUGAS_PRIBADI']), ['09:30', '17:00', '08:00']);
  });

  it('"nyalakan lagi" tidak langsung mengirim yang jamnya sudah lewat, dan libur lain yang belum mulai tetap ada', async () => {
    langsung({});
    A.stop(db, { kunci: SEMUA, dari: SENIN, sampai: RABU });
    A.stop(db, { kunci: SEMUA, dari: JUMAT, sampai: JUMAT });
    const r = A.nyalakan(db, { kunci: SEMUA }, wib(SENIN, '10:00'));
    assert.deepEqual(r.lewat.sort(), ['EXPIRED', 'TUGAS_PAGI:CANVASSING', 'TUGAS_PAGI:GROWTH', 'TUGAS_PRIBADI']);
    assert.equal(await terkirim(G.GROWTH, SENIN, '10:01'), 0);
    assert.equal(await terkirim(G.GROWTH, SENIN, '17:00'), 1);
    assert.ok(jam(SELASA).every(Boolean) && jam(RABU).every(Boolean));
    assert.ok(jam(JUMAT).every((j) => j === null));
  });

  it('libur batal untuk tanggal tertentu', async () => {
    await atur('stop_pesan_otomatis', { dari: SENIN, sampai: JUMAT });
    await atur('nyalakan_pesan_otomatis', { dari: RABU });
    assert.ok(jam(RABU).every(Boolean));
    assert.ok([SENIN, SELASA, KAMIS, JUMAT].every((t) => jam(t).every((j) => j === null)));
    assert.match(ke(OWNER).at(-1).isi.text, /jalan lagi Rabu, /);
    await atur('nyalakan_pesan_otomatis', { dari: RABU });
    assert.match(hasilTool(), /Tidak ada yang sedang stop/);
  });

  it('rentang yang melewati akhir pekan ditulis sebagai satu libur', () => {
    A.stop(db, { kunci: SEMUA, dari: KAMIS, sampai: SENIN2 });
    assert.match(A.kartuJadwal(db), /tertentu:\*\n• Kamis, .* sampai Senin, .*: semua pesan otomatis stop$/);
  });
});

describe('Ganti jam', () => {
  it('seterusnya mulai tanggal tertentu; sebelum itu jam lama', async () => {
    langsung({});
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_SORE'], jam: '15.30', dari: SELASA, sampai: 'SETERUSNYA' });
    assert.match(teksKe(OWNER), /rekap sore di grup Canvassing dan Growth jadi jam 15:30, mulai Selasa, [\s\S]*• Rekap sore di grup Canvassing dan Growth: 17:00[\s\S]*• Mulai Selasa, .*: rekap sore di grup Canvassing dan Growth jam 15:30/);
    assert.equal(await terkirim(G.GROWTH, SENIN, '15:30'), 0);
    assert.equal(await terkirim(G.GROWTH, SENIN, '17:00'), 1);
    assert.equal(await terkirim(G.GROWTH, SELASA, '15:30'), 1);
  });

  it('sehari saja, dan satu tim saja', async () => {
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], tim: ['GROWTH'], jam: '10:00', dari: SENIN, sampai: SENIN });
    assert.deepEqual(jam(SENIN, KE_GRUP), ['08:00', '10:00', '17:00', '17:00']);
    assert.deepEqual(jam(SELASA, KE_GRUP), ['08:00', '08:00', '17:00', '17:00']);
  });

  it('jam baru yang hari ini sudah lewat tidak langsung memicu kiriman; hari ini tetap jam lama', async () => {
    langsung({});
    const r = A.ubahJam(db, { kunci: ['TUGAS_SORE:GROWTH'], jam: '15:00', dari: SENIN, sampai: null }, wib(SENIN, '16:00'));
    assert.equal(r.mulai, SELASA);
    assert.equal(await terkirim(G.GROWTH, SENIN, '16:01'), 0);
    assert.equal(await terkirim(G.GROWTH, SENIN, '17:00'), 1);
    assert.equal(A.jamPada(db, 'TUGAS_SORE:GROWTH', SELASA), '15:00');
    assert.deepEqual(A.ubahJam(db, { kunci: ['TUGAS_SORE:GROWTH'], jam: '15:00', dari: SENIN, sampai: SENIN }, wib(SENIN, '16:00')).berubah, []);
  });

  it('ganti jam tidak menghapus libur yang sudah dijadwalkan', async () => {
    A.stop(db, { kunci: SEMUA, dari: RABU, sampai: RABU });
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '09:00', dari: SENIN, sampai: JUMAT });
    assert.match(teksKe(OWNER), /Tetap stop di Rabu/);
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '07:00', dari: SENIN, sampai: 'SETERUSNYA' });
    assert.ok(jam(RABU).every((j) => j === null));
    // satu tanggal yang disebut jelas: memang mau dikirim
    await atur('ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '10:00', dari: RABU, sampai: RABU });
    assert.equal(A.jamPada(db, 'TUGAS_PAGI:GROWTH', RABU), '10:00');
  });

  it('daftar pagi pribadi digeser: pengingat 08:00 untuk tenggat tanpa jam tidak dobel, yang berjam tetap', async () => {
    for (const [tgl, pukul] of [[SENIN, '07:00'], [SELASA, '09:00']]) {
      S.kiriman = [];
      A.ubahJam(db, { kunci: ['TUGAS_PRIBADI'], jam: pukul, dari: tgl, sampai: tgl });
      const a = langsung({ isi: 'Tanpa jam', tenggat: tgl, ingatkanAt: `${tgl} 08:00` });
      const b = langsung({ isi: 'Jam sembilan', tenggat: `${tgl} 09:00`, ingatkanAt: `${tgl} 08:00` });
      await terkirim(BUDI, tgl, '07:00', '08:00', '09:00', '09:01');
      const teks = ke(BUDI).map((k) => k.isi.text);
      assert.equal(teks.filter((x) => /Pengingat/.test(x) && /Tanpa jam/.test(x)).length, 0, pukul);
      assert.equal(teks.filter((x) => /Pengingat/.test(x) && /Jam sembilan/.test(x)).length, 1, pukul);
      assert.equal(teks.filter((x) => /Tugasmu hari ini[\s\S]*Tanpa jam/.test(x)).length, 1, pukul);
      for (const t of [a, b]) T.perbarui(db, t.id, { status: 'BATAL' });
    }
  });
});

describe('Rekap setelah libur atau ganti jam', () => {
  const tambahLaporan = (judul, waktu) => {
    const l = lapLib.buatLaporan(db, { jenis: 'GROWTH', judul, isi: 'x', pengirim: { nomor: BUDI, nama: 'Budi' } });
    db.prepare("UPDATE laporan SET status = 'TERKIRIM', dikirim_at = ? WHERE id = ?").run(waktu.toISOString().slice(0, 19).replace('T', ' '), l.id);
  };
  const beres = (isi, waktu) => T.perbarui(db, langsung({ isi }).id, { status: 'SELESAI', selesai_at: waktu });

  it('yang masuk selama libur ikut di rekap dan ringkasan berikutnya', async () => {
    langsung({ isi: 'Belum' });
    await jadwal.cek(wib(SENIN, '17:00'));
    A.stop(db, { kunci: SEMUA, dari: SELASA, sampai: RABU });
    const libur = beres('Beres pas libur', `${SELASA} 10:00`);
    tambahLaporan('Laporan pas libur', wib(SELASA, '11:00'));
    S.kiriman = [];
    for (const tgl of [SELASA, RABU, KAMIS]) await jadwal.cek(wib(tgl, '17:00'));
    assert.equal(ke(G.GROWTH).length, 1);
    assert.match(teksKe(G.GROWTH), new RegExp(`✅ \\*Selesai \\(1\\)\\*\\n• ${T.formatId(libur)} Beres pas libur\\n📝 Laporan masuk: 1`));
    assert.match(teksKe(ADMIN), /Laporan pas libur/);
  });

  it('jam digeser: tidak ada yang terlewat dan tidak ada yang dobel', async () => {
    await jadwal.cek(wib(SENIN, '17:00'));
    const ada = (t) => teksKe(G.GROWTH).includes(`• ${T.formatId(t)} ${t.isi}`);
    const sebelum = beres('Sebelum rekap Senin', `${SENIN} 16:00`);
    const sesudah = beres('Sesudah rekap Senin', `${SENIN} 17:30`);
    A.ubahJam(db, { kunci: ['TUGAS_SORE:GROWTH'], jam: '15:00', dari: SELASA, sampai: SELASA });
    A.ubahJam(db, { kunci: ['TUGAS_SORE:GROWTH'], jam: '19:00', dari: RABU, sampai: RABU });
    S.kiriman = [];
    await jadwal.cek(wib(SELASA, '15:00'));
    assert.deepEqual([sebelum, sesudah].map(ada), [false, true]);
    const selasa = beres('Selasa sore', `${SELASA} 16:00`);
    S.kiriman = [];
    await jadwal.cek(wib(RABU, '19:00'));
    assert.deepEqual([sesudah, selasa].map(ada), [false, true]);
  });
});

describe('Siapa dan bagaimana', () => {
  it('hanya owner di chat pribadi', async () => {
    for (const p of [{ dari: ADMIN }, { dari: FIKRI }, { dari: OWNER, grup: G.GROWTH, tag: true }]) {
      await atur('stop_pesan_otomatis', { sampai: 'SETERUSNYA' }, p);
      assert.ok(!S.permintaan.at(-1).tools.some((t) => /pesan_otomatis|ubah_jam_pesan/.test(t.function.name)));
      assert.match(S.permintaan.at(-1).messages[0].content, /cuma bisa diatur owner/);
    }
    assert.ok(jam(SENIN).every(Boolean));
  });

  it('beberapa perubahan sekaligus: jadwal lengkap cukup tampil sekali, dan model melihat yang terbaru', async () => {
    await chat({ dari: OWNER, teks: 'pagi jam 9, sore jam 4' }, [['ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '09:00', dari: SENIN, sampai: 'SETERUSNYA' }], ['ubah_jam_pesan', { pesan: ['TUGAS_SORE'], jam: '16:00', dari: SENIN, sampai: 'SETERUSNYA' }]], '[SELESAI]');
    assert.equal(ke(OWNER).length, 1);
    assert.equal(teksKe(OWNER).match(/Pesan otomatis\*/g).length, 1);
    await chat({ dari: OWNER, teks: 'jadwalnya gimana?' }, 'Begini.');
    assert.match(S.permintaan.at(-1).messages[0].content, /JADWAL PESAN OTOMATIS[\s\S]*Mulai Senin, .*jam 09:00/);
  });

  it('permintaan yang tidak jelas atau tidak masuk akal ditolak tanpa mengubah apa pun', async () => {
    const kasus = [
      ['stop_pesan_otomatis', {}, /sampai kapan/],
      ['stop_pesan_otomatis', { dari: SABTU, sampai: geserHari(SABTU, 1) }, /Sabtu atau Minggu/],
      ['stop_pesan_otomatis', { sampai: geserHari(hariIniWIB(), -1) }, /sudah lewat/],
      ['stop_pesan_otomatis', { dari: SELASA, sampai: SENIN }, /sebelum tanggal mulainya/],
      ['stop_pesan_otomatis', { pesan: ['LAIN'], sampai: SENIN }, /tidak dikenal/],
      ['stop_pesan_otomatis', { sampai: geserHari(hariIniWIB(), 400) }, /Paling lama/],
      ['ubah_jam_pesan', { pesan: ['TUGAS_PAGI'], jam: '25:00', sampai: 'SETERUSNYA' }, /Jamnya tidak terbaca/],
      ['ubah_jam_pesan', { jam: '09:00', sampai: 'SETERUSNYA' }, /pesan yang mana/],
      ['nyalakan_pesan_otomatis', {}, /Tidak ada yang sedang stop/],
    ];
    for (const [nama, args, pola] of kasus) {
      await atur(nama, args);
      assert.match(hasilTool(), pola);
    }
    for (const t of ['jadwal_tetap', 'jadwal_khusus']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0);
  });
});
