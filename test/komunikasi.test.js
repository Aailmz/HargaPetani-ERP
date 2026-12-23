// Mode komunikasi dari ujung ke ujung: pesan WA palsu masuk lewat index.js, model AI diganti skrip.
const os = require('os');
const fs = require('fs');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'komunikasi-'));
const G = { PO: '1@g.us', PRODUKSI: '2@g.us', DELIVERY: '3@g.us', KEUANGAN: '4@g.us', CANVASSING: '5@g.us', GROWTH: '6@g.us', ADMIN: '9@g.us' };
Object.assign(process.env, {
  DUMP_DATA_DIR: DIR, MODE_BOT: 'komunikasi', JEDA_CHAT_DETIK: '0.03', JEDA_KIRIM_MS: '0', RINGKASAN_OPERATOR: 'off',
  OWNER_JID: '628000@s.whatsapp.net'.replace('628000', '6280000000000'), ERP_USERS: '', DUMP_SHEETS: 'off', GOOGLE_SERVICE_ACCOUNT_PATH: '', GOOGLE_SPREADSHEET_ID: '',
  AI_API_KEY: 'x', AI_BASE_URL: 'http://127.0.0.1:9', AI_MODEL: 'x', AI_AUDIO_MODEL: '', GRUP_UJI: '', MAX_DUMP_PER_JAM: '1000',
  GRUP_PO: G.PO, GRUP_PRODUKSI: G.PRODUKSI, GRUP_DELIVERY: G.DELIVERY, GRUP_KEUANGAN: G.KEUANGAN, GRUP_CANVASSING: G.CANVASSING, GRUP_GROWTH: G.GROWTH,
});

const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('../db');
const agentLama = require('../agent');
const media = require('../media');
const index = require('../index');
const { aturPengguna } = require('../erp/pengguna');
const lapLib = require('../komunikasi/laporan');
const ringkasan = require('../komunikasi/ringkasan');
const { bandingkanAngka } = require('../komunikasi/angka');
const { SETUJU, SETUJU_LONGGAR, BATAL } = require('../komunikasi/handler');

const FIKRI = '6281111111111';
const SUGENG = '6282222222222';
const ADMIN = '6283333333333';
const OWNER = '6280000000000';
const jid = (n) => `${n}@s.whatsapp.net`;

let kiriman = [];
let naskah = []; // jawaban model berikutnya: teks, atau [[tool, argumen], ...]
let permintaan = [];
let gagalKe = null;
let urut = 0;
const lidKeNomor = {};

const sock = {
  user: { id: '6289999999999:1@s.whatsapp.net', lid: '777:1@lid' },
  async sendMessage(ke, isi, opsi) {
    if (gagalKe === ke && !isi.react) throw new Error('putus');
    const key = { id: `BOT${++urut}`, remoteJid: ke, fromMe: true };
    kiriman.push({ ke, isi, opsi, id: key.id });
    return { key };
  },
  async sendPresenceUpdate() {},
  async groupMetadata(x) { return { subject: `Grup ${x}` }; },
  signalRepository: { lidMapping: { getPNForLID: async (l) => lidKeNomor[l] || null } },
};
index._setSock(sock);
media._setDownloader(async () => Buffer.from('isi file'));
agentLama._setClient({
  chat: { completions: { create: async (p) => {
    permintaan.push(JSON.parse(JSON.stringify(p)));
    const langkah = naskah.shift();
    if (langkah === undefined) throw new Error('naskah habis');
    const message = typeof langkah === 'string' ? { role: 'assistant', content: langkah } : { role: 'assistant', content: null, tool_calls: langkah.map(([name, a], i) => ({ id: `t${i}`, type: 'function', function: { name, arguments: JSON.stringify(a) } })) };
    return { choices: [{ message }] };
  } } },
});

