// Pintu masuk mode komunikasi. index.js menyerahkan tiap pesan masuk ke sini.
// - Chat pribadi: hanya nomor terdaftar. Isinya dirapikan, dikonfirmasi, lalu diteruskan ke grup.
// - Grup: bot cuma menanggapi balasan ke laporannya (diteruskan ke pengirim asli) dan tag. Grup di luar mapping diabaikan.

const fs = require('fs');
const lapLib = require('./laporan');
const agent = require('./agent');
const T = require('./tugas');
const SR = require('./siaran');
const { selesaikan, jawabTenggat } = require('./tugas-tools');
const { kabarSiaran, batalkan } = require('./siaran-tools');
const { buatJadwal } = require('./jadwal');
const { hapusDiGrup } = require('./hapus-pesan');
const PG = require('./pesan-grup');
const { kabarTerkirim, kabarBatal } = require('./tools');
const { buatPengirim } = require('./pengirim');
const { buatPencatat } = require('./catat-sheets');
const { buatPengunggah } = require('./unggah-drive');
const { buatDokumen, SURAT_JALAN } = require('./dokumen');
const { KWITANSI } = require('./bayar');
const { BELUM_JELAS, jenisDiGrup, timDiGrup, statusGrup, dokumenAktif, JENIS } = require('./konfig');
const { peranPengguna, punyaPeran, normalNomor, getPengguna } = require('../erp/pengguna');
const { nomorDariJid, potong } = require('../utils');

const JEDA_MS = Number(process.env.JEDA_CHAT_DETIK ?? 5) * 1000; // tunggu pengirim selesai, supaya beberapa foto jadi satu laporan
const JEDA_MAKS_MS = 60 * 1000;
const MAKS_LAMPIRAN = 10;
const SIMPAN_FILE_GRUP_MS = 3600 * 1000;
const JEDA_TOLAK_MS = 6 * 3600 * 1000; // orang yang belum terdaftar cukup diberi tahu sekali per 6 jam

const PENUTUP = '(?:[\\s,]+(?:ya|yaa|aja|saja|kirim|kirimin|dong|deh|lah|pak|bu|mas|mbak|kak|gan|bos|bot|sudah|udah|bener|benar))*[\\s.!👍🙏✅]*$';
const SETUJU = new RegExp(`^(?:ok|oke+|okey|okay|kirim|kirimin|kirimkan|gas+|gaskeun|lanjut|acc|👍+)${PENUTUP}`, 'iu');
// "ya" dan "betul" bisa jadi jawaban atas pertanyaan di pratinjau, jadi hanya berlaku kalau tidak ada pertanyaan
const SETUJU_LONGGAR = new RegExp(`^(?:iya+|ya+|yes|yup|sip+|siap|betul|benar|bener|boleh|sudah benar|udah bener)${PENUTUP}`, 'iu');
const BATAL = /^(?:batal|batalin|batalkan|cancel|gak jadi|ga jadi|gajadi|nggak jadi|tidak jadi)(?:[\s,]+(?:ya|aja|saja|deh|dong|pak|bu|mas|mbak|kak))*[\s.!]*$/iu;
const SELESAI = new RegExp(`^(?:${T.POLA_NOMOR}\\s+)?(?:selesai|done|beres|kelar|(?:sudah|udah|dah)(?:\\s+(?:selesai|beres|kelar))?)${PENUTUP}`, 'iu');
// balasan ke pesan bot di grup
const HAPUS = /^(?:tolong\s+)?hapus(?:in|kan)?(?:[\s,]+(?:pesan|pesannya|rekap|rekapnya|yang|ini|itu|aja|saja|ya|dong|deh|tolong|bot|pak|bu|mas|mbak|kak))*[\s.!🙏]*$/iu;
// jawaban atas "Setuju dengan tenggat ini?"
const KATA_SETUJU = '(?:setuju|sepakat|sanggup|bisa|deal|ok|oke+|okey|okay|siap|sip+|iya+|ya+|yes|yup|boleh|acc|gas+|aman|👍+)';
const SETUJU_TENGGAT = new RegExp(`^${KATA_SETUJU}(?:[\\s,]+${KATA_SETUJU})*${PENUTUP}`, 'iu');

