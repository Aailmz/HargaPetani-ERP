// Tugas di mode komunikasi, dari ujung ke ujung (lihat bantu-wa.js).
const { S, DIR, G, FIKRI, SUGENG, ADMIN, OWNER, jid, db, index, aturPengguna, dokumen, kutip, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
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
  it('orangnya langsung ditanya soal tenggat, lalu diingatkan sekali 1 jam sebelumnya', async () => {
    await buat({ untuk: ['Budi'], tugas: 'Kirim laporan', tenggat: `${BESOK} 10:00` });
    assert.match(teksKe(BUDI), /Tugas baru[\s\S]*Kirim laporan[\s\S]*Dari: Rani\nTenggat: .* jam 10:00[\s\S]*Setuju dengan tenggat ini/);
    assert.match(teksKe(RANI), /Kirim laporan[\s\S]*Budi Santoso: sudah kutanya, menunggu dia setuju/);
    S.kiriman = [];
    await chat({ dari: BUDI, teks: 'oke siap' });
    assert.match(teksKe(BUDI), /disepakati[\s\S]*kuingatkan .* jam 09:00/);

    S.kiriman = [];
    const pengingat = () => ke(BUDI).map((k) => k.isi.text).filter((x) => x.startsWith('⏰'));
    await jadwal.cek(wib(BESOK, '08:59'));
    assert.equal(pengingat().length, 0);
    await jadwal.cek(wib(BESOK, '09:00'));
    await jadwal.cek(wib(BESOK, '09:01'));
    assert.equal(pengingat().length, 1);
    assert.match(pengingat()[0], /Pengingat[\s\S]*Kirim laporan[\s\S]*Dari: Rani[\s\S]*Balas \*selesai\*/);
  });

  it('kode internal [SELESAI] tidak pernah terkirim, apa pun cara model menulisnya', async () => {
    for (const kode of ['[ SELESAI ]', '*[Selesai]*', '[SELESAI].']) await chat({ dari: RANI, teks: 'x' }, [['buat_tugas', { untuk: ['Budi'], tugas: 'x', tenggat: BESOK }]], kode);
    assert.doesNotMatch(teksKe(RANI), /\[\s*selesai/i);
    assert.doesNotMatch(teksKe(RANI), /\*\*|\n\.$/);
  });

  it('tenggat wajib: tanpa tenggat tidak ada yang tercatat atau terkirim', async () => {
    for (const lain of [{}, { grup: G.GROWTH, tag: true }]) {
      await chat({ dari: RANI, teks: 'suruh budi rapikan rak', ...lain }, [['buat_tugas', { untuk: ['Budi'], tugas: 'Rapikan rak' }]], 'Kapan?');
      assert.match(hasilTool(), /Tenggatnya wajib/);
      assert.equal(/reply/.test(hasilTool()), !!lain.grup);
    }
    assert.equal(tugas(), undefined);
    assert.equal(ke(BUDI).length, 0);
  });

  it('tenggat tanpa jam: diingatkan jam 08:00 hari itu; "selesai" langsung mengabari pemberi tugas tanpa model', async () => {
    await buat({ untuk: ['budi'], tugas: 'Rapikan rak', tenggat: BESOK });
    assert.equal(tugas().ingatkan_at, `${BESOK} 08:00`);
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
    await buat({ untuk: ['Fikri'], tugas: 'x', tenggat: BESOK });
    assert.equal(tugas(), undefined);
    assert.equal(ke(FIKRI).length, 0);

    await buat({ untuk: ['Sugeng'], tugas: 'Cek mesin', tenggat: BESOK }, ADMIN);
    assert.equal(tugas().tim, null);
    assert.match(teksKe(SUGENG), /Cek mesin[\s\S]*Dari: Megan/);

    aturPengguna(db, { nomor: '6287777777777', nama: 'Budi Hartono', tambah_peran: ['GROWTH'] });
    await chat({ dari: RANI, teks: 'ingatin budi' }, [['buat_tugas', { untuk: ['Budi'], tugas: 'y', tenggat: BESOK }]], 'Budi yang mana?');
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
    assert.equal(tugas().persetujuan, 'SETUJU');
    assert.equal(tugas().ingatkan_at, `${BESOK} 17:00`);
    await jadwal.cek(wib('2027-01-04', '08:00')); // Senin
    assert.equal(ke(G.GROWTH).length, 0);
    assert.match(teksKe(RANI), /Pengingat[\s\S]*Jemput anak/);
    assert.doesNotMatch(teksKe(RANI), /Tugasmu hari ini/);
    await chat({ dari: ADMIN, teks: 'lihat' }, [['daftar_tugas', { lingkup: 'TIM' }]], 'kosong');
    assert.doesNotMatch(hasilTool(), /Jemput/);
  });

  it('gagal menghubungi berkali-kali: pemberi tugas diberi tahu, lalu berhenti mencoba', async () => {
    await buat({ untuk: ['Budi'], tugas: 'Kirim laporan', tenggat: `${BESOK} 10:00` });
    S.gagalKe = jid(BUDI);
    for (let i = 0; i < 8; i++) await jadwal.cek(wib(BESOK, `09:0${i}`));
    assert.equal(tugas().gagal_ingat, 5);
    assert.equal(teksKe(RANI).match(/gagal mengingatkan Budi Santoso/g).length, 1);
  });
});

