// Tugas di mode komunikasi, dari ujung ke ujung (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, OWNER, jid, db, index, aturPengguna, kutip, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../komunikasi/tugas');
const { hariIniWIB, geserHari } = require('../utils');

const RANI = '6285555555555';
const BUDI = '6286666666666';
const BESOK = geserHari(hariIniWIB(), 1);
const jadwal = index._komunikasi.jadwal;
const tugas = (id) => (id ? T.getTugas(db, id) : db.prepare('SELECT * FROM tugas ORDER BY id DESC LIMIT 1').get());
const wib = (tgl, jam) => new Date(`${tgl}T${jam}:00+07:00`);
const buat = (args, dari = RANI, lain = {}) => chat({ dari, teks: 'tugas', ...lain }, [['buat_tugas', args]], '[SELESAI]');
/** Hasil tool terakhir yang dilihat model. */
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const langsung = (t) => T.buatTugas(db, { dari: { nomor: RANI, nama: 'Rani' }, untuk: { nomor: BUDI, nama: 'Budi' }, tim: 'GROWTH', ...t });

beforeEach(() => {
  siapkan();
  aturPengguna(db, { nomor: RANI, nama: 'Rani', tambah_peran: ['GROWTH'] });
  aturPengguna(db, { nomor: BUDI, nama: 'Budi Santoso', tambah_peran: ['GROWTH'] });
});
after(bereskan);

