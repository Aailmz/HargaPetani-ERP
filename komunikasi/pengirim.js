// Semua kiriman WA mode komunikasi: laporan ke grup atau operator, tarik laporan, dan balasan dua arah.

const fs = require('fs');
const path = require('path');
const lapLib = require('./laporan');
const { nomorDenganPeran, normalNomor, getPengguna } = require('../erp/pengguna');
const { jidDariNomor } = require('../erp/notif');
const { grupUntuk, JENIS } = require('./konfig');
const tugasLib = require('./tugas');
const siaranLib = require('./siaran');
const PG = require('./pesan-grup');
const { nomorDariJid } = require('../utils');

const MAKS_CAPTION = 1000;
const TARIK_MAKS_JAM = PG.HAPUS_MAKS_JAM;
const JEDA_MS = Number(process.env.JEDA_KIRIM_MS ?? 400);
const tunggu = (ms) => new Promise((r) => setTimeout(r, ms));

function muatanFile(f, caption) {
  const isi = fs.readFileSync(f.path);
  const mimetype = f.mimetype || undefined;
  if (f.tipe === 'gambar') return { image: isi, mimetype, caption };
  if (f.tipe === 'video') return { video: isi, mimetype, caption };
  if (f.tipe === 'voice') return { audio: isi, mimetype: mimetype || 'audio/ogg; codecs=opus', ptt: /ogg/.test(mimetype || 'ogg') };
  return { document: isi, fileName: f.nama_asli || f.namaAsli || path.basename(f.path), mimetype: mimetype || 'application/octet-stream', caption };
}

/** Awalan di riwayat untuk pesan orang lain yang diteruskan bot, supaya beda dengan ucapan bot sendiri. */
const TANDA_TERUSAN = '[Kuteruskan ke pengirim ini]';

