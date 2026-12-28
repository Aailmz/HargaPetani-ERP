const { db, FIKRI, siapkan, bereskan } = require('./bantu-wa');
const { buatSheetTiruan } = require('./bantu-sheets');
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const lapLib = require('../komunikasi/laporan');
const { buatPengunggah, tautanPerSumber } = require('../komunikasi/unggah-drive');
const { buatPencatat } = require('../komunikasi/catat-sheets');

const KINI = new Date('2026-12-29T03:00:00Z');
const DIR = path.join(process.env.DUMP_DATA_DIR, 'laporan');
const PO = { no_po: 'FR001', tanggal_po: '2026-12-29', toko: 'Toko Maju', sales: 'Fikri', tanggal_kirim: null, barang: [{ produk: 'Lemon', kategori: 'Buah', qty: 1, satuan: 'kg', harga: null }, { produk: 'Jeruk', kategori: 'Buah', qty: 2, satuan: 'kg', harga: null }], pic: null, no_wa: null, alamat: null, catatan: null };

let kiriman;
let jawab; // (data) => url, atau melempar error
const pengunggah = () => buatPengunggah({ db, kirim: async (d) => { kiriman.push(d); return jawab(d); } });
beforeEach(() => {
  siapkan();
  db.exec('DELETE FROM unggah_drive; DELETE FROM entri_file; DELETE FROM entri;');
  kiriman = [];
  jawab = (d) => `https://drive/${d.nama}`;
});
after(bereskan);

let nomor = 0;
function laporan(tipe, { terkirim = true } = {}) {
  const { id } = lapLib.buatLaporan(db, { jenis: 'PO', judul: `PO ${++nomor}`, isi: 'isi', teksAsli: '', pertanyaan: [], pengirim: { nomor: FIKRI, nama: 'x' } });
  tambahFile(id, tipe);
  if (terkirim) kirimLaporan(id);
  return id;
}
function tambahFile(id, tipe) {
  fs.mkdirSync(DIR, { recursive: true });
  const lampiran = tipe.map((t) => {
    const p = path.join(DIR, `tmp-${++nomor}.${t === 'pdf' ? 'pdf' : 'jpg'}`);
    fs.writeFileSync(p, `isi ${nomor}`);
    return { path: p, tipe: t, mimetype: t === 'pdf' ? 'application/pdf' : 'image/jpeg', ukuran: 5 };
  });
  lapLib.simpanFile(db, id, lampiran, DIR);
}
function kirimLaporan(id) {
  lapLib.tandaiTerkirim(db, id, 'g');
  db.prepare('UPDATE laporan_file SET versi_kirim = 1 WHERE laporan_id = ? AND versi_kirim IS NULL').run(id);
  db.prepare("UPDATE laporan SET dikirim_at = '2026-12-31 18:00:00' WHERE id = ?").run(id);
}
const LAP = (id) => lapLib.formatId(id);

test('lampiran laporan terkirim diunggah sekali, dengan bulan WIB', async () => {
  const id = laporan(['gambar', 'gambar', 'pdf']);
  const p = pengunggah();
  await p.cek();
  await p.cek();
  assert.equal(kiriman.length, 3);
  assert.match(kiriman[0].nama, new RegExp(`^${LAP(id)}-1-\\w+\\.jpg$`));
  assert.equal(kiriman[0].bulan, '2027-01');
  assert.match(Buffer.from(kiriman[0].isi, 'base64').toString(), /^isi \d+$/);
  assert.deepEqual(tautanPerSumber(db).get(LAP(id)).map((t) => t.teks), ['Foto 1', 'Foto 2', 'PDF']);
});

test('draf tidak diunggah, dan file dump lama ikut', async () => {
  laporan(['gambar'], { terkirim: false });
  const berkas = path.join(DIR, 'DUMP-0010.pdf');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(berkas, 'pdf');
  for (const [id, status] of [[10, 'AKTIF'], [11, 'DIHAPUS']]) {
    db.prepare("INSERT INTO entri (id, jenis, chat_jid, status, created_at) VALUES (?, 'po', 'x', ?, '2026-11-25 03:00:00')").run(id, status);
    db.prepare("INSERT INTO entri_file (entri_id, nama, path, mimetype, tipe) VALUES (?, 'x', ?, 'audio/ogg; codecs=opus', 'pdf')").run(id, id === 10 ? berkas : `${berkas}2`);
  }
  await pengunggah().cek();
  assert.deepEqual(kiriman.map((k) => [k.nama, k.bulan, k.mimetype]), [['DUMP-0010.pdf', '2026-11', 'audio/ogg']]);
  assert.deepEqual([...tautanPerSumber(db).keys()], ['DUMP-0010']);
});

test('satu file gagal tidak menahan yang lain, dan dicoba lagi nanti', async () => {
  const id = laporan(['gambar', 'gambar']);
  jawab = (d) => { if (d.nama.includes('-1-')) throw new Error('rusak'); return 'https://drive/x'; };
  const p = pengunggah();
  await p.cek();
  await p.cek();
  assert.equal(kiriman.length, 2);
  assert.deepEqual(tautanPerSumber(db).get(LAP(id)).map((t) => t.teks), ['Foto']);
  db.exec("UPDATE unggah_drive SET coba_lagi_at = datetime('now', '-1 minute') WHERE url IS NULL");
  jawab = () => 'https://drive/y';
  await p.cek();
  assert.equal(tautanPerSumber(db).get(LAP(id)).length, 2);
});

