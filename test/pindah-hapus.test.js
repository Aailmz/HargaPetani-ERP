// Tugas yang tercatat di tim yang keliru: dipindah dan rekapnya dibetulkan. Menghapus pesan bot di grup (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, OWNER, jid, db, index, aturPengguna, kutip, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../komunikasi/tugas');
const lapLib = require('../komunikasi/laporan');
const { hariIniWIB, geserHari } = require('../utils');

const RANI = '6285555555555';
const MIRZA = '6286666666666'; // anggota dua tim
const jadwal = index._komunikasi.jadwal;
const wib = (tgl, jam) => new Date(`${tgl}T${jam}:00+07:00`);
let SENIN = geserHari(hariIniWIB(), 3);
while (new Date(`${SENIN}T00:00:00Z`).getUTCDay() !== 1) SENIN = geserHari(SENIN, 1);
const SELASA = geserHari(SENIN, 1);
const BESOK = geserHari(hariIniWIB(), 1);

const mirza = { nomor: MIRZA, nama: 'Mirza' };
const fikri = { nomor: FIKRI, nama: 'Fikri' };
const langsung = (t) => T.buatTugas(db, { dari: mirza, untuk: mirza, tim: 'CANVASSING', isi: 'x', tenggat: SENIN, ...t });
const beres = (t) => T.perbarui(db, t.id, { status: 'SELESAI', selesai_at: `${SENIN} 15:00` });
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const alat = () => S.permintaan.at(-1).tools.map((t) => t.function.name);
const pindah = (tugas, tim = 'GROWTH', dari = MIRZA) => chat({ dari, teks: 'salah grup' }, [['pindah_tim', { id: tugas.map(T.formatId), tim }]], '[SELESAI]');
const dihapus = (grup) => ke(grup).filter((k) => k.isi.delete).map((k) => k.isi.delete.id);
const rekap = (grup) => ke(grup).filter((k) => /Rekap/.test(k.isi.text || ''));

beforeEach(() => {
  siapkan();
  aturPengguna(db, { nomor: RANI, nama: 'Rani', tambah_peran: ['GROWTH'] });
  aturPengguna(db, { nomor: MIRZA, nama: 'Mirza', tambah_peran: ['SALES', 'GROWTH', 'OPERATOR'] });
});
after(bereskan);

