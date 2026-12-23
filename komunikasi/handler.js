// Pintu masuk mode komunikasi. index.js menyerahkan tiap pesan masuk ke sini.
// - Chat pribadi: hanya nomor terdaftar. Isinya dirapikan, dikonfirmasi, lalu diteruskan ke grup.
// - Grup: bot cuma menanggapi balasan ke laporannya (diteruskan ke pengirim asli) dan tag. Grup di luar mapping diabaikan.

const fs = require('fs');
const lapLib = require('./laporan');
const agent = require('./agent');
const ringkasan = require('./ringkasan');
const { kabarTerkirim, kabarBatal } = require('./tools');
const { buatPengirim } = require('./pengirim');
const { BELUM_JELAS, jenisDiGrup, statusGrup, JENIS } = require('./konfig');
const { peranPengguna, normalNomor, getPengguna } = require('../erp/pengguna');
const { nomorDariJid, potong } = require('../utils');

const JEDA_MS = Number(process.env.JEDA_CHAT_DETIK ?? 5) * 1000; // tunggu pengirim selesai, supaya beberapa foto jadi satu laporan
const JEDA_MAKS_MS = 60 * 1000;
const MAKS_LAMPIRAN = 10;
const JEDA_TOLAK_MS = 6 * 3600 * 1000; // orang yang belum terdaftar cukup diberi tahu sekali per 6 jam

const PENUTUP = '(?:[\\s,]+(?:ya|yaa|aja|saja|kirim|kirimin|dong|deh|lah|pak|bu|mas|mbak|kak|gan|bos|bot|sudah|udah|bener|benar))*[\\s.!👍🙏✅]*$';
const SETUJU = new RegExp(`^(?:ok|oke+|okey|okay|kirim|kirimin|kirimkan|gas+|gaskeun|lanjut|acc|👍+)${PENUTUP}`, 'iu');
// "ya" dan "betul" bisa jadi jawaban atas pertanyaan di pratinjau, jadi hanya berlaku kalau tidak ada pertanyaan
const SETUJU_LONGGAR = new RegExp(`^(?:iya+|ya+|yes|yup|sip+|siap|betul|benar|bener|boleh|sudah benar|udah bener)${PENUTUP}`, 'iu');
const BATAL = /^(?:batal|batalin|batalkan|cancel|gak jadi|ga jadi|gajadi|nggak jadi|tidak jadi)(?:[\s,]+(?:ya|aja|saja|deh|dong|pak|bu|mas|mbak|kak))*[\s.!]*$/iu;