describe('Memberi tugas', () => {
  it('dengan jam: orangnya baru dihubungi pada jam itu, sekali, dengan nama pemberi tugas', async () => {
    await buat({ untuk: ['Budi'], tugas: 'Kirim laporan', tenggat: `${BESOK} 10:00` });
    assert.equal(ke(BUDI).length, 0);
    assert.match(teksKe(RANI), /Kirim laporan[\s\S]*Budi Santoso: kuingatkan .* jam 10:00, tampil di daftar tim Growth/);

    await jadwal.cek(wib(BESOK, '09:59'));
    assert.equal(ke(BUDI).length, 0);
    await jadwal.cek(wib(BESOK, '10:00'));
    await jadwal.cek(wib(BESOK, '10:01'));
    assert.equal(ke(BUDI).length, 1);
    assert.match(teksKe(BUDI), /Pengingat[\s\S]*Kirim laporan[\s\S]*Dari: Rani/);
  });

  it('tanpa jam: dikabari saat itu juga; "selesai" langsung mengabari pemberi tugas tanpa model', async () => {
    await buat({ untuk: ['budi'], tugas: 'Rapikan rak' });
    assert.match(teksKe(BUDI), /Tugas baru[\s\S]*Rapikan rak/);
    S.permintaan = [];
    await chat({ dari: BUDI, teks: 'udah selesai pak' });
    assert.equal(S.permintaan.length, 0);
    assert.equal(tugas().status, 'SELESAI');
    assert.match(ke(RANI).at(-1).isi.text, /Tugas selesai[\s\S]*Ditandai oleh Budi Santoso/);
  });

  it('SEMUA: tiap anggota lain dapat tugas sendiri', async () => {
    aturPengguna(db, { nomor: '6287777777777', nama: 'Caca', tambah_peran: ['GROWTH'] });
    await buat({ untuk: ['SEMUA'], tugas: 'Isi absen', tenggat: `${BESOK} 16:00` });
    assert.deepEqual(db.prepare('SELECT untuk_nama FROM tugas ORDER BY untuk_nama').all().map((r) => r.untuk_nama), ['Budi Santoso', 'Caca']);
  });

  it('di luar tim ditolak, operator boleh ke siapa saja, nama ganda ditanyakan', async () => {
    await buat({ untuk: ['Fikri'], tugas: 'x' });
    assert.equal(tugas(), undefined);
    assert.equal(ke(FIKRI).length, 0);

    await buat({ untuk: ['Sugeng'], tugas: 'Cek mesin' }, ADMIN);
    assert.equal(tugas().tim, null);
    assert.match(teksKe(SUGENG), /Cek mesin[\s\S]*Dari: Megan/);

    aturPengguna(db, { nomor: '6287777777777', nama: 'Budi Hartono', tambah_peran: ['GROWTH'] });
    await chat({ dari: RANI, teks: 'ingatin budi' }, [['buat_tugas', { untuk: ['Budi'], tugas: 'y' }]], 'Budi yang mana?');
    assert.match(hasilTool(), /Budi Santoso[\s\S]*Budi Hartono|Budi Hartono[\s\S]*Budi Santoso/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tugas WHERE isi = 'y'").get().n, 0);
  });

  it('waktu yang sudah lewat atau tidak masuk akal ditolak', async () => {
    for (const tenggat of ['2020-01-01 10:00', '2026-02-31', 'besok']) {
      await chat({ dari: RANI, teks: 'x' }, [['buat_tugas', { untuk: ['Budi'], tugas: 'x', tenggat }]], 'Kapan?');
      assert.match(hasilTool(), /error/);
    }
    assert.equal(tugas(), undefined);
  });

  it('pengingat pribadi untuk diri sendiri tidak pernah tampil di grup', async () => {
    await buat({ untuk: ['SAYA'], tugas: 'Jemput anak', tenggat: `${BESOK} 17:00`, pribadi: true });
    assert.equal(tugas().tim, null);
    await jadwal.cek(wib('2027-01-04', '08:00')); // Senin
    assert.equal(ke(G.GROWTH).length, 0);
    assert.match(teksKe(RANI), /Pengingat[\s\S]*Jemput anak/);
    await chat({ dari: ADMIN, teks: 'lihat' }, [['daftar_tugas', { lingkup: 'TIM' }]], 'kosong');
    assert.doesNotMatch(hasilTool(), /Jemput/);
    await chat({ dari: RANI, teks: 'ingatin aku bayar listrik' }, [['buat_tugas', { untuk: ['SAYA'], tugas: 'Bayar listrik', pribadi: true }]], 'Jam berapa?');
    assert.match(hasilTool(), /Jam berapa/);
  });

  it('gagal menghubungi berkali-kali: pemberi tugas diberi tahu, lalu berhenti mencoba', async () => {
    await buat({ untuk: ['Budi'], tugas: 'Kirim laporan', tenggat: `${BESOK} 10:00` });
    S.gagalKe = jid(BUDI);
    for (let i = 0; i < 8; i++) await jadwal.cek(wib(BESOK, `10:0${i}`));
    assert.equal(tugas().gagal_ingat, 5);
    assert.equal(teksKe(RANI).match(/gagal mengingatkan Budi Santoso/g).length, 1);
  });
});

describe('Perkembangan tugas', () => {
  it('kendala sampai ke pemberi tugas, dan tanggapannya sampai balik', async () => {
    const t = langsung({ isi: 'Kunjungi toko' });
    await chat({ dari: BUDI, teks: 'motor mogok' }, [['kendala_tugas', { id: `T${t.id}`, kendala: 'Motor mogok' }]], '[SELESAI]');
    assert.equal(tugas().status, 'KENDALA');
    const kabar = ke(RANI).at(-1);
    assert.match(kabar.isi.text, /Kendala tugas[\s\S]*Budi Santoso: Motor mogok/);
    await chat({ dari: RANI, teks: 'besok aja', balas: kutip(kabar) }, [['balas_tugas', { id: `T${t.id}`, teks: 'Besok saja.' }]], '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /MEMBALAS PESAN TENTANG TUGAS[\s\S]*Kunjungi toko/);
    assert.match(ke(BUDI).at(-1).isi.text, /\*Rani\*[\s\S]*Besok saja/);
  });

  it('yang ditugasi boleh menunda pengingat, tapi tidak boleh mengubah tenggat atau membatalkan', async () => {
    const t = langsung({ isi: 'Kunjungi toko', tenggat: BESOK });
    const id = `T${t.id}`;
    await chat({ dari: BUDI, teks: 'x' }, [['ubah_tugas', { id, tenggat: geserHari(BESOK, 3) }], ['batalkan_tugas', { id }]], 'Tidak bisa.');
    assert.equal(tugas().tenggat, BESOK);
    assert.equal(tugas().status, 'BELUM');
    await chat({ dari: BUDI, teks: 'ingatin besok jam 3' }, [['ubah_tugas', { id, ingatkan: `${BESOK} 15:00` }]], '[SELESAI]');
    assert.equal(tugas().ingatkan_at, `${BESOK} 15:00`);
    await chat({ dari: SUGENG, teks: 'x' }, [['selesaikan_tugas', { id }]], 'Tidak bisa.');
    assert.equal(tugas().status, 'BELUM');
  });

  it('dibuka lagi setelah telanjur ditandai selesai; dibatalkan pemberi tugas', async () => {
    const t = langsung({ isi: 'Kunjungi toko' });
    const id = `T${t.id}`;
    await chat({ dari: BUDI, teks: 'x' }, [['selesaikan_tugas', { id, catatan: 'beres' }]], '[SELESAI]');
    await chat({ dari: RANI, teks: 'belum itu' }, [['ubah_tugas', { id, buka_lagi: true }]], '[SELESAI]');
    assert.equal(tugas().status, 'BELUM');
    await chat({ dari: RANI, teks: 'batalin' }, [['batalkan_tugas', { id }]], '[SELESAI]');
    assert.equal(tugas().status, 'BATAL');
  });
});

describe('Daftar pagi dan rekap sore', () => {
  const SENIN = '2027-01-04';

  it('pagi: per orang dengan tag, yang telat ditandai, yang belum waktunya tidak ikut, sekali sehari', async () => {
    S.anggota[G.GROWTH] = [{ id: '999@lid', phoneNumber: jid(BUDI) }, { id: jid('6281000000000') }];
    langsung({ isi: 'Telat', tenggat: '2027-01-01' });
    langsung({ isi: 'Hari ini', tenggat: `${SENIN} 15:00` });
    langsung({ isi: 'Tanpa tenggat', untuk: { nomor: RANI, nama: 'Rani' } });
    langsung({ isi: 'Minggu depan', tenggat: '2027-01-11' });
    await jadwal.cek(wib(SENIN, '07:59'));
    assert.equal(ke(G.GROWTH).length, 0);
    await jadwal.cek(wib(SENIN, '08:00'));
    await jadwal.cek(wib(SENIN, '08:01'));
    assert.equal(ke(G.GROWTH).length, 1);
    assert.equal(ke(G.CANVASSING).length, 0);
    const { text, mentions } = ke(G.GROWTH)[0].isi;
    assert.match(text, /Tugas tim Growth\* · Senin, 4 Januari 2027/);
    assert.match(text, /\*Budi Santoso\* @999\n🔴 \*T\d+\* Telat \(telat[^\n]*dari Rani\)\n▫️ \*T\d+\* Hari ini \(jam 15:00/);
    assert.match(text, /\*Rani\*\n▫️ \*T\d+\* Tanpa tenggat/);
    assert.doesNotMatch(text, /Minggu depan/);
    assert.deepEqual(mentions, ['999@lid']);
  });

  it('akhir pekan libur; bot yang baru nyala siang tidak mengirim daftar pagi', async () => {
    langsung({ isi: 'x' });
    await jadwal.cek(wib('2027-01-02', '09:00'));
    await jadwal.cek(wib('2027-01-03', '18:00'));
    await jadwal.cek(wib(SENIN, '13:00'));
    assert.equal(ke(G.GROWTH).length, 0);
  });

  it('sore: selesai dan belum, termasuk yang selesai sejak rekap Jumat; tugas yang belum selesai muncul lagi besok', async () => {
    const a = langsung({ isi: 'Beres Sabtu' });
    T.perbarui(db, a.id, { status: 'SELESAI', selesai_at: '2027-01-02 10:00', catatan: 'sudah dikirim' });
    const b = langsung({ isi: 'Beres Kamis' });
    T.perbarui(db, b.id, { status: 'SELESAI', selesai_at: '2026-12-31 10:00' });
    langsung({ isi: 'Belum' });
    await jadwal.cek(wib(SENIN, '17:00'));
    const { text } = ke(G.GROWTH)[0].isi;
    assert.match(text, /Rekap tim Growth[\s\S]*Selesai 1 · ⏳ Belum 1/);
    assert.match(text, /✅ \*T\d+\* Beres Sabtu \([^\n]*sudah dikirim\)/);
    assert.doesNotMatch(text, /Beres Kamis/);
    S.kiriman = [];
    await jadwal.cek(wib('2027-01-05', '08:00'));
    assert.match(teksKe(G.GROWTH), /Belum/);
  });

  it('grup gagal dikirimi: dicoba lagi menit berikutnya', async () => {
    langsung({ isi: 'x' });
    S.gagalKe = G.GROWTH;
    await jadwal.cek(wib(SENIN, '08:00'));
    S.gagalKe = null;
    await jadwal.cek(wib(SENIN, '08:01'));
    assert.equal(ke(G.GROWTH).length, 1);
  });
});

describe('Tugas dari grup', () => {
  it('membalas daftar pagi: tugas ditandai selesai, basa-basi didiamkan', async () => {
    const t = langsung({ isi: 'Kunjungi toko' });
    await jadwal.cek(wib('2027-01-04', '08:00'));
    const daftar = ke(G.GROWTH)[0];
    S.kiriman = [];
    await chat({ dari: BUDI, grup: G.GROWTH, teks: 'mantap', balas: kutip(daftar) }, '[SELESAI]');
    assert.equal(ke(G.GROWTH).length, 0);
    await chat({ dari: BUDI, grup: G.GROWTH, teks: `T${t.id} selesai`, balas: kutip(daftar) }, [['selesaikan_tugas', { id: `T${t.id}` }]], '[SELESAI]');
    assert.match(teksKe(G.GROWTH), /selesai: Kunjungi toko/);
    assert.equal(tugas().status, 'SELESAI');
  });

  it('memberi tugas lewat tag; sebutan @LID jadi nama', async () => {
    S.lidKeNomor['999@lid'] = `${BUDI}:0@s.whatsapp.net`;
    await buat({ untuk: ['Budi Santoso'], tugas: 'Cek stok rak', tenggat: `${BESOK} 10:00` }, RANI, { grup: G.GROWTH, tag: true, sebut: ['999@lid'], teks: 'ingatin @999 cek stok rak besok jam 10' });
    assert.match(S.permintaan[0].messages.at(-1).content, /ingatin Budi Santoso cek stok rak/);
    assert.equal(tugas().untuk_nomor, BUDI);
    assert.match(teksKe(G.GROWTH), /Cek stok rak/);
  });

  it('tool tugas tidak ditawarkan di grup non-tim atau ke orang yang belum terdaftar; tugas tim lain tidak bocor', async () => {
    const ada = () => S.permintaan.at(-1).tools.some((t) => t.function.name === 'buat_tugas');
    await chat({ dari: RANI, grup: G.PO, tag: true, teks: 'x' }, 'x');
    assert.equal(ada(), false);
    await chat({ dari: '6284444444444', grup: G.GROWTH, tag: true, teks: 'x' }, 'x');
    assert.equal(ada(), false);
    const t = langsung({ isi: 'Rahasia growth', untuk: { nomor: BUDI, nama: 'Budi' } });
    aturPengguna(db, { nomor: BUDI, tambah_peran: ['SALES'] });
    await chat({ dari: BUDI, grup: G.CANVASSING, tag: true, teks: 'x' }, [['selesaikan_tugas', { id: `T${t.id}` }], ['daftar_tugas', {}]], 'x');
    assert.equal(tugas().status, 'BELUM');
    assert.doesNotMatch(JSON.stringify(S.permintaan.slice(-2)), /Rahasia/);
  });

  it('grup percobaan melayani kedua tim', async () => {
    process.env.GRUP_UJI = '88@g.us';
    langsung({ isi: 'Tugas growth' });
    langsung({ isi: 'Tugas canvassing', tim: 'CANVASSING', untuk: { nomor: FIKRI, nama: 'Fikri' } });
    await jadwal.cek(wib('2027-01-04', '08:00'));
    assert.equal(ke('88@g.us').length, 2);
    assert.equal(ke(G.GROWTH).length + ke(G.CANVASSING).length, 0);
  });
});