function buatHandler(dep) {
  const { db, getSock, media, dirLaporan, rangkaiPesan, itemDariKutipan, enqueue, kenaLimit, isOwner, namaGrup, riwayat } = dep;
  const wa = buatPengirim({ db, getSock, riwayat });
  const dokumen = buatDokumen({ db, wa, riwayat });
  const dokNyala = () => (dokumenAktif() ? dokumen : null);
  const jadwal = buatJadwal({ db, wa });
  const pencatat = buatPencatat({ db });
  const pengunggah = buatPengunggah({ db });
  const tunggu = new Map(); // chat pribadi -> { items, timer, mulai, terakhir }
  const ditolak = new Map();
  const fileGrup = new Map(); // pertanyaan bot di grup -> file yang menunggu jawabannya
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

  /** File yang menyusul balasan bot, misalnya PDF surat jalan. */
  async function kirimFile(jid, nomor, files) {
    for (const f of files) {
      try {
        await getSock().sendMessage(jid, wa.muatanFile(f));
      } catch (err) {
        console.error('❌ Kirim file lampiran gagal:', err.message);
        await wa.kirimPribadi(nomor, `File ${f.nama_asli || f.tipe} gagal dikirim.`, { jid });
      }
    }
  }

  /** Balasan yang membahas PO, invoice, atau pembayaran diingat, supaya "surat jalan" sesudahnya jelas untuk PO yang mana. */
  async function kabarkanPo(jid, nomor, teks, { files = [], pesananIds, tanya, kartu }) {
    const r = await wa.kirimPribadi(nomor, teks, { jid });
    dokumen.ingat(jid, r?.key?.id, { pesananIds, tanya, kartu });
    await kirimFile(jid, nomor, files);
  }

  async function tampilkanPratinjau(jid, nomor, pratinjau, peran) {
    for (const [id, peringatan] of pratinjau) {
      const lap = lapLib.getLaporan(db, id);
      if (![lapLib.STATUS.DRAF, lapLib.STATUS.KOREKSI].includes(lap.status)) continue;
      const d = dokNyala()?.bagianPratinjau(lap, peran);
      const teks = lapLib.kartuPratinjau(lap, { peringatan: [...(d?.peringatan || []), ...peringatan], rincian: d?.rincian });
      await wa.kirimPribadi(nomor, teks, { jid, catat: { laporanId: id, peran: 'PRATINJAU', teks } });
    }
  }

  /** "ok" / "batal" yang jelas menunjuk satu pratinjau ditangani langsung tanpa model. true kalau tertangani. */
  async function jalanPintas({ teks, dikutip, jid, nomor, nama, peran }) {
    const setuju = SETUJU.test(teks);
    const batal = BATAL.test(teks);
    if (!setuju && !batal && !SETUJU_LONGGAR.test(teks)) return false;

    const draf = lapLib.drafTerbuka(db, nomor);
    const acuan = lapLib.cariPesan(db, dikutip || wa.terakhir.get(nomor));
    if (acuan?.peran !== 'PRATINJAU') return false;
    let lap = draf.find((d) => d.id === acuan.laporan_id);
    if (!dikutip && draf.length !== (lap ? 1 : 0)) return false;
    if (!lap && punyaPeran(peran, 'OPERATOR')) {
      // operator membetulkan laporan orang lain
      const lain = lapLib.getLaporan(db, acuan.laporan_id);
      if (lain.status === lapLib.STATUS.KOREKSI) lap = lain;
    }
    // yang disetujui harus pratinjau versi terakhir
    if (!lap || lapLib.pesanLaporan(db, lap.id, 'PRATINJAU').at(-1)?.pesan_id !== acuan.pesan_id) return false;
    if (!batal && (lap.jenis === BELUM_JELAS || (!setuju && (lap.pertanyaan.length || dokNyala()?.bagianPratinjau(lap, peran)?.menahan)))) return false;

    let balasan;
    let susulan = {};
    if (batal) balasan = kabarBatal(lapLib.batalkanDraf(db, lap.id));
    else {
      const r = await wa.kirimLaporan(lap.id, { tambahan: dokNyala()?.untukGrup });
      balasan = r.ok ? kabarTerkirim(r) : r.pesan;
      // gagal kirim: pratinjau ditampilkan lagi supaya "ok" berikutnya tetap jelas maksudnya
      if (!r.ok) {
        await wa.kirimPribadi(nomor, balasan, { jid });
        await tampilkanPratinjau(jid, nomor, new Map([[lap.id, []]]), peran);
        return true;
      }
      susulan = (await dokNyala()?.setelahKirim(r.laporan, { nomor, nama, peran })) || {};
      balasan = [balasan, ...(susulan.kabar || [])].join('\n\n');
    }
    await kabarkanPo(jid, nomor, balasan, susulan);
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', balasan);
    return true;
  }

  /** "ok", "surat jalan", "kwitansi", atau pilihan driver yang jelas menunjuk kartu terakhir (atau yang dibalas). true kalau tertangani. */
  async function pesananCepat({ teks, dikutip, jid, nomor, nama, peran }) {
    const mintaDok = SURAT_JALAN.test(teks) || KWITANSI.test(teks);
    const setuju = SETUJU.test(teks) || SETUJU_LONGGAR.test(teks);
    const pesanId = dikutip || wa.terakhir.get(nomor);
    const pilihDriver = dokumen.bisaDriver(pesanId, teks);
    if (!dokNyala() || (!mintaDok && !setuju && !pilihDriver)) return false;
    // ada draf laporan yang juga menunggu "ok": biar model yang memastikan maksudnya
    if (!mintaDok && !pilihDriver && !dikutip && lapLib.drafTerbuka(db, nomor).length) return false;
    const h = await dokumen.cepat({ teks, setuju, pesanId, pelaku: { nomor, nama, peran } });
    if (!h) return false;
    const balasan = h.kabar.join('\n\n') || h.r.pesan;
    await kabarkanPo(jid, nomor, balasan, h);
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', balasan);
    return true;
  }

  /** Kirim ke owner dan ingat pesannya sebagai yang dijawab "ok" untuk siaran ini. */
  async function tampilkanSiaran(jid, nomor, id, teks) {
    const r = await wa.kirimPribadi(nomor, teks, { jid });
    SR.perbarui(db, id, { pratinjau_id: r?.key?.id || null });
  }

  /** "ok" / "batal" yang jelas menunjuk pratinjau siaran terakhir. true kalau tertangani. */
  async function siaranCepat({ teks, dikutip, jid, nomor }) {
    const batal = BATAL.test(teks);
    if (!batal && !SETUJU.test(teks) && !SETUJU_LONGGAR.test(teks)) return false;
    const s = SR.drafTerbuka(db, nomor);
    if (!s?.pratinjau_id || s.pratinjau_id !== (dikutip || wa.terakhir.get(nomor))) return false;
    // ada draf laporan yang juga menunggu "ok": biar model yang memastikan maksudnya
    if (!dikutip && lapLib.drafTerbuka(db, nomor).length) return false;
    const kabar = batal ? batalkan(db, s) : kabarSiaran(db, await wa.kirimSiaran(s.id));
    await tampilkanSiaran(jid, nomor, s.id, kabar);
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', kabar);
    return true;
  }

  /** "selesai" sebagai jawaban atas pesan tentang satu tugas miliknya. true kalau tertangani. */
  async function tugasSelesai({ teks, dikutip, jid, nomor, nama }) {
    if (!SELESAI.test(teks)) return false;
    const acuan = T.cariByPesan(db, dikutip || wa.terakhir.get(nomor)).filter((t) => T.terbuka(t) && t.untuk_nomor === nomor);
    const disebut = teks.match(new RegExp(`^${T.POLA_NOMOR}`, 'i'));
    if (acuan.length !== 1 || (disebut && T.cariNomor(db, disebut[0])?.id !== acuan[0].id)) return false;
    const balasan = await selesaikan({ db, wa, pengirim: { nomor, nama } }, acuan);
    await wa.kirimPribadi(nomor, balasan, { jid });
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', balasan);
    return true;
  }

  /** "setuju" sebagai jawaban atas pertanyaan tenggat yang terakhir dikirim. true kalau tertangani. */
  async function tenggatSetuju({ teks, dikutip, jid, nomor, nama }) {
    // ada draf laporan yang juga menunggu "ok": biar model yang memastikan maksudnya
    if (!SETUJU_TENGGAT.test(teks) || (!dikutip && lapLib.drafTerbuka(db, nomor).length)) return false;
    const pesan = dikutip || wa.terakhir.get(nomor);
    const acuan = T.cariByPesan(db, pesan).filter((t) => t.pesan_tanya === pesan && T.giliran(t) === nomor);
    if (acuan.length !== 1) return false;
    const r = await jawabTenggat({ db, wa, pengirim: { nomor, nama } }, acuan[0], { setuju: true });
    if (r.error) return false;
    await wa.kirimPribadi(nomor, r.kabar, { jid });
    riwayat.simpan(`lap:${nomor}`, 'user', teks);
    riwayat.simpan(`lap:${nomor}`, 'assistant', r.kabar);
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

    const nama = getPengguna(db, nomor)?.nama || akhir.nama || nomor;
    const dikutip = akhir.ci?.quotedMessage ? akhir.ci.stanzaId : null;
    const satu = items.length === 1 && !items[0].info ? items[0].teks.trim() : null;
    if (satu && ((await jalanPintas({ teks: satu, dikutip, jid, nomor, nama, peran })) || (await pesananCepat({ teks: satu, dikutip, jid, nomor, nama, peran })) || (owner && (await siaranCepat({ teks: satu, dikutip, jid, nomor }))) || (await tugasSelesai({ teks: satu, dikutip, jid, nomor, nama })) || (await tenggatSetuju({ teks: satu, dikutip, jid, nomor, nama })))) return;

    if (kenaLimit(senderJid)) {
      await wa.kirimPribadi(nomor, 'Pesan dari kamu sudah banyak sekali dalam sejam terakhir. Coba lagi sebentar lagi ya.', { jid });
      return;
    }
    getSock().sendPresenceUpdate?.('composing', jid)?.catch?.(() => {});

    const rujukanPesan = lapLib.cariPesan(db, dikutip);
    const pesanGrup = PG.cari(db, dikutip); // pesan bot di grup yang dibalas secara pribadi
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
      dok: dokNyala(),
      dokHapus: dokNyala(),
      pesanDikutip: dikutip,
      isOwner: owner,
      peran,
      pengirim: { nomor, nama, jid: senderJid },
      konten,
      riwayat: riwayat.ambil(`lap:${nomor}`),
      rujukanPesan,
      rujukan: rujukanPesan ? lapLib.getLaporan(db, rujukanPesan.laporan_id) : null,
      rujukanTugas: T.cariByPesan(db, dikutip),
      kutipan,
      pesanBot: pesanGrup && { chatJid: pesanGrup.chat_jid, pesanId: pesanGrup.pesan_id },
    });

    // File yang belum masuk laporan mana pun tidak boleh hilang hanya karena model lupa atau bertanya dulu
    const nganggur = konten.lampiran.filter((l) => l.path && !l.dipakai && !l.ikut);
    if (nganggur.length && nganggur.length === konten.lampiran.filter((l) => l.path).length) {
      const lap = lapLib.buatLaporan(db, { jenis: BELUM_JELAS, judul: 'Kiriman belum diberi judul', isi: potong(konten.teks, 1500) || '(tanpa keterangan)', teksAsli: konten.teks, pertanyaan: [], pengirim: { nomor, nama } });
      lapLib.simpanFile(db, lap.id, nganggur, dirLaporan);
      // bot sedang bertanya ("tenggatnya kapan?"): filenya cukup disimpan diam-diam sampai dijawab
      if (!hasil.teks.includes('?')) hasil.pratinjau.set(lap.id, []);
    }
    hapusSementara(konten.lampiran);

    const catatan = konten.lampiran.filter((l) => !l.path && l.gagal).map((l) => `⚠️ ${l.namaAsli || l.tipe} tidak ikut: ${l.gagal}.`);
    if (jumlahFile > MAKS_LAMPIRAN) catatan.push(`⚠️ Sekali kirim maksimal ${MAKS_LAMPIRAN} file, jadi ${jumlahFile - MAKS_LAMPIRAN} file pertama tidak ikut. Kirim lagi sisanya ya.`);
    if (hasil.error) console.error('❌ Agent komunikasi error:', hasil.error);
    const gagalTotal = hasil.error && !hasil.kabar.length && !hasil.pratinjau.size && !hasil.siaran.size && !hasil.teks;
    const teks = [...hasil.kabar, ...catatan, gagalTotal ? 'Ada kendala teknis, boleh coba kirim ulang sebentar lagi?' : hasil.teks].filter(Boolean).join('\n\n');
    if (teks) await kabarkanPo(jid, nomor, teks, { pesananIds: hasil.pesananTerkait, tanya: hasil.tanyaDriver, kartu: hasil.kartuTerkait });
    else if (!hasil.pratinjau.size && !hasil.siaran.size && !hasil.fileDiminta.length) await wa.kirimPribadi(nomor, 'Maaf, aku belum nangkep maksudnya. Boleh diulang?', { jid });
    await tampilkanPratinjau(jid, nomor, hasil.pratinjau, peran);
    for (const id of hasil.siaran) await tampilkanSiaran(jid, nomor, id, SR.kartuPratinjau(db, SR.getSiaran(db, id)));

    await kirimFile(jid, nomor, hasil.fileDiminta);

    if (gagalTotal) return;
    const kartu = [...hasil.pratinjau.keys()].map((id) => lapLib.getLaporan(db, id)).map((l) => `[Pratinjau ${lapLib.formatId(l.id)} ditampilkan: ${l.judul}${l.pertanyaan.length ? `; ditanyakan: ${l.pertanyaan.join(' / ')}` : ''}]`);
    riwayat.simpan(`lap:${nomor}`, 'user', hasil.teksUser);
    riwayat.simpan(`lap:${nomor}`, 'assistant', [teks, ...kartu, ...[...hasil.siaran].map((id) => `[Pratinjau siaran ${SR.formatId(id)} ditampilkan]`)].filter(Boolean).join('\n') || '(diam)');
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
    const singkat = t.items.length === 1 && !p.info && (SETUJU.test(p.teks) || SETUJU_LONGGAR.test(p.teks) || BATAL.test(p.teks) || SELESAI.test(p.teks) || SETUJU_TENGGAT.test(p.teks) || SURAT_JALAN.test(p.teks) || KWITANSI.test(p.teks) || /^\s*\d\s*$/.test(p.teks));
    if (!JEDA_MS || singkat || (reply && !p.info) || Date.now() - t.mulai > JEDA_MAKS_MS) selesaiMenunggu(kunci);
    else t.timer = setTimeout(() => selesaiMenunggu(kunci), JEDA_MS);
  }

  // ========== GRUP ==========

  async function prosesBalasanGrup(p, dibalas) {
    const lap = lapLib.getLaporan(db, dibalas.laporan_id);
    if (!lap || !p.m.key.id) return;
    const senderJid = await nomorAsli(p.senderJid);
    const nomor = normalNomor(senderJid);
    const nama = getPengguna(db, nomor)?.nama || p.nama;
    // "ok" operator di bawah laporan PO, atau keuangan di bawah laporan pembayaran, sudah cukup sebagai konfirmasi
    if (!p.info && SETUJU.test(p.teks.trim()) && (await dokNyala()?.setujuiDariGrup(lap, { nomor, nama, peran: peranPengguna(db, senderJid, { isOwner: isOwner(senderJid) }) }))) {
      await getSock().sendMessage(p.chatJid, { react: { text: '✅', key: p.m.key } });
      return;
    }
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

  /** "@628123" di teks diganti nama orangnya, supaya "ingatin @Budi ..." terbaca. */
  async function namaiSebutan(teks, ci) {
    let hasil = teks;
    for (const j of ci?.mentionedJid || []) {
      const nomor = normalNomor(await nomorAsli(j));
      hasil = hasil.replaceAll(`@${nomorDariJid(j)}`, getPengguna(db, nomor)?.nama || `orang yang belum terdaftar (${nomor})`);
    }
    return hasil;
  }

  /** File untuk tugas dari grup: yang menempel di pesannya, atau di pesan orang yang dia balas. Tidak dibaca isinya. */
  async function lampiranGrup(p, kutipan) {
    const sumber = [p.info ? { waMsg: p.m, info: p.info } : null, kutipan?.info && !p.balasBot ? kutipan : null].filter(Boolean);
    const hasil = [];
    for (const x of sumber) hasil.push({ ...(await media.ambilLampiran(x.waMsg, x.info, getSock(), { baca: false })), idx: hasil.length + 1 });
    return hasil;
  }

  async function prosesTagGrup(p, jenis, tim) {
    const senderJid = await nomorAsli(p.senderJid);
    if (kenaLimit(senderJid)) return;
    const namaG = await namaGrup(p.chatJid);
    const nomor = normalNomor(senderJid);
    const dikutip = p.ci?.quotedMessage ? p.ci.stanzaId : null;
    const itemKutipan = dikutip ? itemDariKutipan(p.ci, p.chatJid) : null;
    const kutipan = itemKutipan?.teks ?? null;
    const peran = peranPengguna(db, senderJid, { isOwner: isOwner(senderJid) });
    let lampiran = tim.length && peran.length ? await lampiranGrup(p, itemKutipan) : [];
    // jawaban atas pertanyaan bot ("kapan?"): pakai file dari pesan yang tadi
    if (!lampiran.length && dikutip && fileGrup.get(dikutip)?.nomor === nomor) {
      lampiran = fileGrup.get(dikutip).lampiran;
      fileGrup.delete(dikutip);
    }
    const hasil = await agent.jalankan({
      db,
      wa,
      dirLaporan,
      isOwner: false,
      peran,
      grup: { jid: p.chatJid, nama: namaG, jenis, tim },
      dokHapus: dokNyala(), // di grup cuma dipakai kalau ada laporan yang dihapus
      pengirim: { nomor, nama: getPengguna(db, nomor)?.nama || p.nama, jid: senderJid },
      konten: { teks: (await namaiSebutan(p.teks, p.ci)) || '(cuma men-tag)', lampiran },
      riwayat: [],
      kutipan,
      rujukanTugas: T.cariByPesan(db, dikutip),
      pesanBot: dikutip && p.balasBot ? { chatJid: p.chatJid, pesanId: dikutip } : null,
    });
    if (hasil.error) console.error('❌ Agent grup error:', hasil.error);
    const teks = [...hasil.kabar, hasil.teks].filter(Boolean).join('\n\n');
    const bertanya = lampiran.some((l) => l.path) && !lampiran.some((l) => l.ikut) && hasil.teks.includes('?');
    if (!bertanya) hapusSementara(lampiran);
    if (!teks && !hasil.error && !p.ditag) return; // basa-basi di bawah daftar tugas tidak perlu ditanggapi
    const jawaban = teks || 'Maaf, aku belum nangkep. Untuk kirim laporan, chat pribadi ke nomor ini ya.';
    const r = await getSock().sendMessage(p.chatJid, { text: jawaban }, { quoted: p.m });
    PG.catat(db, p.chatJid, r?.key?.id, jawaban);
    T.catatPesan(db, p.chatJid, r?.key?.id, hasil.tugas);
    if (bertanya && r?.key?.id) {
      fileGrup.set(r.key.id, { nomor, lampiran });
      setTimeout(() => {
        if (fileGrup.delete(r.key.id)) hapusSementara(lampiran);
      }, SIMPAN_FILE_GRUP_MS).unref();
    }
  }

  /** "hapus" sebagai balasan ke pesan bot, dari operator atau pengirim laporannya. false kalau dia tidak berhak. */
  async function prosesHapusGrup(p, dibalas) {
    const senderJid = await nomorAsli(p.senderJid);
    const nomor = normalNomor(senderJid);
    const pemilik = dibalas?.peran === 'LAPORAN' ? lapLib.getLaporan(db, dibalas.laporan_id)?.pengirim_nomor : null;
    const peran = peranPengguna(db, senderJid, { isOwner: isOwner(senderJid) });
    if (!punyaPeran(peran, 'OPERATOR') && (!nomor || nomor !== pemilik)) return false;
    const nama = getPengguna(db, nomor)?.nama || p.nama;
    const r = await hapusDiGrup({ db, wa, nama, dok: dokNyala(), pelaku: { nomor, nama, peran } }, { chatJid: p.chatJid, pesanId: p.ci.stanzaId });
    // kalau berhasil, pesannya hilang sendiri; grup tidak perlu dikabari lagi
    if (!r.ok) await getSock().sendMessage(p.chatJid, { text: r.pesan }, { quoted: p.m });
    else if (r.susulan && nomor) await wa.kirimPribadi(nomor, `${r.pesan}\n${r.susulan}`);
    return true;
  }

  function terimaGrup(p) {
    const jenis = jenisDiGrup(p.chatJid);
    if (!jenis.length) return;
    const dibalas = p.ci?.quotedMessage ? lapLib.cariPesan(db, p.ci.stanzaId) : null;
    const tim = timDiGrup(p.chatJid);
    const biasa = dibalas?.chat_jid === p.chatJid ? () => prosesBalasanGrup(p, dibalas) : p.ditag || (tim.length && p.balasBot) ? () => prosesTagGrup(p, jenis, tim) : null;
    const kerja = p.balasBot && !p.info && HAPUS.test(p.teks.trim()) ? async () => (await prosesHapusGrup(p, dibalas)) || biasa?.() : biasa;
    if (kerja) enqueue(p.chatJid, kerja).catch((err) => console.error('❌ Error proses pesan grup:', err.message));
  }

  return {
    /** p: { m, chatJid, isGrup, senderJid, nama, teks, info, ci, ditag, balasBot } */
    terima: (p) => (p.isGrup ? terimaGrup(p) : terimaPribadi(p)),
    saatTersambung() {
      console.log(`Mode: KOMUNIKASI (laporan ke grup; surat jalan dan invoice ${dokumenAktif() ? 'aktif' : 'mati, DOKUMEN_ERP=off'})`);
      for (const s of statusGrup()) console.log(`  ${s}`);
      console.log(jadwal.mulai());
      console.log(pencatat.mulai());
      console.log(pengunggah.mulai());
    },
    menunggu: () => tunggu.size,
    wa,
    jadwal,
    dokumen,
  };
}

module.exports = { buatHandler, SETUJU, SETUJU_LONGGAR, BATAL, SELESAI, SETUJU_TENGGAT };
