// Bahan baku sampai produksi: pembelian, penerimaan, mulai, selesai, expired (komunikasi/batch.js dan erp/batch.js).
const { S, G, FIKRI, SUGENG, ADMIN, db, index, aturPengguna, kutip, foto, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../erp/batch');
const { uraiBatch } = require('../komunikasi/batch');
const lapLib = require('../komunikasi/laporan');
const { tautanPerSumber } = require('../komunikasi/unggah-drive');

const HANAFI = '6285555555555';
const UANG = '6287777777777';
const JERUK = { nama: 'Jeruk Medan', qty: 120, satuan: 'kg', harga: 8000 };

const lapor = (dari, teks, batch, { isi = 'Isi laporan', judul = 'Laporan produksi', media } = {}) => chat({ dari, teks, ...(media ? { isi: foto(teks) } : {}) }, [['siapkan_laporan', { jenis: 'PRODUKSI', judul, isi, batch }]], '[SELESAI]');
const ok = (dari) => chat({ dari, teks: 'ok' });
const kirim = async (...a) => { await lapor(...a); await ok(a[0]); };
const beli = (lain = {}, opsi) => kirim(HANAFI, 'beli jeruk medan 120kg 8000/kg dari pasar induk', { aksi: 'BELI', supplier: 'Pasar Induk', waktu: '2026-12-28', item: [JERUK], ...lain }, { isi: 'Beli Jeruk Medan 120 kg dari Pasar Induk', judul: 'Pembelian Jeruk Medan', ...opsi });
const terima = (lain = {}) => kirim(SUGENG, 'jeruk sudah datang', { aksi: 'TERIMA', waktu: '2026-12-28 14:00', kondisi: 'bagus', ...lain });
const selesai = (lain = {}) => kirim(SUGENG, 'selesai jadi 40 liter', { aksi: 'SELESAI', waktu: '2026-12-29 13:30', hasil: [{ produk: 'Elowrie Original', qty: 40, satuan: 'liter' }], ...lain });
const mulai = (lain = {}) => kirim(SUGENG, 'mulai', { aksi: 'MULAI', waktu: '2026-12-29 08:00', ...lain });
const idLap = () => lapLib.formatId(db.prepare('SELECT MAX(id) AS id FROM laporan').get().id);
const hasilTool = (n = -1) => S.permintaan.at(n).messages.at(-1).content;
const propLaporan = () => S.permintaan.at(-1).tools.find((t) => t.function.name === 'siapkan_laporan').function.parameters.properties;

beforeEach(() => {
  siapkan();
  process.env.DOKUMEN_ERP = 'on';
  for (const t of ['produksi_hasil', 'produksi', 'pembelian_item', 'pembelian', 'unggah_drive']) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("DELETE FROM nomor_urut WHERE jenis = 'BATCH'").run();
  aturPengguna(db, { nomor: HANAFI, nama: 'Hanafi', tambah_peran: ['pembelian'] });
  aturPengguna(db, { nomor: UANG, nama: 'Uli', tambah_peran: ['KEUANGAN'] });
});
after(bereskan);

describe('Pembelian', () => {
  it('nomor batch dibuat otomatis; harga dan nota tidak masuk grup maupun ke produksi', async () => {
    await lapor(HANAFI, 'beli jeruk medan 120kg 8000/kg dari pasar induk', { aksi: 'BELI', supplier: 'Pasar Induk', waktu: '2026-12-28', item: [JERUK] }, { isi: 'Beli Jeruk Medan 120 kg dari Pasar Induk', media: true });
    assert.match(teksKe(HANAFI), /1 foto \(cuma ke operator dan keuangan\)[\s\S]*120 Kg × Rp8\.000 = Rp960\.000[\s\S]*Total: Rp960\.000/);
    assert.doesNotMatch(teksKe(HANAFI), /belum tertulis di laporan/, 'harga memang sengaja tidak ditulis di isi');
    await ok(HANAFI);

    const grup = ke(G.PRODUKSI);
    assert.equal(grup.length, 1);
    assert.ok(!grup[0].isi.image, 'foto nota tidak ikut');
    assert.match(teksKe(G.PRODUKSI), /Batch B-001/);
    assert.doesNotMatch(teksKe(G.PRODUKSI), /8[.]?000|960/);
    for (const n of [ADMIN, UANG]) {
      assert.match(teksKe(n), /Pembelian · B-001[\s\S]*Rp960\.000/);
      assert.equal(ke(n).filter((k) => k.isi.image).length, 1, 'nota ikut');
    }
    assert.match(teksKe(SUGENG), /B-001[\s\S]*Jeruk Medan 120 Kg[\s\S]*Kalau barangnya sudah datang/);
    assert.doesNotMatch(teksKe(SUGENG), /8[.]?000|960/);
    assert.equal(ke(SUGENG).filter((k) => k.isi.image).length, 0);
    assert.deepEqual([B.getBatch(db, 1).total, B.getBatch(db, 1).dibeli_nama], [960000, 'Hanafi']);
  });

  it('harga di isi laporan ditolak, dalam bentuk apa pun', async () => {
    for (const isi of ['Jeruk 120 kg, Rp8.000', 'Jeruk 120 kg total 960.000', 'Jeruk 120 kg @8000', 'Jeruk 120 kg, 8rb per kg']) {
      await lapor(HANAFI, 'beli jeruk 120kg 8000', { aksi: 'BELI', item: [JERUK] }, { isi });
      assert.match(hasilTool(), /harga beli tidak boleh terlihat/, isi);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM laporan WHERE dok_json IS NOT NULL').get().n, 0);
  });

  it('total yang tertukar dengan harga satuan ditahan, dan bisa lolos kalau memang begitu', async () => {
    const lemon = { nama: 'Lemon', qty: 50, satuan: 'kg' };
    const isi = 'Beli Lemon 50 kg';
    await beli({ item: [{ ...lemon, total: 750000 }] }, { isi });
    const id = idLap();
    const ubah = (item, b = {}) => [['ubah_laporan', { id, isi, batch: { aksi: 'BELI', batch: 'B-001', waktu: '2026-12-28', item: [item], ...b } }]];
    await chat({ dari: HANAFI, teks: 'harganya ternyata 800rb' }, ubah({ ...lemon, harga: 800000 }), ubah({ ...lemon, total: 800000 }), '[SELESAI]');
    assert.match(hasilTool(-2), /Rp800\.000 per kg, jauh di atas sebelumnya/);
    await ok(HANAFI);
    assert.deepEqual([B.getBatch(db, 1).total, B.getBatch(db, 1).items[0].harga], [800000, 16000]);
    // pembelian berikutnya dibandingkan dengan harga terakhir; harga satuan yang masuk ke total juga ketahuan
    await lapor(HANAFI, 'lemon 50kg 16000', { aksi: 'BELI', item: [{ ...lemon, total: 16000 }] }, { isi });
    assert.match(hasilTool(), /cuma Rp320 per kg/);
    await lapor(HANAFI, 'lemon 50kg 90rb sekilo', { aksi: 'BELI', item: [{ ...lemon, harga: 90000, total: 4500000 }] }, { isi });
    assert.match(teksKe(HANAFI), /Rp90\.000 = Rp4\.500\.000/);
  });

  it('botol dan label tercatat tanpa nomor batch, produksi tidak diminta melapor', async () => {
    await beli({ item: [{ nama: 'Botol 250 ml', qty: 500, satuan: 'pcs', total: 900000 }, { nama: 'Label Elowrie', qty: 500, satuan: 'pcs', total: 150000 }] }, { isi: 'Beli botol 250 ml dan label' });
    const [p] = B.daftarPembelian(db);
    assert.deepEqual([p.batch, p.total, p.items[0].harga], [null, 1050000, 1800]);
    assert.equal(ke(SUGENG).length, 0);
    assert.doesNotMatch(teksKe(G.PRODUKSI), /Batch B-/);
  });

  it('jumlah belum disebut: "ok" tetap mengirim, tapi baru tercatat setelah dijawab', async () => {
    await beli({ item: [{ nama: 'Jeruk Medan', harga: 8000 }] });
    assert.match(teksKe(HANAFI), /Jumlah Jeruk Medan berapa\?[\s\S]*belum tercatat/);
    assert.equal(B.daftarPembelian(db).length, 0);
    await chat({ dari: HANAFI, teks: '120 kg' }, [['ubah_laporan', { id: idLap(), isi: 'Beli Jeruk Medan 120 kg', batch: { aksi: 'BELI', waktu: '2026-12-28', item: [JERUK] } }]], '[SELESAI]');
    await ok(HANAFI);
    assert.equal(B.getBatch(db, 1).items[0].qty, 120);
    assert.match(teksKe(SUGENG), /Kalau barangnya sudah datang/);
  });

  it('hanya peran yang berurusan dengan bahan yang mendapat isian batch, dan sales tidak melihat datanya', async () => {
    await chat({ dari: FIKRI, teks: 'halo' }, 'hai');
    assert.ok(!propLaporan().batch);
    assert.ok(!S.permintaan.at(-1).tools.some((t) => t.function.name === 'info_batch'));
    await chat({ dari: HANAFI, teks: 'halo' }, 'hai');
    assert.ok(propLaporan().batch);
    assert.ok(!S.permintaan.at(-1).tools.some((t) => /pesanan|invoice/.test(t.function.name)), 'purchasing tidak melihat PO');
    await lapor(HANAFI, 'mulai', { aksi: 'MULAI' });
    assert.match(hasilTool(), /tidak mencatat mulai produksi/);
  });
});

describe('Penerimaan', () => {
  it('kurang dan rusak: pembeli dan operator dikabari, sisanya siap diolah', async () => {
    await beli();
    S.kiriman = [];
    await terima({ item: [{ nama: 'jeruknya', qty: 118, satuan: 'kg', rusak: 3 }], kondisi: 'sebagian lembek' });
    assert.match(teksKe(G.PRODUKSI), /Batch B-001[\s\S]*datang 118 Kg \(dibeli 120, kurang 2\), rusak 3\nBisa diolah: 115 kg/);
    for (const n of [HANAFI, ADMIN]) assert.match(teksKe(n), /B-001\* diterima Sugeng, ada yang beda[\s\S]*sebagian lembek/);
    assert.equal(ke(UANG).length, 0);
    assert.equal(B.kgBahan(B.getBatch(db, 1).items), 115);
  });

  it('datang sesuai pembelian: cukup di grup', async () => {
    await beli();
    S.kiriman = [];
    await terima();
    assert.equal(ke(HANAFI).length + ke(ADMIN).length, 0);
    assert.equal(B.getBatch(db, 1).items[0].qty_terima, 120);
  });

  it('cuma sebagian yang disebut: sisanya ditulis belum datang dan ditanyakan', async () => {
    await beli({ item: [JERUK, { nama: 'Botol 250 ml', qty: 500, satuan: 'pcs', harga: 1800 }] }, { isi: 'Beli Jeruk Medan 120 kg dan botol' });
    await terima({ item: [{ nama: 'Jeruk Medan', qty: 120, satuan: 'kg' }] });
    assert.match(teksKe(SUGENG), /Botol 250 ml belum disebut\. Sudah datang juga\?/);
    assert.match(teksKe(G.PRODUKSI), /1\. Jeruk Medan: datang 120 Kg\n2\. Botol 250 ml: belum datang\nBisa diolah: 120 kg/);
    assert.equal(B.getBatch(db, 1).items[1].qty_terima, null);
    await chat({ dari: ADMIN, teks: 'batch 1 gimana' }, [['info_batch', { batch: '1' }]], 'ini');
    assert.match(hasilTool(), /Rp1\.860\.000 \(Jeruk Medan Rp960\.000, Rp8\.000 per kg; Botol 250 ml \(kemasan\) Rp900\.000/);
  });

  it('dua batch menunggu: ditanya yang mana; dibeli per karung, diterima per kg', async () => {
    await beli();
    await beli({ item: [{ nama: 'Jeruk Peras', qty: 3, satuan: 'karung', total: 900000 }] }, { isi: 'Beli Jeruk Peras 3 karung' });
    await lapor(SUGENG, 'jeruk datang', { aksi: 'TERIMA', item: [{ nama: 'Jeruk', qty: 140, satuan: 'kg' }] });
    assert.match(teksKe(SUGENG), /Ini batch yang mana\? B-002 \(Jeruk Peras 3 Karung.*\) \/ B-001/);
    await chat({ dari: SUGENG, teks: 'batch 2' }, [['ubah_laporan', { id: idLap(), batch: { aksi: 'TERIMA', batch: '2', item: [{ nama: 'Jeruk', qty: 140, satuan: 'kg' }], kondisi: 'bagus' } }]], '[SELESAI]');
    await ok(SUGENG);
    assert.equal(B.kgBahan(B.getBatch(db, 2).items), 140);
    assert.equal(B.getBatch(db, 1).diterima_at, null);
  });

  it('datang tanpa laporan pembelian: batch dibuat, lalu pembeliannya menyusul ke batch yang sama', async () => {
    await terima({ item: [{ nama: 'Lemon', qty: 50, satuan: 'kg' }] });
    assert.match(teksKe(HANAFI), /belum ada laporan pembeliannya[\s\S]*untuk B-001/);
    await lapor(HANAFI, 'beli lemon 50kg 15000', { aksi: 'BELI', item: [{ nama: 'Lemon', qty: 50, satuan: 'kg', harga: 15000 }] }, { isi: 'Beli Lemon 50 kg' });
    assert.match(teksKe(HANAFI), /balas "untuk B-001"/);
    await chat({ dari: HANAFI, teks: 'untuk B-001' }, [['ubah_laporan', { id: idLap(), batch: { aksi: 'BELI', batch: 'B-001', item: [{ nama: 'Lemon', qty: 50, satuan: 'kg', harga: 15000 }] } }]], '[SELESAI]');
    await ok(HANAFI);
    const p = B.getBatch(db, 1);
    assert.deepEqual([p.total, p.items.length, p.items[0].qty_terima, B.daftarPembelian(db).length], [750000, 1, 50, 1]);
    assert.equal((teksKe(G.PRODUKSI).match(/kalau barangnya datang/g) || []).length, 0, 'barangnya sudah diterima');
  });
});

describe('Produksi', () => {
  beforeEach(async () => { await beli(); await terima(); S.kiriman = []; });

  it('lama, hasil per kg, dan expired dihitung sistem dan ikut ke grup', async () => {
    await mulai();
    assert.match(teksKe(G.PRODUKSI), /Mulai: 29 Des jam 08:00\nBahan: 120 kg/);
    await selesai();
    assert.match(teksKe(SUGENG), /Bahan: 120 kg \(kuanggap diolah semua\)/);
    assert.match(teksKe(G.PRODUKSI), /29 Des jam 08:00 sampai 13:30 \(5 jam 30 menit\)\nBahan: 120 kg\n1\. Elowrie Original: 40 Liter\nHasil per kg: 0,33 liter\n\*Expired: 29 Jan 2027\*/);
    assert.equal(B.batchBerjalan(db).length, 0);
  });

  it('satu batch diolah dua hari: dua expired, bahannya dibagi, dan ada pembandingnya', async () => {
    await mulai();
    await selesai({ bahan_kg: 80 });
    await mulai({ batch: 'B-001', waktu: '2026-12-30 08:00' });
    await selesai({ waktu: '2026-12-30 10:00', hasil: [{ produk: 'Elowrie Original', qty: 16, satuan: 'liter' }] });
    const { sesi } = B.getBatch(db, 1);
    assert.deepEqual(sesi.map((s) => [s.bahan_kg, s.expired]), [[80, '2027-01-29'], [40, '2027-01-30']]);
    assert.match(teksKe(G.PRODUKSI), /Hasil per kg: 0,4 liter \(rata-rata 1 produksi sebelumnya 0,5\)/);
  });

  it('selesai tanpa pernah lapor mulai tetap tercatat, jam mulainya ditanya', async () => {
    await selesai();
    assert.match(teksKe(SUGENG), /Mulainya jam berapa\?/);
    const [s] = B.getBatch(db, 1).sesi;
    assert.deepEqual([s.mulai_at, s.expired], [null, '2027-01-29']);
    await chat({ dari: SUGENG, teks: 'mulainya jam 9' }, [['ubah_laporan', { id: idLap(), batch: { aksi: 'SELESAI', waktu: '2026-12-29 13:30', mulai: '2026-12-29 09:00', hasil: [{ produk: 'Elowrie Original', qty: 40, satuan: 'liter' }] } }]], '[SELESAI]');
    await ok(SUGENG);
    const { sesi } = B.getBatch(db, 1);
    assert.deepEqual([sesi.length, sesi[0].mulai_at], [1, '2026-12-29 09:00']);
  });

  it('mulai dan selesai dilaporkan di menit yang sama: tetap tercatat, jamnya ditanya', async () => {
    await mulai();
    await selesai({ waktu: '2026-12-29 08:00' });
    assert.match(teksKe(SUGENG), /di menit yang sama/);
    assert.equal(B.getBatch(db, 1).sesi[0].expired, '2027-01-29');
  });

  it('rencana dan jam yang salah tidak tercatat', async () => {
    await lapor(SUGENG, 'besok mulai', { aksi: 'MULAI', waktu: '2099-01-01 08:00' });
    assert.match(hasilTool(), /belum lewat[\s\S]*rencana/);
    await mulai();
    await lapor(SUGENG, 'selesai jam 7', { aksi: 'SELESAI', waktu: '2026-12-29 07:00', hasil: [{ produk: 'Elowrie', qty: 40, satuan: 'liter' }] });
    assert.match(teksKe(SUGENG), /Jam yang benar berapa\?/);
  });

  it('ditarik berurutan mengembalikan catatannya; yang sudah dipakai langkah berikutnya tetap', async () => {
    await mulai();
    const idMulai = idLap();
    await selesai();
    const idSelesai = idLap();
    await chat({ dari: SUGENG, teks: 'tarik yang mulai' }, [['tarik_laporan', { id: idMulai }]], '[SELESAI]');
    assert.match(teksKe(SUGENG), /tetap ada, karena produksinya sudah selesai/);
    await chat({ dari: SUGENG, teks: 'tarik yang selesai' }, [['tarik_laporan', { id: idSelesai }]], '[SELESAI]');
    const p = B.getBatch(db, 1);
    assert.deepEqual([p.sesi.length, p.terbuka?.mulai_at, p.sesi[0].hasil.length], [1, '2026-12-29 08:00', 0]);
  });

  it('laporan dihapus dengan membalas "hapus" di grup: catatannya ikut dihapus', async () => {
    await mulai();
    const pesan = ke(G.PRODUKSI).at(-1);
    await chat({ dari: SUGENG, grup: G.PRODUKSI, teks: 'hapus', balas: kutip(pesan) });
    assert.equal(B.getBatch(db, 1).sesi.length, 0);
    assert.match(teksKe(SUGENG), /sudah ditarik\.\n🧺 Catatan mulai produksi B-001 ikut dihapus/);
  });

  it('info batch: harga cuma untuk yang boleh; data sheet tidak memuat harga maupun tautan nota', async () => {
    await mulai();
    await selesai();
    await chat({ dari: SUGENG, teks: 'batch 1 gimana' }, [['info_batch', { batch: '1' }]], 'ini datanya');
    assert.match(hasilTool(), /5 jam 30 menit[\s\S]*0,33 liter per kg/);
    assert.doesNotMatch(hasilTool(), /960/);
    await chat({ dari: SUGENG, teks: 'lihat laporan belinya' }, [['detail_laporan', { id: 'LAP-0001', kirim_file: true }]], 'ini');
    const beliLap = db.prepare("SELECT id FROM laporan WHERE dok_json LIKE '%BELI%'").get().id;
    await chat({ dari: SUGENG, teks: 'lihat laporan belinya' }, [['detail_laporan', { id: lapLib.formatId(beliLap) }]], 'ini');
    assert.match(hasilTool(), /Jeruk Medan/);
    assert.doesNotMatch(hasilTool(), /8000|960/);
    await chat({ dari: ADMIN, teks: 'batch 1 gimana' }, [['info_batch', {}]], 'ini datanya');
    assert.match(hasilTool(), /Rp960\.000 \(Rp8\.000 per kg\)/);

    const urai = db.prepare('SELECT id FROM laporan ORDER BY id').all().map((r) => uraiBatch(db, lapLib.getLaporan(db, r.id)));
    assert.deepEqual(urai.flatMap((u) => u.produksi.map((p) => [p.jenis, p.bahan_kg, p.jumlah, p.satuan])), [['Bahan masuk', null, 120, 'kg'], ['Hasil produksi', 120, 40, 'liter']]);
    assert.doesNotMatch(JSON.stringify(urai), /8000|960/);
    for (const id of [beliLap, beliLap + 1]) db.prepare("INSERT INTO unggah_drive (sumber, tipe, url, urut, path) VALUES (?, 'gambar', 'https://x', 1, ?)").run(lapLib.formatId(id), `f${id}`);
    assert.deepEqual([...tautanPerSumber(db).keys()], [lapLib.formatId(beliLap + 1)]);
  });
});

describe('Expired', () => {
  it('sebulan dari tanggal produksi, akhir bulan disesuaikan', () => {
    assert.deepEqual(['2026-12-29', '2027-01-31', '2028-01-30'].map(B.tanggalExpired), ['2027-01-29', '2027-02-28', '2028-02-29']);
  });

  it('diingatkan seminggu sebelumnya dan saat harinya, sekali saja; akhir pekan ikut Jumat', async () => {
    await beli();
    await terima();
    await selesai({ mulai: '2026-12-29 08:00' }); // expired Jumat 29 Jan 2027
    await kirim(SUGENG, 'selesai lagi', { aksi: 'SELESAI', batch: '1', waktu: '2026-12-30 09:00', mulai: '2026-12-30 08:00', hasil: [{ produk: 'Elowrie Mint', qty: 10, satuan: 'liter' }] }); // Sabtu 30 Jan
    const pada = async (iso) => { S.kiriman = []; await index._komunikasi.jadwal.cek(new Date(`${iso}T08:30:00+07:00`)); return ke(SUGENG).map((k) => k.isi.text).filter((t) => /expired/i.test(t || '')).join('\n'); };
    assert.equal(await pada('2027-01-21'), '');
    const dekat = await pada('2027-01-22');
    assert.match(dekat, /Seminggu ke depan[\s\S]*Elowrie Original 40 Liter[\s\S]*Elowrie Mint/);
    assert.match(teksKe(ADMIN), /Pengingat expired/);
    assert.equal(await pada('2027-01-25'), '', 'tidak diulang');
    assert.match(await pada('2027-01-29'), /Sudah waktunya[\s\S]*Original 40 Liter: expired hari ini, Jumat, 29 Jan 2027\n.*Mint 10 Liter: expired Sabtu, 30 Jan 2027/);
    assert.equal(await pada('2027-02-01'), '');
  });
});