async function reda() {
  for (let i = 0; i < 200; i++) {
    await new Promise((r) => setTimeout(r, 10));
    await index._selesai().catch(() => {});
    if (!index._komunikasi.menunggu()) {
      await new Promise((r) => setTimeout(r, 5));
      await index._selesai().catch(() => {});
      return;
    }
  }
}

function kutip(pesan, participant) {
  return { stanzaId: pesan.id, participant: participant || sock.user.id, quotedMessage: { conversation: pesan.isi?.text || pesan.isi?.caption || pesan.teks || '' } };
}

function masuk({ dari, teks, grup, balas, tag, isi, remoteJid, alt }) {
  const id = `WA${++urut}`;
  const contextInfo = { ...(balas || {}), ...(tag ? { mentionedJid: [sock.user.id] } : {}) };
  const message = isi ? isi(contextInfo) : { extendedTextMessage: { text: teks, contextInfo } };
  const key = grup ? { remoteJid: grup, participant: jid(dari), id } : { remoteJid: remoteJid || jid(dari), id, ...(alt ? { remoteJidAlt: alt } : {}) };
  index.tanganiPesan({ key, message, pushName: `WA ${dari}` });
  return { id, teks };
}
const dokumen = (nama, caption = '') => () => ({ documentMessage: { fileName: nama, mimetype: 'application/zip', fileLength: 8, caption } });
const suara = () => ({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', fileLength: 8, ptt: true } });

const chat = async (p, ...langkah) => {
  naskah.push(...langkah);
  const m = masuk(p);
  await reda();
  assert.equal(naskah.length, 0, 'semua naskah model terpakai');
  return m;
};
const ke = (x) => kiriman.filter((k) => k.ke === (x.includes('@') ? x : jid(x)));
const teksKe = (x) => ke(x).map((k) => k.isi.text || k.isi.caption || '').join('\n~~\n');
const lapTerakhir = () => lapLib.getLaporan(db, db.prepare('SELECT MAX(id) AS id FROM laporan').get().id);
const PO = { jenis: 'PO', judul: 'PO Toko Maju', isi: '*Barang:*\n1. Lemon Madu 250 ml: 24 botol', pertanyaan: [] };
const buatPo = (ubah = {}) => chat({ dari: FIKRI, teks: 'po toko maju lm 250 24 btl' }, [['siapkan_laporan', { ...PO, ...ubah }]], '[SELESAI]');

beforeEach(() => {
  for (const t of ['laporan_pesan', 'laporan_file', 'laporan', 'chat_history', 'pengguna_peran', 'pengguna', 'pengingat_log']) db.prepare(`DELETE FROM ${t}`).run();
  aturPengguna(db, { nomor: FIKRI, nama: 'Fikri', tambah_peran: ['SALES'] });
  aturPengguna(db, { nomor: SUGENG, nama: 'Sugeng', tambah_peran: ['PRODUKSI'] });
  aturPengguna(db, { nomor: ADMIN, nama: 'Megan', tambah_peran: ['OPERATOR'] });
  kiriman = []; naskah = []; permintaan = []; gagalKe = null;
  process.env.GRUP_UJI = '';
});
after(() => {
  db.close();
  fs.rmSync(DIR, { recursive: true, force: true });
});

describe('Laporan dari chat pribadi ke grup', () => {
  it('ditampilkan dulu, baru terkirim rapi setelah "ok", dan tidak terkirim dua kali', async () => {
    await buatPo();
    assert.equal(ke(G.PO).length, 0);
    assert.match(teksKe(FIKRI), /Cek dulu ya[\s\S]*grup PO[\s\S]*24 botol[\s\S]*Balas \*ok\*/);

    await chat({ dari: FIKRI, teks: 'Ok' });
    assert.equal(ke(G.PO).length, 1);
    assert.match(teksKe(G.PO), /PURCHASE ORDER\* · LAP-\d+\nDari: Fikri \(sales\)[\s\S]*Lemon Madu 250 ml: 24 botol[\s\S]*menjawab Fikri/);
    assert.match(teksKe(FIKRI), /terkirim ke grup PO/);

    await chat({ dari: FIKRI, teks: 'ok' }, 'Sudah terkirim tadi.');
    assert.equal(ke(G.PO).length, 1);
  });

  it('model tidak bisa mengirim sebelum pengirim melihat pratinjaunya', async () => {
    await chat({ dari: FIKRI, teks: 'po toko maju lm 250 24 btl, langsung kirim' }, [['siapkan_laporan', PO]], [['kirim_laporan', { id: '1' }]], '[SELESAI]');
    const id = lapTerakhir().id;
    await chat({ dari: FIKRI, teks: 'ganti jadi 30 botol terus kirim' }, [['ubah_laporan', { id: String(id), isi: '30 botol' }], ['kirim_laporan', { id: String(id) }]], '[SELESAI]');
    assert.equal(ke(G.PO).length, 0);
    assert.equal(lapTerakhir().status, 'DRAF');
  });

  it('"ya" tidak dianggap setuju kalau masih ada pertanyaan; "ok" mengirim beserta catatannya', async () => {
    await buatPo({ pertanyaan: ['24 botol atau 24 karton?'] });
    assert.match(teksKe(FIKRI), /Perlu dicek:\*\n1\. 24 botol atau 24 karton\?/);
    await chat({ dari: FIKRI, teks: 'ya' }, 'Botol atau karton?');
    assert.equal(ke(G.PO).length, 0);
    const pratinjau = ke(FIKRI).find((k) => /Cek dulu/.test(k.isi.text));
    await chat({ dari: FIKRI, teks: 'ok', balas: kutip(pratinjau) });
    assert.match(teksKe(G.PO), /Belum dipastikan:\*\n• 24 botol atau 24 karton/);
  });

  it('angka karangan model diperingatkan di pratinjau', async () => {
    await buatPo({ isi: 'Lemon Madu 250 ml: 240 botol' });
    assert.match(teksKe(FIKRI), /tidak ada di pesanmu: 240/);
    assert.match(teksKe(FIKRI), /belum tertulis di laporan: 24/);
  });

  it('satu pesan dipecah dua laporan: angka yang ada di salah satunya tidak dianggap hilang', async () => {
    await chat({ dari: FIKRI, teks: 'po toko maju lm 250 24 btl, tanyain stok pure 500' }, [['siapkan_laporan', PO], ['siapkan_laporan', { jenis: 'STOK', judul: 'Stok Pure Lemon 500 ml', isi: 'Stok Pure Lemon 500 ml ada?' }]], '[SELESAI]');
    assert.doesNotMatch(teksKe(FIKRI), /⚠️/);
    assert.equal(ke(FIKRI).length, 2, 'tiap pratinjau pesan sendiri supaya bisa dibalas satu-satu');
  });

  it('"ok" setelah ada pesan lain dari bot tidak otomatis mengirim draf lama', async () => {
    await buatPo();
    await index._komunikasi.wa.kirimPribadi(FIKRI, 'pesan lain');
    await chat({ dari: FIKRI, teks: 'ok' }, 'Maksudnya PO Toko Maju dikirim?');
    assert.equal(ke(G.PO).length, 0);
  });

  it('gagal kirim ke grup: draf aman dan "ok" berikutnya berhasil', async () => {
    await buatPo();
    gagalKe = G.PO;
    await chat({ dari: FIKRI, teks: 'ok' });
    assert.match(teksKe(FIKRI), /gagal terkirim/);
    assert.equal(lapTerakhir().status, 'DRAF');
    gagalKe = null;
    await chat({ dari: FIKRI, teks: 'ok' });
    assert.equal(ke(G.PO).length, 1);
  });

  it('batal', async () => {
    await buatPo();
    await chat({ dari: FIKRI, teks: 'batal' });
    assert.equal(lapTerakhir().status, 'BATAL');
    assert.equal(ke(G.PO).length, 0);
  });

  it('grup yang belum diatur: bilang terus terang, draf tetap ada', async () => {
    delete process.env.GRUP_PO;
    try {
      await buatPo();
      await chat({ dari: FIKRI, teks: 'ok' });
      assert.match(teksKe(FIKRI), /belum diatur/);
      assert.equal(lapTerakhir().status, 'DRAF');
    } finally {
      process.env.GRUP_PO = G.PO;
    }
  });

  it('GRUP_UJI mengalihkan semua laporan dan grup asli tidak disentuh', async () => {
    process.env.GRUP_UJI = '88@g.us';
    await buatPo();
    await chat({ dari: FIKRI, teks: 'ok' });
    assert.equal(ke('88@g.us').length, 1);
    assert.equal(ke(G.PO).length, 0);
    await chat({ dari: SUGENG, teks: 'PO hari ini?', grup: G.PO, tag: true });
    assert.equal(ke(G.PO).length, 0);
  });
});

describe('File', () => {
  it('beberapa file beruntun jadi satu laporan; voice note menyusul setelah teks', async () => {
    naskah.push([['siapkan_laporan', { jenis: 'PENGIRIMAN', judul: 'Bukti kirim', isi: 'Barang sampai.' }]], '[SELESAI]');
    masuk({ dari: FIKRI, isi: suara });
    masuk({ dari: FIKRI, isi: dokumen('bukti.zip', 'barang sampai') });
    await reda();
    assert.equal(lapTerakhir().files.length, 2);
    await chat({ dari: FIKRI, teks: 'kirim' });
    const [a, b] = ke(G.DELIVERY);
    assert.equal(a.isi.fileName, 'bukti.zip');
    assert.match(a.isi.caption, /PENGIRIMAN/);
    assert.ok(b.isi.audio && b.isi.ptt);
    assert.equal(fs.readdirSync(path.join(DIR, 'tmp')).length, 0);
  });

  it('model lupa memakai file: disimpan sebagai draf, dan "ok" tidak mengirimnya ke mana pun', async () => {
    await chat({ dari: FIKRI, isi: dokumen('x.zip') }, 'Ini file apa ya?');
    const lap = lapTerakhir();
    assert.equal(lap.jenis, 'BELUM_JELAS');
    assert.equal(lap.files.length, 1);
    assert.match(teksKe(FIKRI), /mau dikirim ke mana/);
    await chat({ dari: FIKRI, teks: 'ok' }, [['kirim_laporan', { id: String(lap.id) }]], '[SELESAI]');
    assert.equal(kiriman.filter((k) => k.ke.endsWith('@g.us')).length, 0);
  });

  it('foto yang gagal dibaca tetap bisa diteruskan', async () => {
    await chat({ dari: FIKRI, isi: () => ({ imageMessage: { mimetype: 'image/jpeg', fileLength: 8, caption: 'rak toko maju' } }) }, [['siapkan_laporan', { jenis: 'CANVASSING', judul: 'Rak Toko Maju', isi: 'Foto rak.' }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'gas' });
    assert.ok(ke(G.CANVASSING)[0].isi.image);
  });
});

describe('Tanya stok dan balasan dua arah', () => {
  it('siapa pun bisa tanya stok ke grup Produksi, balasannya kembali ke penanya, dan bisa dijawab lagi', async () => {
    await chat({ dari: ADMIN, teks: 'stok lm 250 berapa?' }, [['siapkan_laporan', { jenis: 'STOK', judul: 'Stok Lemon Madu 250 ml', isi: 'Stok Lemon Madu 250 ml ada berapa?' }]], '[SELESAI]');
    await chat({ dari: ADMIN, teks: 'ok' });
    const pesan = ke(G.PRODUKSI)[0];

    const jawab = await chat({ dari: SUGENG, teks: 'ada 200 botol', grup: G.PRODUKSI, balas: kutip(pesan) });
    const diterima = ke(ADMIN).at(-1);
    assert.match(diterima.isi.text, /Balasan di grup Produksi[\s\S]*\*Sugeng:\* ada 200 botol/);
    assert.deepEqual(ke(G.PRODUKSI).at(-1).isi.react.key.id, jawab.id);
    assert.ok(lapTerakhir().dibalas_at);

    await chat({ dari: ADMIN, teks: 'keep 50 ya', balas: kutip(diterima) }, [['balas_laporan', { id: lapLib.formatId(lapTerakhir().id), teks: 'Tolong sisihkan 50 ya.' }]], '[SELESAI]');
    const balik = ke(G.PRODUKSI).at(-1);
    assert.match(balik.isi.text, /\*Megan\*[\s\S]*Tolong sisihkan 50/);
    assert.equal(balik.opsi.quoted.key.id, jawab.id, 'mengutip pesan Sugeng');
    assert.match(permintaan.at(-2).messages.at(-1).content, /ada 200 botol/);
  });

  it('balasan berupa file ikut diteruskan; obrolan lain di grup diabaikan', async () => {
    await buatPo();
    await chat({ dari: FIKRI, teks: 'ok' });
    const pesan = ke(G.PO)[0];
    kiriman = [];
    await chat({ dari: SUGENG, grup: G.PO, isi: (c) => ({ documentMessage: { fileName: 'sj.zip', mimetype: 'application/zip', fileLength: 8, contextInfo: c } }), balas: kutip(pesan) });
    assert.equal(ke(FIKRI)[0].isi.fileName, 'sj.zip');
    kiriman = [];
    await chat({ dari: SUGENG, teks: 'PO baru toko abc 24 botol lemon madu', grup: G.PO });
    await chat({ dari: SUGENG, teks: 'halo bot, PO dong', grup: G.ADMIN, tag: true });
    assert.equal(kiriman.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM entri').get().n, 0, 'dump mati');
  });
});

describe('Koreksi dan tarik', () => {
  it('koreksi laporan terkirim dikirim ulang dengan tanda KOREKSI; koreksi yang batal mengembalikan isi lama', async () => {
    await buatPo();
    await chat({ dari: FIKRI, teks: 'ok' });
    const id = lapLib.formatId(lapTerakhir().id);
    await chat({ dari: FIKRI, teks: 'eh salah, 30 botol' }, [['ubah_laporan', { id, isi: 'Lemon Madu 250 ml: 30 botol' }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'batal' });
    assert.match(lapTerakhir().isi, /24 botol/);
    assert.equal(lapTerakhir().status, 'TERKIRIM');

    await chat({ dari: FIKRI, teks: 'eh jadi 30 botol' }, [['ubah_laporan', { id, isi: 'Lemon Madu 250 ml: 30 botol' }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'ok' });
    const [asli, koreksi] = ke(G.PO);
    assert.match(koreksi.isi.text, /KOREKSI PURCHASE ORDER[\s\S]*30 botol/);
    assert.equal(koreksi.opsi.quoted.key.id, asli.id);
    assert.equal(lapTerakhir().versi, 2);
  });

  it('tarik menghapus dari grup; yang sudah lama diganti pemberitahuan batal; orang lain tidak boleh', async () => {
    await buatPo();
    await chat({ dari: FIKRI, teks: 'ok' });
    const id = lapLib.formatId(lapTerakhir().id);
    await chat({ dari: SUGENG, teks: `hapus ${id}` }, [['tarik_laporan', { id }]], 'Tidak bisa.');
    assert.equal(lapTerakhir().status, 'TERKIRIM');
    await chat({ dari: FIKRI, teks: 'salah kirim, hapus' }, [['tarik_laporan', { id }]], '[SELESAI]');
    assert.equal(ke(G.PO).at(-1).isi.delete.id, ke(G.PO)[0].id);
    assert.equal(lapTerakhir().status, 'DITARIK');

    await buatPo();
    await chat({ dari: FIKRI, teks: 'ok' });
    db.prepare("UPDATE laporan SET dikirim_at = datetime('now', '-5 days') WHERE id = ?").run(lapTerakhir().id);
    await chat({ dari: FIKRI, teks: 'hapus itu' }, [['tarik_laporan', { id: lapLib.formatId(lapTerakhir().id) }]], '[SELESAI]');
    assert.match(ke(G.PO).at(-1).isi.text, /DIBATALKAN/);
  });
});

describe('Orang dan akses', () => {
  it('nomor belum terdaftar cuma diberi tahu sekali dan tidak menyentuh model', async () => {
    const asing = '6284444444444';
    await chat({ dari: asing, teks: 'po 10 dus' });
    await chat({ dari: asing, teks: 'halo?' });
    assert.equal(ke(asing).length, 1);
    assert.match(teksKe(asing), /belum terdaftar[\s\S]*6284444444444/);
    assert.equal(permintaan.length, 0);
  });

  it('nomor samaran (LID) dicocokkan ke nomor asli', async () => {
    lidKeNomor['555@lid'] = `${FIKRI}:0@s.whatsapp.net`;
    await chat({ dari: FIKRI, remoteJid: '555@lid', teks: 'halo' }, 'Halo Fikri!');
    assert.equal(ke('555@lid').at(-1).isi.text, 'Halo Fikri!');
  });

  it('operator mendaftarkan tim growth; selain operator tidak ditawari tool itu', async () => {
    await chat({ dari: OWNER, teks: 'daftarkan 0855-5555-5555 Rani growth' }, [['atur_pengguna', { nomor: '0855-5555-5555', nama: 'Rani', tambah_peran: ['GROWTH'] }]], 'Rani sudah terdaftar.');
    assert.deepEqual(db.prepare("SELECT peran FROM pengguna_peran pp JOIN pengguna p ON p.id = pp.pengguna_id WHERE nomor = '6285555555555'").all().map((r) => r.peran), ['GROWTH']);
    assert.equal(ke('6285555555555').length, 0);
    await chat({ dari: FIKRI, teks: 'daftarkan 0812' }, [['atur_pengguna', { nomor: '081234567890', tambah_peran: ['OPERATOR'] }]], 'Maaf, tidak bisa.');
    assert.ok(!permintaan.at(-1).tools.some((t) => t.function.name === 'atur_pengguna'));
    assert.equal(db.prepare("SELECT 1 FROM pengguna WHERE nomor = '6281234567890'").get(), undefined);
    assert.ok(!permintaan.at(-1).tools.some((t) => /invoice|_do$|draft_po/.test(t.function.name)), 'tool dokumen ERP mati');
  });

  it('kendala hanya ke chat pribadi operator, dan operator bisa membalasnya', async () => {
    await chat({ dari: FIKRI, teks: 'motor mogok' }, [['siapkan_laporan', { jenis: 'KENDALA', judul: 'Motor mogok', isi: 'Motor mogok di jalan.' }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'ok' });
    assert.equal(kiriman.filter((k) => k.ke.endsWith('@g.us')).length, 0);
    assert.match(teksKe(ADMIN), /KENDALA/);
    assert.equal(ke(OWNER).length, 1);
    await chat({ dari: ADMIN, teks: 'pakai mobil', balas: kutip(ke(ADMIN)[0]) }, [['balas_laporan', { id: lapLib.formatId(lapTerakhir().id), teks: 'Pakai mobil saja.' }]], '[SELESAI]');
    assert.match(ke(FIKRI).at(-1).isi.text, /Megan[\s\S]*Pakai mobil saja/);
  });

  it('laporan pembayaran tidak terlihat oleh produksi, terlihat oleh operator', async () => {
    await chat({ dari: FIKRI, teks: 'toko maju transfer 500rb' }, [['siapkan_laporan', { jenis: 'PEMBAYARAN', judul: 'Transfer Toko Maju', isi: 'Transfer Rp 500.000' }]], '[SELESAI]');
    await chat({ dari: FIKRI, teks: 'ok' });
    const hasilTool = () => permintaan.at(-1).messages.at(-1).content;
    await chat({ dari: SUGENG, teks: 'ada pembayaran apa?' }, [['daftar_laporan', { jenis: 'PEMBAYARAN' }]], 'Kosong.');
    assert.match(hasilTool(), /"jumlah":0/);
    await chat({ dari: ADMIN, teks: 'ada pembayaran apa?' }, [['daftar_laporan', { jenis: 'PEMBAYARAN', dari: 'hari ini' }]], 'Satu.');
    assert.match(hasilTool(), /"jumlah":1/);
    await chat({ dari: SUGENG, teks: 'pembayaran?', grup: G.PRODUKSI, tag: true }, [['daftar_laporan', { jenis: 'PEMBAYARAN' }]], 'Tidak ada di sini.');
    assert.match(hasilTool(), /tidak ditampilkan di grup ini/);
  });
});

describe('Ringkasan operator', () => {
  it('berisi laporan sejak hari kerja sebelumnya dan yang belum dibalas, sekali per hari', async () => {
    const tambah = (jenis, judul, dikirim) => {
      const l = lapLib.buatLaporan(db, { jenis, judul, isi: 'x', pengirim: { nomor: FIKRI, nama: 'Fikri' } });
      db.prepare("UPDATE laporan SET status = 'TERKIRIM', dikirim_at = ? WHERE id = ?").run(dikirim, l.id);
    };
    tambah('PO', 'PO Jumat siang', '2026-12-18 05:00:00'); // Jumat 12:00 WIB, sudah masuk ringkasan Jumat
    tambah('PO', 'PO Sabtu', '2026-12-19 05:00:00');
    tambah('STOK', 'Stok LM', '2026-12-21 03:00:00');
    const senin = new Date('2026-12-21T17:00:00+07:00');
    const n = await ringkasan.kirimRingkasan(db, index._komunikasi.wa, { jam: 17, menit: 0 }, senin);
    assert.equal(n, 2); // Megan dan owner
    const teks = teksKe(ADMIN);
    assert.match(teks, /2 laporan masuk/);
    assert.match(teks, /PO Sabtu/);
    assert.doesNotMatch(teks, /PO Jumat siang/);
    assert.match(teks, /Belum dibalas:\*\n• LAP-\d+ Stok LM/);
    assert.equal(await ringkasan.kirimRingkasan(db, index._komunikasi.wa, { jam: 17, menit: 0 }, senin), 0);
  });
});

describe('Pembantu', () => {
  it('kata setuju dan batal', () => {
    for (const t of ['ok', 'Oke ya', 'kirim aja pak', 'gas!', '👍', 'ok kirim']) assert.ok(SETUJU.test(t), t);
    for (const t of ['ok tapi ganti 30', 'oke besok', 'kirim ke grup produksi', 'okra 5 kg', 'gasoline']) assert.ok(!SETUJU.test(t), t);
    assert.ok(SETUJU_LONGGAR.test('iya pak') && !SETUJU_LONGGAR.test('ya 24 botol'));
    assert.ok(BATAL.test('batalin aja') && !BATAL.test('batal yang toko maju'));
  });

  it('perbandingan angka', () => {
    assert.deepEqual(bandingkanAngka('lm 250ml dua karton, 24 botol tgl 24/12 jam 10.30', '1. Lemon Madu 250 ml: 2 karton\n2. 24 botol\nKirim: 24 Des 2026'), { baru: [], hilang: [] });
    assert.deepEqual(bandingkanAngka('setor 500rb', 'Rp 500.000'), { baru: [], hilang: [] });
    assert.deepEqual(bandingkanAngka('tf 1.260.000', 'Rp 1.206.000'), { baru: ['1.206.000'], hilang: ['1.260.000'] });
  });
});