function buatHandler(dep) {
  const { db, getSock, media, dirLaporan, rangkaiPesan, itemDariKutipan, enqueue, kenaLimit, isOwner, namaGrup, riwayat } = dep;
  const wa = buatPengirim({ db, getSock, riwayat });
  const tunggu = new Map(); // chat pribadi -> { items, timer, mulai, terakhir }
  const ditolak = new Map();
  lapLib.pulihkanMengirim(db);

  /** WhatsApp kadang hanya memberi LID (ID samaran); cari nomor aslinya supaya pendaftaran bisa dicocokkan. */
  async function nomorAsli(jid) {
    if (!String(jid || '').endsWith('@lid')) return jid;
    try {
      const pn = await getSock().signalRepository?.lidMapping?.getPNForLID(jid);
      if (pn) return `${nomorDariJid(pn)}@s.whatsapp.net`;
    } catch (err) {
      console.error('❌ Cari nomor dari LID gagal:', err.message);
    }
    return jid;
  }

  const hapusSementara = (lampiran) => {
    for (const l of lampiran) if (l.path && !l.dipakai && fs.existsSync(l.path)) fs.unlinkSync(l.path);
  };

  // ========== CHAT PRIBADI ==========

  async function tampilkanPratinjau(jid, nomor, pratinjau) {
    for (const [id, peringatan] of pratinjau) {
      const lap = lapLib.getLaporan(db, id);
      if (![lapLib.STATUS.DRAF, lapLib.STATUS.KOREKSI].includes(lap.status)) continue;
      const teks = lapLib.kartuPratinjau(lap, { peringatan });
      await wa.kirimPribadi(nomor, teks, { jid, catat: { laporanId: id, peran: 'PRATINJAU', teks } });
    }
  }

  /** "ok" / "batal" yang jelas menunjuk satu pratinjau ditangani langsung tanpa model. true kalau tertangani. */
  async function jalanPintas({ teks, dikutip, jid, nomor }) {
    const setuju = SETUJU.test(teks);
    const batal = BATAL.test(teks);
    if (!setuju && !batal && !SETUJU_LONGGAR.test(teks)) return false;

    const draf = lapLib.drafTerbuka(db, nomor);
    const acuan = lapLib.cariPesan(db, dikutip || wa.terakhir.get(nomor));
    if (acuan?.peran !== 'PRATINJAU' || (!dikutip && draf.length !== 1)) return false;
    const lap = draf.find((d) => d.id === acuan.laporan_id);
    // yang disetujui harus pratinjau versi terakhir
    if (!lap || lapLib.pesanLaporan(db, lap.id, 'PRATINJAU').at(-1)?.pesan_id !== acuan.pesan_id) return false;
    if (!batal && (lap.jenis === BELUM_JELAS || (!setuju && lap.pertanyaan.length))) return false;

    let balasan;
    if (batal) balasan = kabarBatal(lapLib.batalkanDraf(db, lap.id));
    else {
      const r = await wa.kirimLaporan(lap.id);
      balasan = r.ok ? kabarTerkirim(r) : r.pesan;
      // gagal kirim: pratinjau ditampilkan lagi supaya "ok" berikutnya tetap jelas maksudnya
      if (!r.ok) {
        await wa.kirimPribadi(nomor, balasan, { jid });
        await tampilkanPratinjau(jid, nomor, new Map([[lap.id, []]]));
        return true;
      }
    }
    await wa.kirimPribadi(nomor, balasan, { jid });
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', balasan);
    return true;
  }

  async function prosesPribadi({ items, akhir }) {
    const jid = akhir.m.key.remoteJid;
    const senderJid = await nomorAsli(akhir.senderJid);
    const nomor = normalNomor(senderJid);
    const owner = isOwner(senderJid);
    const peran = peranPengguna(db, senderJid, { isOwner: owner });
    if (!nomor || !peran.length) {
      if (Date.now() - (ditolak.get(jid) || 0) < JEDA_TOLAK_MS) return;
      ditolak.set(jid, Date.now());
      const punyaNomor = !String(senderJid).endsWith('@lid');
      if (!punyaNomor) console.warn(`⚠️ Nomor asli untuk ${senderJid} belum diketahui, dianggap belum terdaftar.`);
      await getSock().sendMessage(jid, { text: `Halo 👋 Nomormu belum terdaftar, jadi aku belum bisa meneruskan pesanmu. Minta operator mendaftarkan kamu dulu ya${punyaNomor ? ` (nomormu: ${nomor})` : ''}.` });
      return;
    }

    const satu = items.length === 1 && !items[0].info ? items[0].teks : null;
    if (satu && (await jalanPintas({ teks: satu.trim(), dikutip: akhir.ci?.quotedMessage ? akhir.ci.stanzaId : null, jid, nomor }))) return;

    if (kenaLimit(senderJid)) {
      await wa.kirimPribadi(nomor, 'Pesan dari kamu sudah banyak sekali dalam sejam terakhir. Coba lagi sebentar lagi ya.', { jid });
      return;
    }
    getSock().sendPresenceUpdate?.('composing', jid)?.catch?.(() => {});

    const nama = getPengguna(db, nomor)?.nama || akhir.nama || nomor;
    const rujukanPesan = lapLib.cariPesan(db, akhir.ci?.quotedMessage ? akhir.ci.stanzaId : null);
    const daftar = items.map((x) => ({ ...x, nama }));
    let kutipan = null;
    if (akhir.ci?.quotedMessage && !rujukanPesan) {
      const q = itemDariKutipan(akhir.ci, jid);
      // pesan lama (misalnya foto) yang dibalas "kirim ini ke grup" ikut jadi bahan; pesan bot cuma jadi konteks
      if (akhir.balasBot) kutipan = q.teks;
      else if (!daftar.some((x) => x.id === q.id)) daftar.unshift({ ...q, nama });
    }
    const jumlahFile = daftar.filter((x) => x.info).length;
    const { bagian, lampiran } = await rangkaiPesan(daftar, daftar.length === 1, MAKS_LAMPIRAN);
    const konten = { teks: bagian.map((b) => b.teks).filter(Boolean).join('\n'), lampiran: lampiran.map((l, i) => ({ ...l, idx: i + 1 })) };
    console.log(`📩 [pribadi] ${nama}: "${potong(konten.teks, 80)}" + ${lampiran.length} lampiran`);

    const hasil = await agent.jalankan({
      db,
      wa,
      dirLaporan,
      isOwner: owner,
      peran,
      pengirim: { nomor, nama, jid: senderJid },
      konten,
      riwayat: riwayat.ambil(`lap:${nomor}`),
      rujukanPesan,
      rujukan: rujukanPesan ? lapLib.getLaporan(db, rujukanPesan.laporan_id) : null,
      kutipan,
    });

    // File yang belum masuk laporan mana pun tidak boleh hilang hanya karena model lupa atau bertanya dulu
    const nganggur = konten.lampiran.filter((l) => l.path && !l.dipakai);
    if (nganggur.length && !hasil.adaTool) {
      const lap = lapLib.buatLaporan(db, { jenis: BELUM_JELAS, judul: 'Kiriman belum diberi judul', isi: potong(konten.teks, 1500) || '(tanpa keterangan)', teksAsli: konten.teks, pertanyaan: [], pengirim: { nomor, nama } });
      lapLib.simpanFile(db, lap.id, nganggur, dirLaporan);
      hasil.pratinjau.set(lap.id, []);
    }
    hapusSementara(konten.lampiran);

    const catatan = konten.lampiran.filter((l) => !l.path && l.gagal).map((l) => `⚠️ ${l.namaAsli || l.tipe} tidak ikut: ${l.gagal}.`);
    if (jumlahFile > MAKS_LAMPIRAN) catatan.push(`⚠️ Sekali kirim maksimal ${MAKS_LAMPIRAN} file, jadi ${jumlahFile - MAKS_LAMPIRAN} file pertama tidak ikut. Kirim lagi sisanya ya.`);
    if (hasil.error) console.error('❌ Agent komunikasi error:', hasil.error);
    const gagalTotal = hasil.error && !hasil.kabar.length && !hasil.pratinjau.size && !hasil.teks;
    const teks = [...hasil.kabar, ...catatan, gagalTotal ? 'Ada kendala teknis, boleh coba kirim ulang sebentar lagi?' : hasil.teks].filter(Boolean).join('\n\n');
    if (teks) await wa.kirimPribadi(nomor, teks, { jid });
    else if (!hasil.pratinjau.size) await wa.kirimPribadi(nomor, 'Maaf, aku belum nangkep maksudnya. Boleh diulang?', { jid });
    await tampilkanPratinjau(jid, nomor, hasil.pratinjau);

    for (const f of hasil.fileDiminta) {
      try {
        await getSock().sendMessage(jid, wa.muatanFile(f));
      } catch (err) {
        console.error('❌ Kirim file lampiran gagal:', err.message);
        await wa.kirimPribadi(nomor, `File ${f.nama_asli || f.tipe} gagal dikirim.`, { jid });
      }
    }

    if (gagalTotal) return;
    const kartu = [...hasil.pratinjau.keys()].map((id) => lapLib.getLaporan(db, id)).map((l) => `[Pratinjau ${lapLib.formatId(l.id)} ditampilkan: ${l.judul}${l.pertanyaan.length ? `; ditanyakan: ${l.pertanyaan.join(' / ')}` : ''}]`);
    riwayat.simpan(`lap:${nomor}`, 'user', hasil.teksUser);
    riwayat.simpan(`lap:${nomor}`, 'assistant', [teks, ...kartu].filter(Boolean).join('\n') || '(diam)');
  }

  function selesaiMenunggu(kunci) {
    const t = tunggu.get(kunci);
    if (!t) return;
    clearTimeout(t.timer);
    tunggu.delete(kunci);
    enqueue(kunci, async () => {
      try {
        await prosesPribadi(t);
      } catch (err) {
        console.error('❌ Error proses pesan pribadi:', err);
        await getSock().sendMessage(t.akhir.m.key.remoteJid, { text: 'Ada kendala teknis, boleh coba kirim ulang?' }).catch(() => {});
      }
    });
  }

  function terimaPribadi(p) {
    const kunci = p.senderJid || p.chatJid;
    const item = { id: p.m.key.id, ts: Date.now(), nama: p.nama, replyKe: null, teks: p.teks, info: p.info, waMsg: p.m };
    const reply = !!p.ci?.quotedMessage;
    // balasan ke pesan tertentu punya konteks sendiri, jangan dicampur dengan pesan sebelumnya
    if (reply) selesaiMenunggu(kunci);
    const t = tunggu.get(kunci) || { items: [], mulai: Date.now(), timer: null };
    t.items.push(item);
    // album yang membalas pesan: cuma foto pertama yang membawa kutipannya
    t.akhir = !reply && t.akhir?.ci?.quotedMessage ? { ...p, ci: t.akhir.ci, balasBot: t.akhir.balasBot } : p;
    tunggu.set(kunci, t);
    clearTimeout(t.timer);
    const singkat = t.items.length === 1 && !p.info && (SETUJU.test(p.teks) || SETUJU_LONGGAR.test(p.teks) || BATAL.test(p.teks));
    if (!JEDA_MS || singkat || (reply && !p.info) || Date.now() - t.mulai > JEDA_MAKS_MS) selesaiMenunggu(kunci);
    else t.timer = setTimeout(() => selesaiMenunggu(kunci), JEDA_MS);
  }

  // ========== GRUP ==========

  async function prosesBalasanGrup(p, dibalas) {
    const lap = lapLib.getLaporan(db, dibalas.laporan_id);
    if (!lap || !p.m.key.id) return;
    const nomor = normalNomor(await nomorAsli(p.senderJid));
    const nama = getPengguna(db, nomor)?.nama || p.nama;
    if (nomor === lap.pengirim_nomor) {
      // pengirim menambahkan info di grup: semua sudah lihat, cukup diingat supaya balasan berikutnya tetap nyambung
      lapLib.catatPesan(db, { chatJid: p.chatJid, pesanId: p.m.key.id, laporanId: lap.id, peran: 'BALASAN', dariBot: false, penulisJid: p.m.key.participant, teks: p.teks || '[lampiran]' });
      return;
    }
    let file = null;
    let teks = p.teks;
    if (p.info) {
      const lp = await media.ambilLampiran(p.m, p.info, getSock(), { baca: false });
      if (lp.path) file = lp;
      else teks = [teks, `[${p.info.tipe} tidak bisa diteruskan: ${lp.gagal}. Lihat langsung di grup]`].filter(Boolean).join('\n');
    }
    try {
      await wa.teruskanBalasan({ lap, nama, teks, file, grupJid: p.chatJid, namaGrup: JENIS[lap.jenis]?.tujuan, pesan: p.m });
      await getSock().sendMessage(p.chatJid, { react: { text: '📨', key: p.m.key } });
      console.log(`📨 Balasan ${nama} untuk ${lapLib.formatId(lap.id)} diteruskan ke pengirim`);
    } finally {
      if (file) hapusSementara([file]);
    }
  }

  async function prosesTagGrup(p, jenis) {
    if (kenaLimit(p.senderJid)) return;
    const nama = await namaGrup(p.chatJid);
    const hasil = await agent.jalankan({
      db,
      wa,
      dirLaporan,
      isOwner: false,
      peran: [],
      grup: { jid: p.chatJid, nama, jenis },
      pengirim: { nomor: normalNomor(await nomorAsli(p.senderJid)), nama: p.nama, jid: p.senderJid },
      konten: { teks: p.teks || '(cuma men-tag)', lampiran: [] },
      riwayat: [],
    });
    if (hasil.error) console.error('❌ Agent grup error:', hasil.error);
    await getSock().sendMessage(p.chatJid, { text: hasil.teks || 'Maaf, aku belum nangkep. Untuk kirim laporan, chat pribadi ke nomor ini ya.' }, { quoted: p.m });
  }

  function terimaGrup(p) {
    const jenis = jenisDiGrup(p.chatJid);
    if (!jenis.length) return;
    const dibalas = p.ci?.quotedMessage ? lapLib.cariPesan(db, p.ci.stanzaId) : null;
    const kerja = dibalas?.chat_jid === p.chatJid ? () => prosesBalasanGrup(p, dibalas) : p.ditag ? () => prosesTagGrup(p, jenis) : null;
    if (kerja) enqueue(p.chatJid, kerja).catch((err) => console.error('❌ Error proses pesan grup:', err.message));
  }

  return {
    /** p: { m, chatJid, isGrup, senderJid, nama, teks, info, ci, ditag, balasBot } */
    terima: (p) => (p.isGrup ? terimaGrup(p) : terimaPribadi(p)),
    saatTersambung() {
      console.log('Mode: KOMUNIKASI (laporan ke grup; dump, PO, surat jalan, dan invoice dimatikan)');
      for (const s of statusGrup()) console.log(`  ${s}`);
      const j = ringkasan.jadwalkan(db, wa);
      console.log(`Ringkasan operator: ${j ? `Senin-Jumat ${String(j.jam).padStart(2, '0')}:${String(j.menit).padStart(2, '0')} WIB` : 'mati'}`);
    },
    menunggu: () => tunggu.size,
    wa,
  };
}

module.exports = { buatHandler, SETUJU, SETUJU_LONGGAR, BATAL };
