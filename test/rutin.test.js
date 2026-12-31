// Jadwal canvassing: pesan berulang ke grup, dibuat dan diubah lewat chat (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, OWNER, db, index, chat, kutip, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../komunikasi/atur-jadwal');
const rutin = require('../komunikasi/rutin');
const { hariIniWIB, geserHari } = require('../utils');

const jadwal = index._komunikasi.jadwal;
const wib = (tgl, jam) => new Date(`${tgl}T${jam}:00+07:00`);
let SENIN = geserHari(hariIniWIB(), 3);
while (new Date(`${SENIN}T00:00:00Z`).getUTCDay() !== 1) SENIN = geserHari(SENIN, 1);
const [SELASA, SABTU, MINGGU, SENIN2] = [1, 5, 6, 7].map((n) => geserHari(SENIN, n));

const RUTE = 'Rute hari ini: Bekasi Barat. Jangan lupa foto rak ya.';
const atur = (args, lain = {}) => chat({ dari: ADMIN, teks: 'atur jadwal canvassing', ...lain }, [['atur_jadwal_canvassing', args]], '[SELESAI]');
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const prompt = () => S.permintaan.at(-1).messages[0].content;
const punyaTool = () => S.permintaan.at(-1).tools.some((t) => t.function.name === 'atur_jadwal_canvassing');
const semua = () => db.prepare('SELECT * FROM pesan_rutin ORDER BY id').all();
const kode = () => `J-${semua().at(-1).id}`;
/** Isi yang terkirim ke grup Canvassing pada jam-jam itu, tanpa daftar tugas. */
async function terkirim(tgl, ...pukul) {
  const awal = ke(G.CANVASSING).length;
  for (const p of pukul) await jadwal.cek(wib(tgl, p));
  return ke(G.CANVASSING).slice(awal).map((k) => k.isi.text).filter((x) => !/Tugas/i.test(x));
}

beforeEach(siapkan);
after(bereskan);