describe('Persetujuan tenggat', () => {
  const LUSA = geserHari(BESOK, 1);
  const id = () => `T${tugas().id}`;
  const jawab = (dari, args, lain = {}) => chat({ dari, teks: 'jawab', ...lain }, [['jawab_tenggat', { id: id(), ...args }]], '[SELESAI]');
  beforeEach(() => buat({ untuk: ['Budi'], tugas: 'Kirim laporan', tenggat: BESOK }));

  it('"setuju" tanpa model, dan pemberi tugas dikabari', async () => {
    S.permintaan = [];
    await chat({ dari: BUDI, teks: 'setuju kak' });
    assert.equal(S.permintaan.length, 0);
    assert.equal(tugas().persetujuan, 'SETUJU');
    assert.match(ke(RANI).at(-1).isi.text, /Tenggat disetujui[\s\S]*Kirim laporan[\s\S]*Budi Santoso setuju selesai/);
  });

  it('minta tenggat lain: baru berlaku setelah pemberi tugas setuju', async () => {
    await jawab(BUDI, { setuju: false, usul_tenggat: `${LUSA} 15:00`, alasan: 'Besok masih di luar kota' });
    assert.equal(tugas().tenggat, BESOK);
    assert.match(ke(RANI).at(-1).isi.text, /Minta tenggat lain[\s\S]*Usulan Budi Santoso: \*.* jam 15:00[\s\S]*luar kota[\s\S]*Balas \*setuju\*/);
    // yang ditugasi tidak bisa menyetujui usulannya sendiri lewat "ok"
    await chat({ dari: BUDI, teks: 'ok' }, 'Sip.');
    assert.equal(tugas().persetujuan, 'NEGO');

    await chat({ dari: RANI, teks: 'oke boleh' });
    assert.equal(tugas().tenggat, `${LUSA} 15:00`);
    assert.equal(tugas().ingatkan_at, `${LUSA} 14:00`);
    assert.equal(tugas().persetujuan, 'SETUJU');
    assert.match(ke(BUDI).at(-1).isi.text, /Usulan tenggatmu disetujui[\s\S]*jam 15:00/);
  });

  it('pemberi tugas minta tetap, atau menawarkan waktu lain: yang ditugasi ditanya lagi', async () => {
    await jawab(BUDI, { setuju: false, usul_tenggat: geserHari(BESOK, 5) });
    await jawab(RANI, { setuju: false, alasan: 'Ditunggu klien' });
    assert.equal(tugas().tenggat, BESOK);
    assert.match(ke(BUDI).at(-1).isi.text, /Tenggat diminta tetap[\s\S]*Rani: Ditunggu klien[\s\S]*Setuju dengan tenggat ini/);
    await jawab(BUDI, { setuju: false, usul_tenggat: geserHari(BESOK, 4) });
    await jawab(RANI, { setuju: false, usul_tenggat: LUSA });
    assert.equal(tugas().tenggat, LUSA);
    assert.equal(tugas().persetujuan, 'MENUNGGU');
    await chat({ dari: BUDI, teks: 'siap' });
    assert.equal(tugas().persetujuan, 'SETUJU');
  });

  it('menolak tanpa tanggal: harus ada alasan, dan "setuju" dari pemberi tugas tidak berarti apa-apa', async () => {
    await jawab(BUDI, { setuju: false });
    assert.match(hasilTool(), /Tanyakan bisanya kapan/);
    assert.equal(tugas().persetujuan, 'MENUNGGU');
    await jawab(BUDI, { setuju: false, alasan: 'Lagi cuti' });
    assert.match(ke(RANI).at(-1).isi.text, /Tidak setuju tenggatnya[\s\S]*Lagi cuti[\s\S]*tenggat lain, atau batalkan/);
    await chat({ dari: RANI, teks: 'ok' }, [['jawab_tenggat', { id: id(), setuju: true }]], 'Jadi kapan?');
    assert.match(hasilTool(), /Tanyakan tenggat barunya/);
    assert.equal(tugas().persetujuan, 'NEGO');
  });

  it('minta mundur setelah setuju; tenggat yang diganti pemberi tugas ditanyakan lagi', async () => {
    await chat({ dari: BUDI, teks: 'setuju' });
    await jawab(BUDI, { setuju: false, usul_tenggat: LUSA });
    assert.equal(tugas().persetujuan, 'NEGO');
    await chat({ dari: RANI, teks: 'ganti' }, [['ubah_tugas', { id: id(), tenggat: `${LUSA} 12:00` }]], '[SELESAI]');
    assert.equal(tugas().persetujuan, 'MENUNGGU');
    assert.match(ke(BUDI).at(-1).isi.text, /Tenggat diganti[\s\S]*jam 12:00[\s\S]*Setuju dengan tenggat ini/);
  });

  it('"setuju" yang tidak jelas maksudnya diserahkan ke model', async () => {
    await buat({ untuk: ['Budi'], tugas: 'Tugas kedua', tenggat: BESOK });
    await jadwal.cek(wib('2027-01-04', '08:00')); // tagihan berisi dua tugas
    await chat({ dari: BUDI, teks: 'setuju' }, 'Yang mana?');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tugas WHERE persetujuan = 'MENUNGGU'").get().n, 2);
    // sudah tertimpa pesan lain soal tugas yang sama
    await chat({ dari: RANI, teks: 'x' }, [['balas_tugas', { id: id(), teks: 'Gimana?' }]], '[SELESAI]');
    await chat({ dari: BUDI, teks: 'ok' }, 'Maksudnya?');
    assert.equal(tugas().persetujuan, 'MENUNGGU');
  });

  it('belum dijawab: ditagih tiap pagi hari kerja ke yang ditunggu, dan ditandai di daftar grup', async () => {
    S.kiriman = [];
    await jadwal.cek(wib('2027-01-02', '08:00')); // Sabtu: cuma pengingat tenggatnya
    assert.doesNotMatch(teksKe(BUDI), /menunggu jawabanmu/);
    await jadwal.cek(wib('2027-01-04', '08:00'));
    await jadwal.cek(wib('2027-01-04', '08:01'));
    assert.equal(teksKe(BUDI).match(/menunggu jawabanmu/g).length, 1);
    assert.equal(ke(RANI).length, 0);
    assert.match(teksKe(G.GROWTH), /Kirim laporan \([^\n]*tenggat belum disetujui\)/);

    await jawab(BUDI, { setuju: false, alasan: 'Lagi cuti' });
    S.kiriman = [];
    await jadwal.cek(wib('2027-01-05', '08:00'));
    assert.match(teksKe(RANI), /menunggu jawabanmu[\s\S]*Budi Santoso[\s\S]*keberatan dengan tenggatnya: Lagi cuti/);
    assert.doesNotMatch(teksKe(BUDI), /menunggu jawabanmu/);
  });

  it('lewat tenggat di luar grup tim: yang mengerjakan dan pemberi tugas dikabari pribadi', async () => {
    await chat({ dari: BUDI, teks: 'setuju' });
    await buat({ untuk: ['Sugeng'], tugas: 'Cek mesin', tenggat: BESOK }, ADMIN);
    await chat({ dari: SUGENG, teks: 'bisa' });
    S.kiriman = [];
    await jadwal.cek(wib('2027-01-04', '08:00'));
    assert.match(teksKe(SUGENG), /Tugasmu hari ini[\s\S]*Cek mesin \(telat/);
    assert.match(teksKe(ADMIN), /Tugas darimu yang lewat tenggat[\s\S]*Cek mesin \(Sugeng/);
    assert.equal(ke(RANI).length, 0);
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
    assert.match(JSON.stringify(S.permintaan.at(-1).messages), /mengusulkan tenggat lain lewat jawab_tenggat/);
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

describe('File', () => {
  const nama = (n) => ke(n).filter((k) => k.isi.document).map((k) => k.isi.fileName);
  /** Dokumen yang bisa sekaligus men-tag bot atau membalas pesan. */
  const berkas = (n, caption = '') => (contextInfo) => ({ documentMessage: { ...dokumen(n, caption)().documentMessage, contextInfo } });
  const tmpKosong = () => assert.deepEqual(fs.readdirSync(path.join(DIR, 'tmp')), []);
  const draf = () => db.prepare('SELECT * FROM laporan ORDER BY id DESC LIMIT 1').get();

  it('ikut di tugas baru dan di pengingatnya, juga untuk pengingat jam 08:00 yang digabung ke pesan pagi', async () => {
    await buat({ untuk: ['SEMUA'], tugas: 'Cetak brosur', tenggat: '2027-01-04' }, RANI, { isi: berkas('brosur.zip', 'semua tim cetak ini') });
    assert.deepEqual(nama(BUDI), ['brosur.zip']);
    assert.match(ke(BUDI)[0].isi.caption, /Tugas baru[\s\S]*Cetak brosur/);
    assert.match(teksKe(RANI), /Lampiran: 1 file/);
    tmpKosong();
    await chat({ dari: BUDI, teks: 'setuju' }); // tetap nyambung walau pesannya berupa file
    assert.equal(tugas().persetujuan, 'SETUJU');

    S.kiriman = [];
    await jadwal.cek(wib('2027-01-04', '08:00'));
    await jadwal.cek(wib('2027-01-04', '08:01'));
    assert.match(teksKe(BUDI), /Tugasmu hari ini[\s\S]*Cetak brosur[^\n]*📎 ada file/);
    assert.deepEqual(nama(BUDI), ['brosur.zip']);
    assert.match(ke(BUDI).at(-1).isi.caption, /Pengingat/);
  });

  it('dikirim sebelum tenggatnya jelas: file ditahan, lalu ikut setelah dijawab', async () => {
    await chat({ dari: RANI, isi: berkas('foto.zip', 'suruh budi beresin ini') }, [['buat_tugas', { untuk: ['Budi'], tugas: 'Beresin' }]], 'Harus selesai kapan?');
    assert.equal(teksKe(RANI), 'Harus selesai kapan?');
    const lap = `LAP-${draf().id}`;
    await chat({ dari: BUDI, teks: 'x' }, [['balas_tugas', { id: 'T1', teks: 'x', lampiran_dari: lap }]], 'x');
    await buat({ untuk: ['Budi'], tugas: 'Beresin', tenggat: BESOK, lampiran_dari: lap });
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /DRAF YANG BELUM TERKIRIM/);
    assert.deepEqual(nama(BUDI), ['foto.zip']);
    assert.equal(draf().status, 'BATAL');
  });

  it('draf laporan orang lain tidak bisa diambil filenya', async () => {
    await chat({ dari: FIKRI, isi: berkas('rahasia.zip') }, 'Oke.');
    await buat({ untuk: ['Budi'], tugas: 'x', tenggat: BESOK, lampiran_dari: `LAP-${draf().id}` });
    assert.match(hasilTool(), /tidak ditemukan/);
    assert.equal(ke(BUDI).length, 0);
  });

  it('obrolan dua arah, kendala, dan bukti selesai; teks boleh kosong', async () => {
    const id = `T${langsung({ isi: 'Kunjungi toko' }).id}`;
    await chat({ dari: BUDI, isi: berkas('a.zip') }, [['balas_tugas', { id, teks: '' }]], '[SELESAI]');
    assert.match(ke(RANI)[0].isi.caption, /\*Budi Santoso\* soal T\d+\nKunjungi toko$/);
    await chat({ dari: RANI, isi: berkas('b.zip', 'yang ini'), }, [['balas_tugas', { id, teks: 'Yang ini.' }]], '[SELESAI]');
    await chat({ dari: BUDI, isi: berkas('c.zip', 'tutup') }, [['kendala_tugas', { id, kendala: 'Toko tutup' }]], '[SELESAI]');
    await chat({ dari: BUDI, isi: berkas('d.zip', 'selesai') }, [['selesaikan_tugas', { id }]], '[SELESAI]');
    assert.deepEqual(nama(RANI), ['a.zip', 'c.zip', 'd.zip']);
    assert.deepEqual(nama(BUDI), ['b.zip']);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM laporan').get().n, 0);
    tmpKosong();
  });

  it('bukti selesai yang sekaligus laporan: sampai ke pemberi tugas dan ke grup, apa pun urutan toolnya', async () => {
    const lapor = ['siapkan_laporan', { jenis: 'GROWTH', judul: 'Kunjungan', isi: 'Beres.' }];
    for (const balik of [false, true]) {
      const id = `T${langsung({ isi: 'Kunjungi toko' }).id}`;
      const alat = [['selesaikan_tugas', { id }], lapor];
      await chat({ dari: BUDI, isi: berkas('hasil.zip', 'beres') }, balik ? alat.reverse() : alat, '[SELESAI]');
      await chat({ dari: BUDI, teks: 'ok' });
    }
    assert.deepEqual(nama(RANI), ['hasil.zip', 'hasil.zip']);
    assert.deepEqual(nama(G.GROWTH), ['hasil.zip', 'hasil.zip']);
    tmpKosong();
  });

  it('pemberi tugas menambah file belakangan, yang ditugasi bisa memintanya lagi', async () => {
    const id = `T${langsung({ isi: 'Cetak brosur', tenggat: BESOK }).id}`;
    await chat({ dari: BUDI, isi: berkas('x.zip') }, [['ubah_tugas', { id, tambah_lampiran: true }]], 'Tidak bisa.');
    assert.equal(T.fileTugas(db, tugas().id).length, 0);
    await chat({ dari: RANI, isi: berkas('desain.zip', 'ini desainnya') }, [['ubah_tugas', { id, tambah_lampiran: true }]], '[SELESAI]');
    assert.match(ke(BUDI).at(-1).isi.caption, /File tambahan/);
    await chat({ dari: BUDI, teks: 'mana desainnya' }, [['file_tugas', { id }]], 'Ini ya.');
    assert.deepEqual(nama(BUDI), ['desain.zip', 'desain.zip']);
  });

  it('file gagal ikut: pesannya tetap sampai dan pengirim diberi tahu', async () => {
    const id = `T${langsung({ isi: 'Cetak brosur' }).id}`;
    S.gagalFile = true;
    await chat({ dari: RANI, isi: berkas('a.zip', 'ini') }, [['balas_tugas', { id, teks: 'Ini.' }]], '[SELESAI]');
    assert.match(teksKe(BUDI), /Ini\./);
    assert.match(teksKe(RANI), /File ini gagal ikut: a\.zip/);
  });

  it('dari grup: menempel di pesan, membalas file orang lain, atau dikirim sebelum bot bertanya tenggat', async () => {
    const args = { untuk: ['Budi'], tugas: 'Cetak', tenggat: BESOK };
    await buat(args, RANI, { grup: G.GROWTH, tag: true, isi: berkas('satu.zip', 'suruh budi cetak besok') });
    const fotoOrang = { stanzaId: 'ASLI', participant: jid(BUDI), quotedMessage: dokumen('dua.zip')() };
    await buat(args, RANI, { grup: G.GROWTH, tag: true, teks: 'suruh budi cetak ini besok', balas: fotoOrang });
    await chat({ dari: RANI, grup: G.GROWTH, tag: true, isi: berkas('tiga.zip', 'suruh budi cetak') }, 'Cetak untuk Budi, tenggatnya kapan? Balas pesan ini ya.');
    const tanya = ke(G.GROWTH).at(-1);
    await buat(args, RANI, { grup: G.GROWTH, teks: 'besok', balas: kutip(tanya) });
    assert.deepEqual(nama(BUDI), ['satu.zip', 'dua.zip', 'tiga.zip']);
    tmpKosong();
  });
});

describe('Daftar pagi dan rekap sore', () => {
  const SENIN = '2027-01-04';

  it('pagi: per orang dengan tag, yang telat ditandai, yang belum waktunya tidak ikut, sekali sehari', async () => {
    S.anggota[G.GROWTH] = [{ id: '999@lid', phoneNumber: jid(BUDI) }, { id: jid('6281000000000') }];
    langsung({ isi: 'Telat', tenggat: '2027-01-01' });
    langsung({ isi: 'Hari ini', tenggat: `${SENIN} 15:00` });
    langsung({ isi: 'Tanpa tenggat', // tugas lama, sebelum tenggat diwajibkan
      untuk: { nomor: RANI, nama: 'Rani' } });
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

  it('pagi lewat chat pribadi: tiap orang cuma tugasnya sendiri, dan pengingat jam 08:00 tidak dobel', async () => {
    langsung({ isi: 'Cetak brosur', tenggat: SENIN, ingatkanAt: `${SENIN} 08:00` });
    langsung({ isi: 'Kirim laporan', tenggat: `${SENIN} 15:00`, ingatkanAt: `${SENIN} 14:00` });
    langsung({ isi: 'Minggu depan', tenggat: '2027-01-11', ingatkanAt: '2027-01-11 08:00' });
    langsung({ isi: 'Riset', tenggat: '2027-01-01', untuk: { nomor: RANI, nama: 'Rani' } });
    await jadwal.cek(wib(SENIN, '08:00'));
    await jadwal.cek(wib(SENIN, '08:01'));
    assert.equal(ke(BUDI).length, 1);
    assert.match(teksKe(BUDI), /Tugasmu hari ini\* · Senin, 4 Januari 2027\n▫️ \*T\d+\* Cetak brosur \(hari ini · dari Rani\)\n▫️ \*T\d+\* Kirim laporan \(jam 15:00 · dari Rani\)\n_Balas "T\d+ selesai"/);
    assert.doesNotMatch(teksKe(BUDI), /Riset|Minggu depan/);
    assert.match(teksKe(RANI), /Tugasmu hari ini[\s\S]*Riset \(telat[\s\S]*Balas "selesai"/);
    await jadwal.cek(wib(SENIN, '14:00'));
    assert.match(ke(BUDI).at(-1).isi.text, /Pengingat[\s\S]*Kirim laporan/);
    // satu tugas di pesan pagi: "selesai" langsung nyambung tanpa model
    await chat({ dari: RANI, teks: 'selesai' });
    assert.equal(tugas().status, 'SELESAI');
  });

  it('pesan pagi pribadi gagal terkirim: pengingatnya tetap dicoba lagi', async () => {
    langsung({ isi: 'Cetak brosur', tenggat: SENIN, ingatkanAt: `${SENIN} 08:00` });
    S.gagalKe = jid(BUDI);
    await jadwal.cek(wib(SENIN, '08:00'));
    S.gagalKe = null;
    await jadwal.cek(wib(SENIN, '08:01'));
    assert.match(teksKe(BUDI), /Pengingat[\s\S]*Cetak brosur/);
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
