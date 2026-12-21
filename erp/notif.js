// Kirim pesan pribadi ke orang berdasarkan peran. Pengirim WA disuntik dari index.js
// (atau dari test), jadi modul ERP tidak bergantung langsung ke socket Baileys.

const { nomorDenganPeran, normalNomor } = require('./pengguna');

let pengirim = null; // async (jid, teks) => pesan terkirim ({ key: { id } })
let pengirimFile = null; // async (jid, filePath) => pesan terkirim

function setPengirim(fn) {
  pengirim = typeof fn === 'function' ? fn : null;
}

function setPengirimFile(fn) {
  pengirimFile = typeof fn === 'function' ? fn : null;
}

/** Kirim file (PDF) ke satu nomor. Gagal kirim tidak menggagalkan proses yang memanggil. */
async function kirimFileKeNomor(nomor, filePath) {
  if (!pengirimFile || !filePath || !normalNomor(nomor)) return null;
  const jid = jidDariNomor(nomor);
  try {
    const terkirim = await pengirimFile(jid, filePath);
    return { nomor: normalNomor(nomor), jid, pesanId: terkirim?.key?.id || null };
  } catch (err) {
    console.error(`❌ Kirim file ke ${nomor} gagal:`, err.message);
    return null;
  }
}

function jidDariNomor(nomor) {
  return `${normalNomor(nomor)}@s.whatsapp.net`;
}

/** Kirim ke satu nomor. Gagal kirim tidak menggagalkan proses yang memanggil. */
async function kirimKeNomor(nomor, teks) {
  if (!pengirim || !normalNomor(nomor)) return null;
  const jid = jidDariNomor(nomor);
  try {
    const terkirim = await pengirim(jid, teks);
    return { nomor: normalNomor(nomor), jid, pesanId: terkirim?.key?.id || null };
  } catch (err) {
    console.error(`❌ Notifikasi ke ${nomor} gagal:`, err.message);
    return null;
  }
}

/**
 * Kirim ke semua orang dengan peran tertentu (satu orang cukup sekali walau punya banyak peran).
 * `kecuali`: nomor yang tidak perlu dikirimi, biasanya orang yang memicu aksi itu sendiri.
 */
async function kirimKePeran(db, daftarPeran, teks, opts = {}) {
  const peran = Array.isArray(daftarPeran) ? daftarPeran : [daftarPeran];
  const kecuali = new Set((opts.kecuali || []).map(normalNomor).filter(Boolean));
  const tujuan = new Set();
  for (const p of peran) for (const n of nomorDenganPeran(db, p)) if (!kecuali.has(n)) tujuan.add(n);
  const hasil = [];
  for (const n of tujuan) {
    const r = await kirimKeNomor(n, teks);
    if (r) hasil.push(r);
  }
  return hasil;
}

module.exports = { setPengirim, setPengirimFile, kirimKeNomor, kirimFileKeNomor, kirimKePeran, jidDariNomor };
