// Menghapus pesan bot di grup lewat chat, dan mengirim ulang rekap. Hanya operator (owner termasuk operator).
// Yang bisa dihapus cuma pesan bot sendiri, maksimal 48 jam setelah dikirim.

const PG = require('./pesan-grup');
const R = require('./kirim-rekap');
const lapLib = require('./laporan');
const { GRUP, TIM, jidGrup, grupUntuk } = require('./konfig');
const { formatWaktuDb, potong } = require('../utils');

const tool = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const HAPUS = tool('hapus_pesan', `Hapus pesan bot di grup untuk semua orang (rekap, pengumuman, jawaban, laporan), maksimal ${PG.HAPUS_MAKS_JAM} jam setelah dikirim. Tidak bisa menghapus pesan orang lain.`, {
  nomor: { type: 'array', items: { type: 'integer' }, description: 'Nomor pesan dari cari_pesan_grup. Kosongkan kalau yang dimaksud adalah pesan bot yang sedang dibalas (reply) pengirim.' },
});
const CARI = tool('cari_pesan_grup', 'Cari pesan bot di grup yang masih bisa dihapus, terbaru dulu, untuk mendapat nomornya.', {
  grup: { type: 'string', enum: Object.keys(GRUP) },
  kata_kunci: { type: 'string', description: 'Satu kata atau nomor yang pasti ada di pesannya, contoh "Rekap" atau "des-67".' },
});
const ULANG = tool('kirim_ulang_rekap', 'Kirim ulang daftar tugas pagi atau rekap sore terakhir ke grup timnya dengan isi terbaru. Yang lama dihapus otomatis.', {
  tim: { type: 'array', items: { type: 'string', enum: Object.keys(TIM) } },
  rekap: { type: 'string', enum: ['PAGI', 'SORE'], description: 'Kosongkan untuk yang paling baru terkirim.' },
}, ['tim']);

/** Di grup: menghapus pesan yang dibalas, dan mengirim ulang rekap grup tim itu sendiri. */
const toolsHapus = (ctx) => (!ctx.grup ? [HAPUS, CARI, ULANG] : ctx.grup.tim.length ? [HAPUS, ULANG] : [HAPUS]);

/** Hapus satu pesan bot di grup. Mengembalikan { ok, pesan }: kabar kalau berhasil, alasannya kalau tidak. */
/** dok dan pelaku ({ nomor, nama, peran }): supaya PO atau catatan batch dari laporan yang dihapus ikut dibatalkan. susulan: kabarnya. */
async function hapusDiGrup({ db, wa, nama, dok, pelaku }, { chatJid, pesanId }) {
  const tercatat = PG.cari(db, pesanId);
  if (tercatat?.dihapus_at) return { ok: false, pesan: 'Pesan itu sudah dihapus.' };
  const p = lapLib.cariPesan(db, pesanId);
  if (p?.peran === 'LAPORAN') {
    // laporan yang dihapus juga harus tercatat ditarik, supaya hilang dari daftar dan Sheets
    const r = await wa.tarikLaporan(p.laporan_id, nama);
    if (!r.ok) return r;
    const susulan = await dok?.setelahTarik(lapLib.getLaporan(db, p.laporan_id), pelaku);
    return { ok: true, susulan, pesan: r.dihapus ? `🗑️ ${lapLib.formatId(p.laporan_id)} sudah ditarik.` : `🚫 ${lapLib.formatId(p.laporan_id)} tidak bisa dihapus lagi, jadi kukirim pemberitahuan batal.` };
  }
  if (tercatat && PG.kedaluwarsa(tercatat)) return { ok: false, pesan: `Pesannya sudah lebih dari ${PG.HAPUS_MAKS_JAM} jam, WhatsApp tidak bisa menghapusnya lagi.` };
  if (!(await wa.hapusPesan(chatJid, pesanId))) return { ok: false, pesan: 'Gagal menghapus pesannya, coba lagi sebentar lagi ya.' };
  return { ok: true, pesan: '🗑️ Pesannya sudah kuhapus dari grup.' };
}

