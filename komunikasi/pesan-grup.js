// Catatan semua pesan bot di grup, supaya bisa dicari dan dihapus lewat chat, dan rekap yang salah bisa diganti.

const { potong } = require('../utils');

const HAPUS_MAKS_JAM = 48; // setelah ini WhatsApp tidak bisa lagi menghapus pesan untuk semua orang

const keUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const batasHapus = () => keUtc(new Date(Date.now() - HAPUS_MAKS_JAM * 3600000));

/** rekap: kode rekapnya ("TUGAS_SORE:GROWTH 2026-12-29"), null untuk pesan lain. Chat pribadi tidak dicatat. */
function catat(db, chatJid, pesanId, teks, rekap = null) {
  if (!pesanId || !String(chatJid).endsWith('@g.us')) return;
  db.prepare('INSERT OR IGNORE INTO pesan_grup (chat_jid, pesan_id, teks, rekap) VALUES (?, ?, ?, ?)').run(chatJid, pesanId, potong(String(teks || ''), 1000), rekap);
}

const ambil = (db, id) => db.prepare('SELECT * FROM pesan_grup WHERE id = ?').get(id) || null;
const cari = (db, pesanId) => (pesanId && db.prepare('SELECT * FROM pesan_grup WHERE pesan_id = ?').get(pesanId)) || null;
/** Kiriman terakhir rekap ini, termasuk yang sudah dihapus. null kalau tidak tercatat. */
const cariRekap = (db, rekap) => db.prepare('SELECT * FROM pesan_grup WHERE rekap = ? ORDER BY id DESC LIMIT 1').get(rekap) || null;
const tandaiDihapus = (db, chatJid, pesanId) => db.prepare('UPDATE pesan_grup SET dihapus_at = CURRENT_TIMESTAMP WHERE chat_jid = ? AND pesan_id = ?').run(chatJid, pesanId);
const kedaluwarsa = (row) => row.created_at < batasHapus();

/** Yang masih bisa dihapus, terbaru dulu. */
function daftar(db, { chatJid, kataKunci, limit = 15 } = {}) {
  const where = ['dihapus_at IS NULL', 'created_at >= ?'];
  const val = [batasHapus()];
  if (chatJid) where.push('chat_jid = ?') && val.push(chatJid);
  if (kataKunci) where.push('teks LIKE ?') && val.push(`%${kataKunci}%`);
  return db.prepare(`SELECT * FROM pesan_grup WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...val, limit);
}

module.exports = { HAPUS_MAKS_JAM, catat, ambil, cari, cariRekap, tandaiDihapus, kedaluwarsa, daftar };