describe('Membuat dan mengubah', () => {
  it('operator: langsung berlaku, terkirim sekali di hari dan jamnya, dan daftarnya terlihat model', async () => {
    await atur({ isi: RUTE, hari: ['SENIN', 'KAMIS'], jam: '8:00' });
    assert.match(teksKe(ADMIN), /Jadwal canvassing dibuat: \*J-\d+\* · tiap Senin dan Kamis jam 08:00\nKirim berikutnya: (Senin|Kamis), /);
    assert.ok(teksKe(ADMIN).includes(RUTE));
    assert.deepEqual(await terkirim(SENIN, '07:59'), []);
    assert.deepEqual(await terkirim(SENIN, '08:00', '08:01', '09:00'), [RUTE]);
    assert.deepEqual(await terkirim(SELASA, '08:00'), []);
    assert.deepEqual(await terkirim(SENIN2, '08:00'), [RUTE]);
    await chat({ dari: ADMIN, teks: 'jadwal canvassing apa aja?' }, 'Ini.');
    assert.match(prompt(), /JADWAL CANVASSING[\s\S]*J-\d+ · tiap Senin dan Kamis jam 08:00 · berikutnya .* · dibuat Megan · isi: Rute hari ini/);
  });

  it('tim canvassing bisa mengubah buatan operator; yang tidak disebut tetap', async () => {
    await atur({ isi: RUTE, hari: ['SENIN'], jam: '08:00' });
    await atur({ id: kode(), hari: ['SELASA'], jam: '09:30' }, { dari: FIKRI });
    const [r, lain] = semua();
    assert.deepEqual([r.isi, r.hari, r.jam, r.dibuat_nama, r.diubah_nama, lain], [RUTE, '2', '09:30', 'Megan', 'Fikri', undefined]);
    assert.match(teksKe(FIKRI), /Jadwal canvassing diubah: \*J-\d+\* · tiap Selasa jam 09:30/);
    assert.deepEqual(await terkirim(SENIN, '08:00', '09:30'), []);
    assert.deepEqual(await terkirim(SELASA, '09:30'), [RUTE]);
  });

  it('berhenti dulu, jalan lagi, lalu dihapus', async () => {
    await atur({ isi: RUTE, hari: ['SENIN'], jam: '08:00' });
    await atur({ id: kode(), aktif: false });
    assert.match(teksKe(ADMIN), /Sedang berhenti/);
    assert.deepEqual(await terkirim(SENIN, '08:00'), []);
    await atur({ id: kode(), aktif: true });
    assert.deepEqual(await terkirim(SENIN2, '08:00'), [RUTE]);
    await chat({ dari: FIKRI, teks: 'hapus jadwalnya' }, [['hapus_jadwal_canvassing', { id: kode() }]], '[SELESAI]');
    assert.equal(semua().length, 0);
    assert.match(teksKe(FIKRI), /dihapus\.\nIsinya tadi: Rute hari ini/);
    await atur({ id: 'J-99', jam: '10:00' });
    assert.match(hasilTool(), /J-99 tidak ada\. Yang ada: belum ada/);
  });

  it('di grup Canvassing kalau di-tag; divisi lain dan grup lain tidak bisa', async () => {
    await atur({ isi: RUTE, hari: ['SENIN'], jam: '08:00' }, { dari: FIKRI, grup: G.CANVASSING, tag: true });
    assert.equal(semua().length, 1);
    assert.match(teksKe(G.CANVASSING), /Jadwal canvassing dibuat/);
    for (const p of [{ dari: SUGENG }, { dari: ADMIN, grup: G.GROWTH, tag: true }]) {
      await chat({ teks: 'tiap senin ingetin tim canvassing', ...p }, 'Oke.');
      assert.ok(!punyaTool());
    }
    await atur({ isi: 'x', hari: ['SENIN'], jam: '08:00' }, { dari: SUGENG });
    assert.equal(semua().length, 1);
    assert.match(hasilTool(), /tidak dikenali/);
  });

  it('yang kurang jelas ditolak tanpa mengubah apa pun', async () => {
    const kasus = [
      [{ hari: ['SENIN'], jam: '08:00' }, /Isi pesannya belum ada/],
      [{ isi: RUTE, jam: '08:00' }, /Harinya belum disebut/],
      [{ isi: RUTE, hari: ['SENIN'] }, /Jamnya belum disebut/],
      [{ isi: RUTE, hari: ['SENIN'], jam: '25:00' }, /Jamnya tidak terbaca/],
      [{ isi: RUTE, hari: ['SENEN'], jam: '08:00' }, /Hari tidak dikenal/],
      [{ isi: RUTE, tanggal: [32], jam: '08:00' }, /1 sampai 31/],
      [{ isi: RUTE, hari: ['SENIN'], tanggal: [1], jam: '08:00' }, /jangan dua-duanya/],
      [{ isi: RUTE, hari: ['SENIN'], jam: '08:00', sampai: geserHari(hariIniWIB(), -1) }, /sudah lewat/],
      [{ isi: RUTE, hari: ['SENIN'], jam: '08:00', mulai: SENIN2, sampai: SENIN }, /sebelum kiriman pertamanya/],
    ];
    for (const [args, pola] of kasus) {
      await atur(args);
      assert.match(hasilTool(), pola);
    }
    assert.equal(semua().length, 0);
  });
});