/** ctx.pesanBot: { chatJid, pesanId } pesan bot di grup yang sedang dibalas pengirim, kalau ada. */
function buatEksekutorHapus(ctx) {
  const { db, wa, pengirim } = ctx;
  const tampil = { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };

  return {
    async hapus_pesan({ nomor }) {
      const dipilih = (Array.isArray(nomor) ? nomor : [nomor]).filter((n) => n != null).map((n) => PG.ambil(db, Number(n)));
      if (dipilih.some((x) => !x)) return { error: 'Ada nomor pesan yang tidak ditemukan. Ambil nomornya dari cari_pesan_grup.' };
      const sasaran = dipilih.length ? dipilih.map((x) => ({ chatJid: x.chat_jid, pesanId: x.pesan_id })) : ctx.pesanBot ? [ctx.pesanBot] : [];
      if (!sasaran.length) return { error: `Belum jelas pesan yang mana. ${ctx.grup ? 'Minta pengirim membalas (reply) pesan bot yang mau dihapus.' : 'Cari dulu dengan cari_pesan_grup.'}` };
      const gagal = [];
      const kabar = new Set();
      for (const s of sasaran) {
        const r = await hapusDiGrup({ db, wa, nama: pengirim.nama, dok: ctx.dokHapus, pelaku: { ...pengirim, peran: ctx.peran } }, s);
        if (r.ok) kabar.add([r.pesan, r.susulan].filter(Boolean).join('\n'));
        else gagal.push(r.pesan);
      }
      ctx.kabar.push(...kabar);
      return gagal.length ? { ok: false, gagal, lanjut: 'Beri tahu pengirim.' } : tampil;
    },

    async cari_pesan_grup({ grup, kata_kunci }) {
      const chatJid = grup ? jidGrup(grup) : null;
      if (grup && !chatJid) return { error: `Grup "${grup}" tidak dikenal atau belum diatur.` };
      const namaGrup = (jid) => Object.keys(GRUP).filter((g) => jidGrup(g) === jid).map((g) => GRUP[g]).join('/') || jid;
      const rows = PG.daftar(db, { chatJid, kataKunci: String(kata_kunci || '').trim() });
      return { ok: true, hasil: rows.map((x) => `${x.id} · grup ${namaGrup(x.chat_jid)} · ${formatWaktuDb(x.created_at)} · ${potong(x.teks.replace(/\s+/g, ' '), 150)}`), ...(rows.length ? {} : { catatan: 'Tidak ada yang cocok. Pesan lama yang belum tercatat bisa dihapus dengan membalas (reply) pesannya di grup dengan "hapus".' }) };
    },

    async kirim_ulang_rekap({ tim, rekap }) {
      const boleh = ctx.grup ? ctx.grup.tim : Object.keys(TIM);
      const dipilih = [...new Set(Array.isArray(tim) ? tim : [tim])];
      if (!dipilih.length || dipilih.some((t) => !TIM[t])) return { error: `Tim yang mana: ${boleh.join(' atau ')}? Tanyakan.` };
      if (dipilih.some((t) => !boleh.includes(t))) return { error: 'Dari grup ini cuma bisa mengirim ulang rekap tim grup ini. Untuk tim lain, minta dia lewat chat pribadi.' };
      const gagal = [];
      for (const t of dipilih) {
        const r = grupUntuk(t) && R.rekapTerkirim(db, t, rekap ? [`TUGAS_${rekap}`] : undefined)[0];
        if (r) ctx.kabar.push(await R.kirimUlang(db, wa, r));
        else gagal.push(`Tidak ada rekap tim ${TIM[t].nama} dalam ${PG.HAPUS_MAKS_JAM} jam terakhir.`);
      }
      return gagal.length ? { ok: false, gagal, lanjut: 'Beri tahu pengirim.' } : tampil;
    },
  };
}

module.exports = { toolsHapus, hapusDiGrup, buatEksekutorHapus };