test('layanan mati: semua menunggu tanpa dihitung gagal', async () => {
  laporan(['gambar', 'gambar']);
  jawab = () => { throw Object.assign(new Error('mati'), { soalLayanan: true }); };
  const p = pengunggah();
  await p.cek();
  await p.cek();
  assert.equal(kiriman.length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM unggah_drive').get().n, 0);
  jawab = () => 'https://drive/x';
  await pengunggah().cek();
  assert.equal(tautanPerSumber(db).size, 1);
});

test('file yang hilang dari disk dilewati', async () => {
  const id = laporan(['gambar']);
  fs.unlinkSync(lapLib.getLaporan(db, id).files[0].path);
  const p = pengunggah();
  await p.cek();
  await p.cek();
  assert.equal(kiriman.length, 0);
});

test('bicara ke skrip penerima: kunci ikut, pengalihan diikuti, jawaban aneh dianggap layanan mati', async () => {
  let mode = 'ok';
  const terima = [];
  const server = http.createServer((q, r) => {
    if (q.method === 'GET') return r.end(mode === 'html' ? '<html>login</html>' : JSON.stringify(mode === 'kunci' ? { ok: false, error: 'kunci salah' } : { ok: true, url: 'https://drive/asli' }));
    let isi = '';
    q.on('data', (c) => { isi += c; });
    q.on('end', () => { terima.push(JSON.parse(isi)); r.writeHead(302, { location: '/hasil' }); r.end(); });
  });
  await new Promise((s) => server.listen(0, '127.0.0.1', s));
  Object.assign(process.env, { DRIVE_FOTO_URL: `http://127.0.0.1:${server.address().port}/exec`, DRIVE_FOTO_KUNCI: 'rahasia' });
  try {
    laporan(['gambar']);
    for (mode of ['html', 'kunci']) await buatPengunggah({ db }).cek();
    assert.equal(db.prepare('SELECT COUNT(*) n FROM unggah_drive').get().n, 0);
    mode = 'ok';
    await buatPengunggah({ db }).cek();
    assert.equal(terima[2].kunci, 'rahasia');
    assert.deepEqual([...tautanPerSumber(db).values()], [[{ teks: 'Foto', url: 'https://drive/asli' }]]);
  } finally {
    Object.assign(process.env, { DRIVE_FOTO_URL: '', DRIVE_FOTO_KUNCI: '' });
    server.close();
  }
  assert.match(buatPengunggah({ db }).mulai(), /mati/);
});

// ========== KOLOM FOTO DI SHEETS ==========

const kosong = { po: [], kiriman: [], pembayaran: [], produksi: [], rusak: [], catatan: [], cek: [] };
const pencatat = (sheet) => buatPencatat({ db, api: sheet.api, refDate: () => KINI, urai: async () => ({ ...kosong, po: [PO] }) });

test('tautan ditulis di semua baris laporannya, sekali saja, dan menyusul kalau file bertambah', async () => {
  const id = laporan(['gambar', 'gambar']);
  const sheet = buatSheetTiruan({ PO: [['DUMP-0001', 'X']] });
  const bot = pencatat(sheet);
  await bot.cek();
  assert.deepEqual(sheet.foto('PO'), ['', '', '']);
  await pengunggah().cek();
  await bot.cek();
  assert.deepEqual(sheet.foto('PO'), ['', 'Foto 1, Foto 2', 'Foto 1, Foto 2']);
  assert.deepEqual(sheet.foto('Log Sumber'), ['Foto 1, Foto 2']);
  const sel = sheet.S.permintaan.at(-1).find((q) => q.updateCells?.fields.includes('textFormatRuns')).updateCells.rows[0].values[0];
  assert.deepEqual(sel.textFormatRuns.map((r) => [r.startIndex, r.format.link?.uri.replace(/-\w+\.jpg/, '')]), [[0, `https://drive/${LAP(id)}-1`], [6, undefined], [8, `https://drive/${LAP(id)}-2`]]);
  const tulis = sheet.S.tulis;
  await bot.cek();
  assert.equal(sheet.S.tulis, tulis);

  lapLib.ubahLaporan(db, id, { isi: 'isi baru' });
  tambahFile(id, ['pdf']);
  kirimLaporan(id);
  await pengunggah().cek();
  await bot.cek();
  assert.deepEqual(sheet.foto('PO'), ['', 'Foto 1, Foto 2, PDF', 'Foto 1, Foto 2, PDF']);
});

test('sheet tanpa kolom Foto tetap jalan, dan sheet rusak saat menulis tautan tidak menahan laporan', async () => {
  laporan(['gambar']);
  await pengunggah().cek();
  const tanpa = buatSheetTiruan({}, { kolomFoto: false });
  const a = pencatat(tanpa);
  await a.cek();
  await a.cek();
  assert.equal(tanpa.lihat('PO').length, 2);
  assert.deepEqual(tanpa.foto('PO'), ['', '']);

  siapkan();
  db.exec('DELETE FROM unggah_drive');
  const id = laporan(['gambar']);
  await pengunggah().cek();
  const sheet = buatSheetTiruan();
  const asli = sheet.api.ubah;
  sheet.api.ubah = async (r) => { if (r.some((q) => q.updateCells?.fields.includes('textFormatRuns'))) throw new Error('rusak'); return asli(r); };
  const b = pencatat(sheet);
  await b.cek();
  assert.equal(sheet.lihat('Log Sumber')[0].Sumber, LAP(id));
  laporan([]);
  await b.cek();
  assert.equal(sheet.lihat('Log Sumber').length, 2);
});
