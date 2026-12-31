// Alat bantu tes mode komunikasi: pesan WA palsu masuk lewat index.js, model AI diganti skrip.
// Harus di-require paling awal karena mengatur env dan folder data sementara.
const os = require('os');
const fs = require('fs');
const path = require('path');

// Node 22 salah membaca hasil tes kalau log berawalan emoji menempel di belakangnya ("Unable to deserialize cloned data").
// Lewat stderr tidak tercampur.
console.log = console.error;

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'komunikasi-'));
const G = { PO: '1@g.us', PRODUKSI: '2@g.us', DELIVERY: '3@g.us', KEUANGAN: '4@g.us', CANVASSING: '5@g.us', GROWTH: '6@g.us', ADMIN: '9@g.us' };
Object.assign(process.env, {
  DUMP_DATA_DIR: DIR, MODE_BOT: 'komunikasi', JEDA_CHAT_DETIK: '0.03', JEDA_KIRIM_MS: '0', JAM_TUGAS_PAGI: '', JAM_TUGAS_SORE: '', RINGKASAN_OPERATOR: '',
  OWNER_JID: '6280000000000@s.whatsapp.net', ERP_USERS: '', DUMP_SHEETS: 'off', SHEET_DATA_ID: '', DRIVE_FOTO_URL: '', DRIVE_FOTO_KUNCI: '', GOOGLE_SERVICE_ACCOUNT_PATH: '', GOOGLE_SPREADSHEET_ID: '',
  AI_API_KEY: 'x', AI_BASE_URL: 'http://127.0.0.1:9', AI_MODEL: 'x', AI_AUDIO_MODEL: '', GRUP_UJI: '', DOKUMEN_ERP: 'off', DIR_DOKUMEN: path.join(DIR, 'dokumen'), MAX_DUMP_PER_JAM: '1000',
  GRUP_PO: G.PO, GRUP_PRODUKSI: G.PRODUKSI, GRUP_DELIVERY: G.DELIVERY, GRUP_KEUANGAN: G.KEUANGAN, GRUP_CANVASSING: G.CANVASSING, GRUP_GROWTH: G.GROWTH,
});

const assert = require('node:assert/strict');
const { db } = require('../db');
const agentLama = require('../agent');
const media = require('../media');
const index = require('../index');
const { aturPengguna } = require('../erp/pengguna');

const FIKRI = '6281111111111';
const SUGENG = '6282222222222';
const ADMIN = '6283333333333';
const OWNER = '6280000000000';
const jid = (n) => `${n}@s.whatsapp.net`;

let urut = 0;
const S = {
  kiriman: [],
  naskah: [], // jawaban model berikutnya: teks, atau [[tool, argumen], ...]
  permintaan: [],
  gagalKe: null,
  gagalFile: false,
  lidKeNomor: {},
  anggota: {}, // grup -> participants dari groupMetadata
};

const sock = {
  user: { id: '6289999999999:1@s.whatsapp.net', lid: '777:1@lid' },
  async sendMessage(ke, isi, opsi) {
    if (S.gagalKe === ke && !isi.react) throw new Error('putus');
    if (S.gagalFile && isi.document) throw new Error('file ditolak');
    const key = { id: `BOT${++urut}`, remoteJid: ke, fromMe: true };
    S.kiriman.push({ ke, isi, opsi, id: key.id });
    return { key };
  },
  async sendPresenceUpdate() {},
  async groupMetadata(x) { return { subject: `Grup ${x}`, participants: S.anggota[x] || [] }; },
  signalRepository: { lidMapping: { getPNForLID: async (l) => S.lidKeNomor[l] || null } },
};
index._setSock(sock);
media._setDownloader(async () => Buffer.from('isi file'));
agentLama._setClient({
  chat: { completions: { create: async (p) => {
    S.permintaan.push(JSON.parse(JSON.stringify(p)));
    const langkah = S.naskah.shift();
    if (langkah === undefined) throw new Error('S.naskah habis');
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

function masuk({ dari, teks, grup, balas, tag, sebut = [], isi, remoteJid, alt }) {
  const id = `WA${++urut}`;
  const contextInfo = { ...(balas || {}), mentionedJid: [...(tag ? [sock.user.id] : []), ...sebut] };
  const message = isi ? isi(contextInfo) : { extendedTextMessage: { text: teks, contextInfo } };
  const key = grup ? { remoteJid: grup, participant: jid(dari), id } : { remoteJid: remoteJid || jid(dari), id, ...(alt ? { remoteJidAlt: alt } : {}) };
  index.tanganiPesan({ key, message, pushName: `WA ${dari}` });
  return { id, teks };
}
const dokumen = (nama, caption = '') => () => ({ documentMessage: { fileName: nama, mimetype: 'application/zip', fileLength: 8, caption } });
const foto = (caption = '') => (contextInfo) => ({ imageMessage: { mimetype: 'image/jpeg', fileLength: 8, caption, contextInfo } });
const suara = () => ({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', fileLength: 8, ptt: true } });

const chat = async (p, ...langkah) => {
  S.naskah.push(...langkah);
  const m = masuk(p);
  await reda();
  assert.equal(S.naskah.length, 0, 'semua S.naskah model terpakai');
  return m;
};
const ke = (x) => S.kiriman.filter((k) => k.ke === (x.includes('@') ? x : jid(x)));
const teksKe = (x) => ke(x).map((k) => k.isi.text || k.isi.caption || '').join('\n~~\n');
function siapkan() {
  db.pragma('foreign_keys = OFF'); // tabel dokumen saling merujuk
  for (const t of ['invoice', 'pembayaran_alokasi', 'pembayaran', 'kwitansi', 'kartu_pesan', 'pesan_rutin', 'pengiriman_item', 'pengiriman', 'pesanan_pesan', 'pesanan_event', 'pesanan_item', 'pesanan', 'nomor_urut', 'toko_alias', 'toko', 'produk_alias', 'produk', 'catat_sheets', 'jadwal_tetap', 'jadwal_khusus', 'siaran_pesan', 'siaran', 'tugas_file', 'tugas_pesan', 'pesan_grup', 'tugas', 'laporan_pesan', 'laporan_file', 'laporan', 'chat_history', 'pengguna_peran', 'pengguna', 'pengingat_log']) db.prepare(`DELETE FROM ${t}`).run();
  db.pragma('foreign_keys = ON');
  aturPengguna(db, { nomor: FIKRI, nama: 'Fikri', tambah_peran: ['SALES'] });
  aturPengguna(db, { nomor: SUGENG, nama: 'Sugeng', tambah_peran: ['PRODUKSI'] });
  aturPengguna(db, { nomor: ADMIN, nama: 'Megan', tambah_peran: ['OPERATOR'] });
  Object.assign(S, { kiriman: [], naskah: [], permintaan: [], gagalKe: null, gagalFile: false, anggota: {} });
  process.env.GRUP_UJI = '';
}
function bereskan() {
  db.close();
  fs.rmSync(DIR, { recursive: true, force: true });
}

module.exports = { S, DIR, G, FIKRI, SUGENG, ADMIN, OWNER, jid, db, index, aturPengguna, reda, kutip, masuk, dokumen, foto, suara, chat, ke, teksKe, siapkan, bereskan };