function buatPengirim({ db, getSock, riwayat }) {
  /** Pesan bot terakhir ke tiap nomor, supaya "ok" tidak dianggap menyetujui draf yang sudah tertimpa pesan lain. */
  const terakhir = new Map();

  /** Pesan yang masuk ke chat pribadi seseorang bukan sebagai jawaban agent: ingat supaya agent paham kalau orang itu menanggapinya. */
  function masukKe(nomor, ringkas) {
    terakhir.set(normalNomor(nomor), null);
    riwayat?.simpan(`lap:${normalNomor(nomor)}`, 'assistant', `${TANDA_TERUSAN} ${ringkas}`);
  }

  async function kirimPribadi(nomor, muatan, { catat, jid } = {}) {
    const tujuan = jid || jidDariNomor(nomor);
    const r = await getSock().sendMessage(tujuan, typeof muatan === 'string' ? { text: muatan } : muatan);
    terakhir.set(normalNomor(nomor), r?.key?.id || null);
    if (catat && r?.key?.id) lapLib.catatPesan(db, { chatJid: tujuan, pesanId: r.key.id, ...catat });
    return r;
  }

  /** Hapus satu pesan bot untuk semua orang. false kalau gagal. */
  async function hapusPesan(jid, pesanId) {
    try {
      await getSock().sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id: pesanId } });
      PG.tandaiDihapus(db, jid, pesanId);
      return true;
    } catch (err) {
      console.error('❌ Hapus pesan gagal:', err.message);
      return false;
    }
  }

  /**
   * Teks + file ke satu chat. Teks jadi caption file pertama kalau muat, sisanya menyusul.
   * Melempar error hanya kalau pesan utamanya gagal; file yang gagal dihitung saja.
   */
  async function kirimPaket(jid, teks, files, opsi, saatTerkirim) {
    const urut = [...files].sort((a, b) => (a.tipe === 'voice') - (b.tipe === 'voice'));
    const gagal = [];
    const catat = (terkirim, isi) => {
      PG.catat(db, jid, terkirim?.key?.id, isi);
      saatTerkirim(terkirim, isi);
    };
    let mulai = 0;
    let utama = null;
    if (urut[0] && urut[0].tipe !== 'voice' && teks.length <= MAKS_CAPTION) {
      try {
        utama = await getSock().sendMessage(jid, muatanFile(urut[0], teks), opsi);
        mulai = 1;
      } catch (err) {
        console.error('❌ Kirim file dengan caption gagal, dicoba teks dulu:', err.message);
      }
    }
    if (!utama) utama = await getSock().sendMessage(jid, { text: teks }, opsi);
    catat(utama, teks);
    for (const f of urut.slice(mulai)) {
      await tunggu(JEDA_MS);
      try {
        catat(await getSock().sendMessage(jid, muatanFile(f)), f.nama_asli || f.namaAsli || `[${f.tipe}]`);
      } catch (err) {
        gagal.push(f.nama_asli || f.namaAsli || f.tipe);
        console.error('❌ Kirim file laporan gagal:', err.message);
      }
    }
    return { gagal };
  }

  /** tambahan(lap): teks hitungan sistem untuk pesan grup. Dipanggil setelah laporannya terkunci untuk dikirim. */
  async function kirimLaporan(id, { tambahan } = {}) {
    let lap = lapLib.getLaporan(db, id);
    if (!JENIS[lap.jenis]) return { ok: false, pesan: 'Jenis laporannya belum jelas, jadi belum tahu harus dikirim ke mana. Tanyakan dulu.' };
    const kendala = !JENIS[lap.jenis].env;
    const grup = grupUntuk(lap.jenis);
    if (!kendala && !grup) return { ok: false, pesan: `Grup ${JENIS[lap.jenis].tujuan} belum diatur di bot, jadi laporan ini belum bisa dikirim. Drafnya tetap kusimpan.` };
    const tujuan = kendala ? nomorDenganPeran(db, 'OPERATOR').filter((n) => n !== lap.pengirim_nomor).map(jidDariNomor) : [grup];
    if (!tujuan.length) return { ok: false, pesan: 'Belum ada operator lain yang terdaftar untuk menerima kendala ini.' };
    if (!lapLib.kunciKirim(db, id)) return { ok: false, pesan: `${lapLib.formatId(id)} sudah dikirim atau sudah tidak berupa draf.` };

    const koreksi = !!lap.dikirim_at;
    const versi = koreksi ? lap.versi + 1 : lap.versi;
    const files = lapLib.fileTertutup(lap) ? [] : lap.files.filter((f) => f.versi_kirim == null);
    let teks;
    try {
      teks = lapLib.teksGrup(db, lap, { koreksi, tambahan: tambahan?.(lap) });
    } catch (err) {
      lapLib.gagalKirim(db, id);
      throw err;
    }
    const lama = lapLib.pesanLaporan(db, id);
    const gagal = [];
    let sampai = 0;
    for (const jid of tujuan) {
      const kutip = koreksi ? lapLib.untukDikutip(lama.find((p) => p.chat_jid === jid)) : null;
      try {
        const r = await kirimPaket(jid, teks, files, kutip ? { quoted: kutip } : undefined, (terkirim, isi) =>
          lapLib.catatPesan(db, { chatJid: jid, pesanId: terkirim?.key?.id, laporanId: id, peran: 'LAPORAN', teks: isi }),
        );
        if (kendala) masukKe(nomorDariJid(jid), teks);
        gagal.push(...r.gagal);
        sampai++;
      } catch (err) {
        console.error(`❌ Kirim ${lapLib.formatId(id)} ke ${jid} gagal:`, err.message);
      }
    }
    if (!sampai) {
      lapLib.gagalKirim(db, id);
      return { ok: false, pesan: `${lapLib.formatId(id)} gagal terkirim (WhatsApp bermasalah). Drafnya masih ada, balas *ok* untuk coba lagi.` };
    }
    lapLib.tandaiTerkirim(db, id, kendala ? null : grup);
    db.prepare('UPDATE laporan_file SET versi_kirim = ? WHERE laporan_id = ? AND versi_kirim IS NULL').run(versi, id);
    lap = lapLib.getLaporan(db, id);
    return { ok: true, laporan: lap, koreksi, gagal };
  }

  /** Hapus laporan dari grup; kalau sudah terlalu lama, kirim pemberitahuan pembatalan. */
  async function tarikLaporan(id, olehNama) {
    const lap = lapLib.getLaporan(db, id);
    if (![lapLib.STATUS.TERKIRIM, lapLib.STATUS.KOREKSI].includes(lap?.status)) return { ok: false, pesan: `${lapLib.formatId(id)} tidak sedang terkirim, jadi tidak ada yang ditarik.` };
    const umurJam = (Date.now() - new Date(`${lap.dikirim_at.replace(' ', 'T')}Z`)) / 3600000;
    const bisaHapus = umurJam < TARIK_MAKS_JAM;
    const pesan = lapLib.pesanLaporan(db, id);
    let berhasil = 0;
    if (bisaHapus) {
      for (const p of pesan) if (await hapusPesan(p.chat_jid, p.pesan_id)) berhasil++;
    }
    if (berhasil < pesan.length) {
      const perChat = new Map(pesan.map((p) => [p.chat_jid, p]).reverse());
      for (const [jid, p] of perChat) await kirimPaket(jid, `🚫 *DIBATALKAN* · ${lapLib.formatId(id)}\n${lap.judul}\nDibatalkan oleh ${olehNama}. Abaikan laporan ini.`, [], { quoted: lapLib.untukDikutip(p) }, () => {});
    }
    db.prepare(`UPDATE laporan SET status = 'DITARIK', isi_lama_json = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(id);
    return { ok: true, dihapus: berhasil === pesan.length };
  }

  /** Balasan orang di grup diteruskan ke pengirim laporan aslinya. File diteruskan tanpa dibaca. */
  async function teruskanBalasan({ lap, nama, teks, file, grupJid, namaGrup, pesan }) {
    const isi = [`💬 *Balasan di ${namaGrup ? `grup ${namaGrup}` : 'grup'}* · ${lapLib.formatId(lap.id)}\n${lap.judul}`, `*${nama}:* ${teks || (file ? `[${lapLib.ringkasFile([file])}]` : '')}`, '_Balas pesan ini kalau mau menjawab di grup._'].join('\n\n');
    const jid = jidDariNomor(lap.pengirim_nomor);
    lapLib.catatPesan(db, { chatJid: grupJid, pesanId: pesan.key.id, laporanId: lap.id, peran: 'BALASAN', dariBot: false, penulisJid: pesan.key.participant, teks: teks || '[lampiran]' });
    await kirimPaket(jid, isi, file ? [file] : [], undefined, (terkirim, t) => lapLib.catatPesan(db, { chatJid: jid, pesanId: terkirim?.key?.id, laporanId: lap.id, peran: 'BALASAN', teks: t, balasKe: pesan.key.id }));
    masukKe(lap.pengirim_nomor, isi);
    db.prepare('UPDATE laporan SET dibalas_at = COALESCE(dibalas_at, CURRENT_TIMESTAMP) WHERE id = ?').run(lap.id);
  }

  /**
   * Balasan dari chat pribadi. Pengirim laporan menjawab ke grup (atau operator untuk KENDALA),
   * orang lain (operator dsb.) menjawab ke pengirim laporan.
   */
  async function balas({ lap, dariNomor, teks, files = [], pesanPribadi }) {
    const nama = getPengguna(db, dariNomor)?.nama || (dariNomor === lap.pengirim_nomor ? lapLib.namaPengirim(db, lap) : dariNomor);
    const milikSendiri = dariNomor === lap.pengirim_nomor;
    const isi = `💬 *${nama}* · ${lapLib.formatId(lap.id)}\n${lap.judul}\n\n${teks}`;
    if (milikSendiri) {
      const kiriman = lapLib.pesanLaporan(db, lap.id);
      const tujuan = [...new Set(kiriman.map((p) => p.chat_jid))];
      if (!tujuan.length) return { ok: false, pesan: `${lapLib.formatId(lap.id)} belum terkirim ke mana pun.` };
      const dijawab = lapLib.cariPesan(db, pesanPribadi?.balas_ke);
      for (const jid of tujuan) {
        const kutip = lapLib.untukDikutip(dijawab?.chat_jid === jid ? dijawab : kiriman.find((p) => p.chat_jid === jid));
        await kirimPaket(jid, isi, files, { quoted: kutip }, (r, t) => lapLib.catatPesan(db, { chatJid: jid, pesanId: r?.key?.id, laporanId: lap.id, peran: 'BALASAN', teks: t }));
      }
      return { ok: true, tujuan: lap.grup_jid ? `grup ${JENIS[lap.jenis].tujuan}` : 'operator' };
    }
    const jid = jidDariNomor(lap.pengirim_nomor);
    await kirimPaket(jid, isi, files, undefined, (r, t) => lapLib.catatPesan(db, { chatJid: jid, pesanId: r?.key?.id, laporanId: lap.id, peran: 'BALASAN', teks: t }));
    masukKe(lap.pengirim_nomor, isi);
    db.prepare('UPDATE laporan SET dibalas_at = COALESCE(dibalas_at, CURRENT_TIMESTAMP) WHERE id = ?').run(lap.id);
    return { ok: true, tujuan: lapLib.namaPengirim(db, lap) };
  }

  /**
   * Pesan pribadi soal tugas. Diingat di riwayat dan ditautkan ke tugasnya, jadi "selesai" langsung nyambung.
   * `tanya`: ID tugas yang persetujuan tenggatnya ditanyakan di pesan ini, supaya "setuju" juga nyambung.
   * Mengembalikan { gagal: [nama file yang tidak terkirim] }, atau false kalau pesannya sendiri gagal.
   */
  async function kirimTugas(nomor, teks, ids, { tanya = [], files = [] } = {}) {
    const jid = jidDariNomor(nomor);
    let r = null;
    try {
      const { gagal } = await kirimPaket(jid, teks, files, undefined, (terkirim) => {
        r = r || terkirim;
        tugasLib.catatPesan(db, jid, terkirim?.key?.id, ids);
      });
      for (const f of files) f.ikut = true;
      terakhir.set(normalNomor(nomor), r?.key?.id || null);
      riwayat?.simpan(`lap:${normalNomor(nomor)}`, 'assistant', files.length ? `${teks}\n[lampiran: ${lapLib.ringkasFile(files)}]` : teks);
      for (const id of ids) db.prepare('UPDATE tugas SET dikabari = 1 WHERE id = ? AND untuk_nomor = ?').run(id, normalNomor(nomor));
      for (const id of tanya) db.prepare('UPDATE tugas SET pesan_tanya = ? WHERE id = ?').run(r?.key?.id || null, id);
      await tunggu(JEDA_MS);
      return { gagal };
    } catch (err) {
      console.error(`❌ Pesan tugas ke ${nomor} gagal:`, err.message);
      return false;
    }
  }

  /** Kirim siaran ke tujuan yang belum menerimanya. Kalau ada yang gagal, statusnya tetap DRAF supaya bisa dicoba lagi ke situ saja. */
  async function kirimSiaran(id) {
    const s = siaranLib.getSiaran(db, id);
    const sudah = new Set(siaranLib.pesanTerkirim(db, id).map((x) => x.sasaran));
    const berhasil = [];
    const gagal = [];
    const fileGagal = new Set();
    for (const k of s.pesan.flatMap((p) => siaranLib.kiriman(db, s, p))) {
      if (k.sasaran.every((x) => sudah.has(x))) continue;
      if (berhasil.length || gagal.length) await tunggu(JEDA_MS * 4); // jangan membanjiri WhatsApp
      try {
        if (!k.jid) throw new Error('ID grup belum diisi');
        const r = await kirimPaket(k.jid, k.teks, s.files, undefined, (terkirim) => siaranLib.catatPesan(db, id, k.sasaran, k.jid, terkirim?.key?.id));
        if (k.nomor) masukKe(k.nomor, k.teks);
        r.gagal.forEach((f) => fileGagal.add(f));
        berhasil.push(...k.sasaran);
      } catch (err) {
        console.error(`❌ Siaran ${siaranLib.formatId(id)} ke ${k.jid || k.sasaran} gagal:`, err.message);
        gagal.push(...k.sasaran);
      }
    }
    console.log(`📢 Siaran ${siaranLib.formatId(id)}: ${berhasil.length} tujuan terkirim, ${gagal.length} gagal`);
    if (!gagal.length) db.prepare("UPDATE siaran SET status = 'TERKIRIM', dikirim_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
    return { siaran: siaranLib.getSiaran(db, id), berhasil, gagal, fileGagal: [...fileGagal] };
  }

  async function tarikSiaran(id) {
    const rows = siaranLib.pesanTerkirim(db, id);
    const nama = siaranLib.formatId(id);
    if (!rows.length || siaranLib.getSiaran(db, id).status === siaranLib.STATUS.DITARIK) return { error: `${nama} tidak sedang terkirim, jadi tidak ada yang ditarik.` };
    const batas = Date.now() - TARIK_MAKS_JAM * 3600000;
    if (rows.some((x) => Date.parse(`${x.created_at.replace(' ', 'T')}Z`) < batas)) return { error: `${nama} sudah lebih dari ${TARIK_MAKS_JAM} jam, WhatsApp tidak bisa menghapusnya lagi. Tawarkan mengirim siaran ralat.` };
    const gagal = new Set();
    // di mode percobaan satu pesan mewakili beberapa grup, cukup dihapus sekali
    for (const x of new Map(rows.map((r) => [`${r.chat_jid} ${r.pesan_id}`, r])).values()) {
      if (await hapusPesan(x.chat_jid, x.pesan_id)) await tunggu(JEDA_MS);
      else gagal.add(x.sasaran);
    }
    db.prepare("UPDATE siaran SET status = 'DITARIK' WHERE id = ?").run(id);
    return { gagal: [...gagal] };
  }

  /** Nomor -> JID untuk men-tag di grup ini. Grup model baru memakai LID, jadi diambil dari daftar anggotanya. */
  async function anggotaGrup(grupJid) {
    try {
      const meta = await getSock().groupMetadata(grupJid);
      return new Map((meta.participants || []).map((p) => [nomorDariJid(p.phoneNumber || p.id), p.id]));
    } catch (err) {
      console.error('❌ Ambil anggota grup gagal, daftar dikirim tanpa tag:', err.message);
      return new Map();
    }
  }

  /** Teks biasa ke grup, tercatat supaya bisa dihapus lewat chat. */
  async function kirimGrup(grupJid, teks) {
    const r = await getSock().sendMessage(grupJid, { text: teks });
    PG.catat(db, grupJid, r?.key?.id, teks);
  }

  /** rekap: kode rekapnya, supaya nanti bisa diganti (lihat kirim-rekap.js). */
  async function kirimDaftarTugas(grupJid, { teks, mentions, ids }, rekap) {
    const r = await getSock().sendMessage(grupJid, { text: teks, mentions });
    PG.catat(db, grupJid, r?.key?.id, teks, rekap);
    tugasLib.catatPesan(db, grupJid, r?.key?.id, ids);
  }

  return { terakhir, kirimTugas, kirimSiaran, tarikSiaran, anggotaGrup, kirimGrup, kirimDaftarTugas, hapusPesan, kirimPribadi, kirimLaporan, tarikLaporan, teruskanBalasan, balas, muatanFile };
}

module.exports = { buatPengirim, TANDA_TERUSAN };