describe('Kapan terkirim', () => {
  const baru = (a, pada = wib(geserHari(SENIN, -1), '12:00')) => {
    const { r, error } = rutin.susun({ isi: RUTE, jam: '08:00', ...a }, null, pada);
    assert.equal(error, undefined);
    return { r: { ...r, id: Number(db.prepare('INSERT INTO pesan_rutin (isi, hari, tanggal, jam, mulai, sampai, aktif) VALUES (?, ?, ?, ?, ?, ?, ?)').run(r.isi, r.hari, r.tanggal, r.jam, r.mulai, r.sampai, r.aktif).lastInsertRowid) }, pada };
  };

  it('jam yang hari ini sudah lewat tidak langsung dikirim; yang belum tetap jalan hari ini', async () => {
    const lewat = baru({ hari: ['SENIN'] }, wib(SENIN, '08:30'));
    assert.equal(rutin.berikutnya(db, lewat.r, lewat.pada), SENIN2);
    assert.deepEqual(await terkirim(SENIN, '08:31'), []);
    const nanti = baru({ hari: ['SENIN'], jam: '10:00' }, wib(SENIN, '08:30'));
    assert.equal(rutin.berikutnya(db, nanti.r, nanti.pada), SENIN);
    assert.deepEqual(await terkirim(SENIN, '10:00'), [RUTE]);
  });

  it('bot telat nyala: sampai 3 jam masih disusulkan, lebih dari itu dilewati', async () => {
    baru({ hari: ['SENIN'] });
    assert.deepEqual(await terkirim(SENIN, '11:01'), []);
    assert.deepEqual(await terkirim(SENIN2, '10:59'), [RUTE]);
  });

  it('gagal terkirim: dicoba lagi menit berikutnya, tidak dobel', async () => {
    baru({ hari: ['SENIN'] });
    S.gagalKe = G.CANVASSING;
    assert.deepEqual(await terkirim(SENIN, '08:00'), []);
    S.gagalKe = null;
    assert.deepEqual(await terkirim(SENIN, '08:01', '08:02'), [RUTE]);
  });

  it('tiap bulan: tanggal 31 jatuh di hari terakhir bulan yang pendek; berhenti setelah tanggal terakhirnya', () => {
    const { r } = baru({ tanggal: [31], sampai: '2027-05-01' }, wib('2027-02-01', '09:00'));
    assert.equal(rutin.berikutnya(db, r, wib('2027-02-01', '09:00')), '2027-02-28'); // Minggu, dan memang diminta
    assert.equal(rutin.berikutnya(db, r, wib('2027-04-01', '09:00')), '2027-04-30');
    assert.equal(rutin.berikutnya(db, r, wib('2027-04-30', '09:00')), null);
    assert.equal(rutin.tampilKapan(r), 'tiap tanggal 31 jam 08:00 sampai Sabtu, 1 Mei 2027');
  });

  it('libur dari owner berlaku juga di sini, termasuk akhir pekan di tengahnya, dan tidak menyusul saat dinyalakan', async () => {
    baru({ hari: ['SENIN', 'SELASA', 'SABTU', 'MINGGU'] });
    A.stop(db, { kunci: ['RUTIN'], dari: SENIN, sampai: SENIN });
    assert.deepEqual(await terkirim(SENIN, '08:00'), []);
    A.nyalakan(db, { kunci: ['RUTIN'], dari: SENIN, sampai: SENIN }, wib(SENIN, '09:00'));
    assert.deepEqual(await terkirim(SENIN, '09:01'), []);
    assert.deepEqual(await terkirim(SELASA, '08:00'), [RUTE]);
    assert.deepEqual(await terkirim(SABTU, '08:00'), [RUTE], 'akhir pekan biasa tetap dikirim kalau diminta');
    A.stop(db, { kunci: ['RUTIN'], dari: geserHari(SENIN, 4), sampai: SENIN2 });
    assert.deepEqual(await terkirim(MINGGU, '08:00'), [], 'di tengah libur panjang');
  });

  it('owner: jadwalnya kelihatan di kartu pesan otomatis, dan jamnya tidak bisa diubah dari situ', async () => {
    assert.doesNotMatch(A.kartuJadwal(db), /canvassing di grup/i);
    baru({ hari: ['SENIN'] });
    assert.match(A.kartuJadwal(db), /• Jadwal canvassing di grup: jalan \(1 jadwal\)/);
    await chat({ dari: OWNER, teks: 'jadwal canvassing jam 9' }, [['ubah_jam_pesan', { pesan: ['RUTIN'], jam: '09:00', sampai: 'SETERUSNYA' }]], '[SELESAI]');
    assert.match(hasilTool(), /pakai atur_jadwal_canvassing/);
    await chat({ dari: OWNER, teks: 'stop dulu semua sampai dikabari' }, [['stop_pesan_otomatis', { sampai: 'SETERUSNYA' }]], '[SELESAI]');
    assert.match(A.kartuJadwal(db), /• Jadwal canvassing di grup: mati/);
    assert.deepEqual(await terkirim(SENIN, '08:00'), []);
  });

  it('pesannya di grup bisa dihapus dengan membalas "hapus"', async () => {
    baru({ hari: ['SENIN'] });
    await terkirim(SENIN, '08:00');
    const pesan = ke(G.CANVASSING).at(-1);
    await chat({ dari: ADMIN, grup: G.CANVASSING, teks: 'hapus', balas: kutip(pesan) });
    assert.equal(ke(G.CANVASSING).at(-1).isi.delete?.id, pesan.id);
  });
});