describe('Pindah tim', () => {
  it('tugas selesai yang telanjur masuk rekap grup lain: kedua rekap dikirim ulang dengan benar, yang salah dihapus', async () => {
    const [a, b] = [beres(langsung({ isi: 'Riset konten' })), beres(langsung({ isi: 'Edit video' }))];
    langsung({ isi: 'Kunjungi toko', untuk: fikri });
    langsung({ isi: 'Cetak brosur', tim: 'GROWTH', untuk: { nomor: RANI, nama: 'Rani' } });
    await jadwal.cek(wib(SENIN, '17:00'));
    const [salah] = rekap(G.CANVASSING);
    const [lama] = rekap(G.GROWTH);
    assert.match(salah.isi.text, /Riset konten/);
    S.kiriman = [];

    await pindah([a, b]);
    for (const t of [a, b]) assert.deepEqual([T.getTugas(db, t.id).tim, T.getTugas(db, t.id).status], ['GROWTH', 'SELESAI']);
    assert.equal(rekap(G.CANVASSING).length, 1);
    assert.match(teksKe(G.CANVASSING), /Kunjungi toko/);
    assert.doesNotMatch(teksKe(G.CANVASSING), /Riset konten|Edit video/);
    assert.equal(rekap(G.GROWTH).length, 1);
    assert.match(teksKe(G.GROWTH), /Selesai 2 · 🔴 Belum 1[\s\S]*\*Mirza\*[\s\S]*Riset konten[\s\S]*Edit video[\s\S]*\*Rani\*[\s\S]*Cetak brosur/); // Mirza = TIM.GROWTH.teratas
    assert.deepEqual([dihapus(G.CANVASSING), dihapus(G.GROWTH)], [[salah.id], [lama.id]]);
    // yang baru terkirim dulu, baru yang lama dihapus
    assert.ok(ke(G.GROWTH)[0].isi.text && ke(G.GROWTH)[1].isi.delete);
    assert.match(teksKe(MIRZA), /2 tugas pindah ke tim Growth[\s\S]*Riset konten[\s\S]*grup Canvassing sudah kukirim ulang\. Yang lama sudah kuhapus\.[\s\S]*grup Growth sudah kukirim ulang\. Yang lama sudah kuhapus\./);

    // dipindah balik: yang diganti adalah kiriman ulangnya, bukan yang sudah terhapus
    const ulang = rekap(G.GROWTH)[0];
    await pindah([a], 'CANVASSING');
    assert.deepEqual(dihapus(G.GROWTH), [lama.id, ulang.id]);
  });

  it('rekap lama jadi kosong: cukup dihapus; rekapnya belum jalan: tidak ada yang dikirim ke grup', async () => {
    const a = beres(langsung({ isi: 'Riset konten' }));
    await jadwal.cek(wib(SENIN, '17:00'));
    S.kiriman = [];
    await pindah([a]);
    assert.equal(rekap(G.CANVASSING).length, 0);
    assert.equal(dihapus(G.CANVASSING).length, 1);
    assert.equal(rekap(G.GROWTH).length, 1);
    assert.match(teksKe(MIRZA), /grup Canvassing sekarang kosong/);
    assert.match(teksKe(MIRZA), /grup Growth sudah kukirim ulang\.$/); // sebelumnya memang belum ada, jadi tidak disuruh menghapus

    S.kiriman = [];
    await pindah([langsung({ isi: 'Baru', tenggat: SELASA })]);
    assert.equal(ke(G.CANVASSING).length + ke(G.GROWTH).length, 0);
    assert.match(teksKe(MIRZA), /Tugas pindah ke tim Growth/);
  });

  it('rekap dari sebelum pesan grup dicatat: tetap dikirim ulang, yang lama dihapus dengan membalasnya', async () => {
    const a = beres(langsung({ isi: 'Riset konten' }));
    await jadwal.cek(wib(SENIN, '17:00'));
    const [salah] = rekap(G.CANVASSING);
    db.prepare('DELETE FROM pesan_grup').run();
    await pindah([a]);
    assert.equal(rekap(G.GROWTH).length, 1);
    assert.match(teksKe(MIRZA), /Canvassing sekarang kosong[^\n]*balas \(reply\) pesannya di grup dengan "hapus"/);
    assert.equal(dihapus(G.CANVASSING).length, 0);
    await chat({ dari: MIRZA, grup: G.CANVASSING, teks: 'hapus', balas: kutip(salah) });
    assert.deepEqual(dihapus(G.CANVASSING), [salah.id]);
  });

  it('kirim ulang gagal: rekap lama tidak dihapus, tugasnya tetap pindah, dan bisa diulang', async () => {
    const a = beres(langsung({ isi: 'Riset konten' }));
    langsung({ isi: 'Cetak brosur', tim: 'GROWTH' });
    await jadwal.cek(wib(SENIN, '17:00'));
    S.gagalKe = G.GROWTH;
    await pindah([a]);
    assert.equal(T.getTugas(db, a.id).tim, 'GROWTH');
    assert.equal(dihapus(G.GROWTH).length, 0);
    assert.match(teksKe(MIRZA), /grup Growth gagal dikirim ulang/);
    S.gagalKe = null;
    await chat({ dari: MIRZA, teks: 'kirim ulang rekapnya' }, [['kirim_ulang_rekap', { tim: ['GROWTH'] }]], '[SELESAI]');
    assert.match(rekap(G.GROWTH).at(-1).isi.text, /Riset konten/);
    assert.equal(dihapus(G.GROWTH).length, 1);
  });

  it('rekap yang sudah dihapus orang tidak dimunculkan lagi di grup lamanya', async () => {
    const a = beres(langsung({ isi: 'Riset konten' }));
    langsung({ isi: 'Kunjungi toko', untuk: fikri });
    await jadwal.cek(wib(SENIN, '17:00'));
    await chat({ dari: MIRZA, grup: G.CANVASSING, teks: 'hapus ini dong', balas: kutip(rekap(G.CANVASSING)[0]) });
    S.kiriman = [];
    await pindah([a]);
    assert.equal(ke(G.CANVASSING).length, 0);
    assert.equal(rekap(G.GROWTH).length, 1);
  });

  it('yang tidak boleh: ke tim yang bukan timnya, orang yang bukan anggota tim tujuan, tugas batal, atau sudah di sana', async () => {
    const a = langsung({ isi: 'Kunjungi toko', untuk: fikri });
    await pindah([a]);
    assert.match(hasilTool(), /Fikri belum terdaftar di tim Growth/);
    const b = langsung({ tim: 'GROWTH', dari: { nomor: RANI, nama: 'Rani' } });
    await pindah([b], 'CANVASSING', RANI);
    assert.match(hasilTool(), /bukan anggota tim Canvassing/);
    await pindah([b]);
    assert.match(hasilTool(), /memang sudah di tim Growth/);
    await pindah([T.perbarui(db, langsung({}).id, { status: 'BATAL' })]);
    assert.match(hasilTool(), /sudah dibatalkan/);
    assert.deepEqual([T.getTugas(db, a.id).tim, T.getTugas(db, b.id).tim], ['CANVASSING', 'GROWTH']);
  });

  it('anggota dua tim: tugas baru ikut tim tugas terakhirnya, dan timnya ditulis di kabarnya', async () => {
    const buat = () => chat({ dari: MIRZA, teks: 'ingatin aku' }, [['buat_tugas', { untuk: ['SAYA'], tugas: 'Riset konten', tenggat: BESOK }]], '[SELESAI]');
    const terakhir = () => db.prepare('SELECT * FROM tugas ORDER BY id DESC LIMIT 1').get();
    await buat();
    assert.equal(terakhir().tim, 'CANVASSING');
    assert.match(teksKe(MIRZA), /Kamu \(tim Canvassing\): /);
    await pindah([terakhir()]);
    await buat();
    assert.equal(terakhir().tim, 'GROWTH');
    // anggota satu tim tidak perlu diberi tahu timnya
    await chat({ dari: RANI, teks: 'ingatin aku' }, [['buat_tugas', { untuk: ['SAYA'], tugas: 'y', tenggat: BESOK }]], '[SELESAI]');
    assert.doesNotMatch(teksKe(RANI), /\(tim/);
  });
});

describe('Kirim ulang rekap', () => {
  it('rekap kemarin: tanggal aslinya, tanpa laporan yang masuk sesudahnya', async () => {
    langsung({ isi: 'Kunjungi toko', untuk: fikri });
    await jadwal.cek(wib(SENIN, '17:00'));
    const lap = lapLib.buatLaporan(db, { jenis: 'CANVASSING', judul: 'Kunjungan', isi: 'x', teksAsli: 'x', pertanyaan: [], pengirim: fikri });
    db.prepare("UPDATE laporan SET status = 'TERKIRIM', dikirim_at = ? WHERE id = ?").run(`${SELASA} 01:00:00`, lap.id);
    await jadwal.cek(wib(SELASA, '08:00'));
    S.kiriman = [];
    await chat({ dari: ADMIN, teks: 'kirim ulang rekap sore canvassing' }, [['kirim_ulang_rekap', { tim: ['CANVASSING'], rekap: 'SORE' }]], '[SELESAI]');
    const [r] = rekap(G.CANVASSING);
    const judul = new Date(`${SENIN}T00:00:00Z`).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    assert.ok(r.isi.text.includes(judul));
    assert.doesNotMatch(r.isi.text, /Laporan masuk/);
    await chat({ dari: ADMIN, teks: 'growth juga' }, [['kirim_ulang_rekap', { tim: ['GROWTH'], rekap: 'SORE' }]], 'Belum ada.');
  });

  it('dengan men-tag bot di grup: cuma tim grup itu, cuma operator, dan tidak ditawarkan di grup non-tim', async () => {
    langsung({ isi: 'Kunjungi toko', untuk: fikri });
    langsung({ isi: 'Cetak brosur', tim: 'GROWTH' });
    await jadwal.cek(wib(SENIN, '17:00'));
    const [lama] = rekap(G.CANVASSING);
    const suruh = (dari, grup, tim, ...lain) => chat({ dari, grup, tag: true, teks: 'kirim ulang rekapnya' }, [['kirim_ulang_rekap', { tim: [tim] }]], ...lain);
    await suruh(ADMIN, G.CANVASSING, 'CANVASSING', '[SELESAI]');
    assert.equal(rekap(G.CANVASSING).filter((k) => /Kunjungi toko/.test(k.isi.text)).length, 2);
    assert.deepEqual(dihapus(G.CANVASSING), [lama.id]);
    await suruh(ADMIN, G.CANVASSING, 'GROWTH', 'Lewat chat pribadi ya.');
    assert.match(hasilTool(), /cuma bisa mengirim ulang rekap tim grup ini/);
    for (const [dari, grup] of [[FIKRI, G.CANVASSING], [ADMIN, G.PO]]) {
      await chat({ dari, grup, tag: true, teks: 'kirim ulang' }, 'Tidak bisa.');
      assert.equal(alat().includes('kirim_ulang_rekap'), false);
    }
    assert.equal(rekap(G.GROWTH).length, 1);
  });

  it('belum pernah ada rekap: dibilang apa adanya', async () => {
    await chat({ dari: ADMIN, teks: 'kirim ulang' }, [['kirim_ulang_rekap', { tim: ['GROWTH'] }]], 'Belum ada.');
    assert.match(hasilTool(), /Tidak ada rekap tim Growth/);
    assert.equal(ke(G.GROWTH).length, 0);
  });
});

describe('Hapus pesan bot di grup', () => {
  const lapor = async () => {
    await chat({ dari: FIKRI, teks: 'po' }, [['siapkan_laporan', { jenis: 'PO', judul: 'PO Toko Maju', isi: 'x', pertanyaan: [] }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'ok' });
    return ke(G.PO).at(-1);
  };
  const status = () => db.prepare('SELECT status FROM laporan ORDER BY id DESC LIMIT 1').get().status;

  it('operator membalas "hapus": langsung hilang tanpa model; orang lain tidak bisa', async () => {
    langsung({ isi: 'Kunjungi toko', untuk: fikri });
    await jadwal.cek(wib(SENIN, '17:00'));
    const [r] = rekap(G.CANVASSING);
    await chat({ dari: FIKRI, grup: G.CANVASSING, teks: 'hapus', balas: kutip(r) }, 'Cuma operator yang bisa.');
    assert.equal(alat().includes('hapus_pesan'), false);
    assert.equal(dihapus(G.CANVASSING).length, 0);
    S.permintaan = [];
    await chat({ dari: ADMIN, grup: G.CANVASSING, teks: 'hapus', balas: kutip(r) });
    assert.equal(S.permintaan.length, 0);
    assert.deepEqual(dihapus(G.CANVASSING), [r.id]);
    // pesan orang lain tidak dianggap pesan bot
    await chat({ dari: ADMIN, grup: G.CANVASSING, teks: 'hapus', balas: kutip({ id: 'WA-ORANG', teks: 'halo' }, jid(FIKRI)) });
    assert.equal(dihapus(G.CANVASSING).length, 1);
  });

  it('laporan yang dihapus lewat balasan juga tercatat ditarik; "hapus" dari orang lain tetap balasan biasa', async () => {
    const l = await lapor();
    await chat({ dari: SUGENG, grup: G.PO, teks: 'hapus', balas: kutip(l) });
    assert.equal(status(), 'TERKIRIM');
    assert.match(teksKe(FIKRI), /Balasan di grup PO[\s\S]*Sugeng:\* hapus/);
    await chat({ dari: FIKRI, grup: G.PO, teks: 'hapus ya', balas: kutip(l) });
    assert.equal(status(), 'DITARIK');
    assert.deepEqual(dihapus(G.PO), [l.id]);
    // balasan yang kebetulan diawali kata hapus tetap diteruskan
    const m = await lapor();
    await chat({ dari: ADMIN, grup: G.PO, teks: 'hapus lemon madunya, ganti pure lemon', balas: kutip(m) });
    assert.equal(status(), 'TERKIRIM');
  });

  it('lewat chat pribadi: dicari dulu, lalu dihapus dengan nomornya', async () => {
    await chat({ dari: RANI, grup: G.GROWTH, tag: true, teks: 'halo' }, 'Halo juga Rani');
    const m = ke(G.GROWTH)[0];
    await chat({ dari: OWNER, teks: 'hapus jawabanmu tadi di growth' }, [['cari_pesan_grup', { grup: 'GROWTH', kata_kunci: 'Halo' }]], 'Yang ini?');
    const nomor = Number(JSON.parse(hasilTool()).hasil[0].match(/^(\d+) · grup Growth · .*Halo juga Rani/)[1]);
    await chat({ dari: OWNER, teks: 'iya' }, [['hapus_pesan', { nomor: [nomor] }]], '[SELESAI]');
    assert.deepEqual(dihapus(G.GROWTH), [m.id]);
    assert.match(teksKe(OWNER), /sudah kuhapus dari grup/);
    await chat({ dari: OWNER, teks: 'lagi' }, [['hapus_pesan', { nomor: [nomor] }], ['cari_pesan_grup', { grup: 'GROWTH' }]], 'Sudah.');
    assert.match(hasilTool(), /"hasil":\[\]/);
    assert.equal(dihapus(G.GROWTH).length, 1);
  });

  it('pesan grup yang dibalas secara pribadi; lewat 48 jam dan pesan pribadi ditolak', async () => {
    await chat({ dari: RANI, grup: G.GROWTH, tag: true, teks: 'halo' }, 'Halo Rani');
    const m = ke(G.GROWTH)[0];
    db.prepare("UPDATE pesan_grup SET created_at = datetime('now', '-3 days')").run();
    const minta = (balas) => chat({ dari: ADMIN, teks: 'tolong hapus yang ini, salah', balas }, [['hapus_pesan', {}]], 'ok');
    await minta(kutip(m));
    assert.match(hasilTool(), /lebih dari 48 jam/);
    db.prepare("UPDATE pesan_grup SET created_at = datetime('now')").run();
    await minta(kutip(m));
    assert.deepEqual(dihapus(G.GROWTH), [m.id]);
    await minta(kutip(ke(ADMIN)[0]));
    assert.match(hasilTool(), /Belum jelas pesan yang mana/);
  });

  it('alatnya hanya untuk operator, dan isi chat pribadi tidak ikut tercatat', async () => {
    await chat({ dari: FIKRI, teks: 'halo' }, 'Halo');
    assert.equal(alat().some((n) => ['hapus_pesan', 'cari_pesan_grup', 'kirim_ulang_rekap'].includes(n)), false);
    await chat({ dari: ADMIN, teks: 'halo' }, 'Halo');
    assert.equal(['hapus_pesan', 'cari_pesan_grup', 'kirim_ulang_rekap'].every((n) => alat().includes(n)), true);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM pesan_grup').get().n, 0);
  });
});
