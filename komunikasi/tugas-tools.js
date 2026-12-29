// Tool agent untuk tugas. Perubahan status selalu dikabarkan ke lawannya (pemberi tugas atau yang mengerjakan).

const T = require('./tugas');
const lapLib = require('./laporan');
const { ada, salinFile } = require('./berkas');
const { TIM, BELUM_JELAS } = require('./konfig');
const { pindahTim } = require('./kirim-rekap');

const ID = { type: 'string', description: 'Nomor tugas, ditulis lengkap dengan bulannya, contoh "des-02".' };
const WAKTU = '"YYYY-MM-DD HH:MM" (WIB), atau "YYYY-MM-DD" kalau jamnya tidak disebut';
const FILE_DARI = { type: 'string', description: 'Isi kalau filenya dikirim di pesan SEBELUMNYA dan sekarang ada di draf laporan, contoh "LAP-0003". Lampiran di pesan ini sendiri otomatis ikut.' };
const tool = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TOOLS_TUGAS = [
  tool(
    'buat_tugas',
    'Catat tugas atau pengingat ("ingatin Budi kirim laporan besok jam 10", "tugasin semua tim isi absen", "ingatin aku..."). Tenggat wajib dari pengirim. Orang yang ditugasi otomatis ditanya setuju atau tidak dengan tenggatnya. Satu panggilan per tugas; beberapa orang untuk tugas yang sama cukup sekali panggil. Lampiran di pesan ini otomatis ikut terkirim ke orangnya, juga saat pengingat.',
    {
      untuk: { type: 'array', items: { type: 'string' }, description: 'Nama atau nomor orangnya. "SAYA" untuk pengirim sendiri, "SEMUA" untuk seluruh anggota tim.' },
      tugas: { type: 'string', description: 'Isi tugas, singkat dan jelas, tanpa nama orang dan tanpa waktu. Contoh: "Kirim laporan kunjungan".' },
      tenggat: { type: 'string', description: `Kapan harus selesai, persis yang disebut pengirim: ${WAKTU}. Kalau tidak disebut, JANGAN menebak: tanyakan dulu ke pengirim.` },
      ingatkan: { type: 'string', description: `Isi hanya kalau waktu mengingatkan berbeda dari tenggat: ${WAKTU}.` },
      tim: { type: 'string', enum: Object.keys(TIM), description: 'Isi hanya kalau pengirim menyebut timnya.' },
      lampiran: { type: 'array', items: { type: 'integer' }, description: 'Nomor lampiran di pesan ini yang ikut tugas ini. Kosongkan untuk semua.' },
      lampiran_dari: FILE_DARI,
      pribadi: { type: 'boolean', description: 'true kalau ini pengingat urusan pribadi untuk diri sendiri, supaya tidak tampil di grup.' },
    },
    ['untuk', 'tugas', 'tenggat'],
  ),
  tool(
    'jawab_tenggat',
    'Jawaban soal tenggat. Dari yang ditugasi: setuju, atau tidak setuju sambil mengusulkan waktu lain atau alasannya (termasuk minta mundur setelah sempat setuju). Dari pemberi tugas: menerima usulan itu (setuju true), tetap di tenggat lama (setuju false), atau menawarkan waktu lain (setuju false dengan usul_tenggat). Lawannya dikabari otomatis.',
    {
      id: ID,
      setuju: { type: 'boolean' },
      usul_tenggat: { type: 'string', description: `Waktu yang diusulkan kalau disebut: ${WAKTU}.` },
      alasan: { type: 'string', description: 'Alasan atau pesan singkat kalau disebut.' },
      lampiran_dari: FILE_DARI,
    },
    ['id', 'setuju'],
  ),
  tool('selesaikan_tugas', 'Tandai satu atau beberapa tugas selesai sekaligus. Lampiran di pesan ini (foto bukti, hasil kerja) otomatis ikut ke pemberi tugas.', {
    id: { type: 'array', items: { type: 'string' }, description: 'Nomor tugasnya, ditulis lengkap dengan bulannya, contoh ["des-02", "des-05"].' },
    semua: { type: 'boolean', description: 'true kalau pengirim bilang semua tugasnya selesai tanpa menyebut nomor. Hanya kena tugas milik pengirim sendiri: yang ada di pesan yang dia balas, atau kalau tidak membalas apa-apa, yang tenggatnya sampai hari ini.' },
    catatan: { type: 'string', description: 'Hasil singkat kalau disebut, contoh "sudah dikirim ke email". Berlaku untuk semua tugas di panggilan ini; kalau hasilnya beda-beda, panggil terpisah.' },
    lampiran_dari: FILE_DARI,
  }),
  tool('kendala_tugas', 'Catat kendala saat mengerjakan tugas. Pemberi tugas dikabari. Kalau intinya minta tenggat lain, pakai jawab_tenggat.', { id: ID, kendala: { type: 'string' }, lampiran_dari: FILE_DARI }, ['id', 'kendala']),
  tool('ubah_tugas', 'Ubah isi, tenggat, atau waktu pengingat. Tenggat yang diubah pemberi tugas ditanyakan lagi ke yang ditugasi. Orang yang ditugasi hanya boleh mengubah waktu pengingatnya ("ingatin lagi nanti jam 3").', {
    id: ID,
    tugas: { type: 'string' },
    tenggat: { type: 'string', description: WAKTU },
    ingatkan: { type: 'string', description: `Waktu pengingat baru: ${WAKTU}` },
    tambah_lampiran: { type: 'boolean', description: 'true kalau pemberi tugas mau menambahkan lampiran di pesan ini ke tugasnya.' },
    lampiran_dari: FILE_DARI,
    buka_lagi: { type: 'boolean', description: 'true kalau tugas yang sudah ditandai selesai ternyata belum.' },
  }, ['id']),
  tool('pindah_tim', 'Pindahkan tugas yang tercatat di tim (grup) yang keliru ke tim lain, juga yang sudah selesai. Rekap terakhir yang telanjur memuatnya dibetulkan otomatis: di grup lama dan grup barunya dikirim ulang dengan isi yang benar, dan yang salah dihapus.', {
    id: { type: 'array', items: { type: 'string' }, description: 'Semua nomor tugasnya sekaligus, ditulis lengkap dengan bulannya, contoh ["des-02", "des-05"].' },
    tim: { type: 'string', enum: Object.keys(TIM), description: 'Tim tujuannya.' },
  }, ['id', 'tim']),
  tool('batalkan_tugas', 'Batalkan tugas (pemberi tugas atau operator).', { id: ID }, ['id']),
  tool('daftar_tugas', 'Lihat tugas ("tugasku apa aja?", "tugas tim growth", "yang aku suruh udah kelar belum?").', {
    lingkup: { type: 'string', enum: ['TUGAS_SAYA', 'DARI_SAYA', 'TIM'], description: 'Default TUGAS_SAYA.' },
    tim: { type: 'string', enum: Object.keys(TIM) },
    orang: { type: 'string', description: 'Batasi ke satu orang (untuk lingkup TIM).' },
    dengan_selesai: { type: 'boolean', description: 'true untuk ikut menampilkan yang selesai 7 hari terakhir.' },
  }),
  tool('balas_tugas', 'Teruskan pesan atau file soal sebuah tugas ke lawan bicaranya: dari pengerja ke pemberi tugas, atau sebaliknya. Lampiran di pesan ini otomatis ikut.', { id: ID, teks: { type: 'string', description: 'Isi pesan, dirapikan tanpa mengubah maksud. Boleh "" kalau cuma mengirim file.' }, lampiran_dari: FILE_DARI }, ['id', 'teks']),
  tool('file_tugas', 'Kirim lagi file sebuah tugas ke pengirim ini ("mana foto des-02 tadi?").', { id: ID }, ['id']),
];

/** File untuk tindakan ini: lampiran di pesan ini, ditambah file dari laporan milik pengirim kalau disebut. { files } atau { error }. */
function ambilFile(ctx, lampiranDari, nomor) {
  const files = ctx.konten.lampiran.filter((l) => ada(l) && (!nomor?.length || nomor.includes(l.idx)));
  if (!lampiranDari) return { files };
  const lap = ctx.grup ? null : lapLib.getLaporan(ctx.db, lapLib.parseId(lampiranDari));
  if (!lap || lap.pengirim_nomor !== ctx.pengirim.nomor) return { error: `${lampiranDari} tidak ditemukan. Minta pengirim mengirim ulang filenya.` };
  const lama = lap.files.filter(ada);
  if (!lama.length) return { error: `${lampiranDari} tidak punya file. Minta pengirim mengirim ulang filenya.` };
  // kiriman tanpa judul cuma tempat menyimpan file sementara, jadi selesai begitu filenya dipakai
  if (lap.jenis === BELUM_JELAS) {
    lapLib.batalkanDraf(ctx.db, lap.id);
    ctx.pratinjau.delete(lap.id);
  }
  return { files: [...lama, ...files] };
}

/** kirimTugas, plus memberi tahu pengirim kalau ada file yang gagal ikut. */
async function kirim(ctx, nomor, teks, ids, opsi) {
  const r = await ctx.wa.kirimTugas(nomor, teks, ids, opsi);
  if (r?.gagal?.length) ctx.kabar?.push(`⚠️ File ini gagal ikut: ${r.gagal.join(', ')}. Coba kirim ulang ya.`);
  return r;
}

/** ctx seperti di tools.js. ctx.timGrup terisi kalau perintahnya datang dari grup tim. */
function buatEksekutorTugas(ctx) {
  const { db, wa, pengirim, operator } = ctx;
  const saya = pengirim.nomor;
  const timGrup = ctx.grup ? ctx.grup.tim : null;

  const ambil = (id, siapa = ['untuk', 'dari', 'operator']) => {
    const t = T.cariNomor(db, id);
    // tugas pribadi atau tugas tim lain tidak dibicarakan di grup
    const tampak = t && (!timGrup || timGrup.includes(t.tim));
    const terlibat = tampak && (t.untuk_nomor === saya || t.dari_nomor === saya || (operator && t.tim));
    if (!terlibat) return { error: `Tugas ${id} tidak ditemukan atau bukan urusan pengirim ini.` };
    const boleh = (siapa.includes('untuk') && t.untuk_nomor === saya) || (siapa.includes('dari') && t.dari_nomor === saya) || (siapa.includes('operator') && operator && t.tim);
    if (!boleh) return { error: `Cuma pemberi tugas (${T.namaDari(db, t.dari_nomor, t.dari_nama)}) yang bisa melakukan itu. Kalau perlu, sampaikan ke dia lewat kendala_tugas atau balas_tugas.` };
    return { t: sentuh(t) };
  };

  const waktuSah = (teks, label) => {
    const w = T.bacaWaktu(teks);
    if (!w) return { error: `${label} "${teks}" tidak terbaca. Pakai ${WAKTU}.` };
    if (T.sudahLewat(w)) return { error: `${label} ${T.tampilWaktu(w)} sudah lewat (sekarang ${T.tampilWaktu(T.sekarang())}). Tanyakan maksudnya kapan.` };
    return { w };
  };

  /** Lawan bicara dalam tugas ini, dilihat dari orang yang bertindak. null kalau tugas untuk diri sendiri. */
  const lawan = (t) => {
    const n = t.untuk_nomor === saya ? t.dari_nomor : t.untuk_nomor;
    return n === saya ? null : n;
  };
  const sentuh = (t) => {
    if (!ctx.tugas.includes(t.id)) ctx.tugas.push(t.id);
    return t;
  };
  const kabari = async (nomor, t, teks, files = []) => (nomor ? kirim(ctx, nomor, teks, [t.id], { files }) : true);

  return {
    async buat_tugas({ untuk, tugas, tenggat, ingatkan, tim, pribadi, lampiran, lampiran_dari }) {
      if (!String(tugas || '').trim()) return { error: 'Isi tugasnya kosong.' };
      const daftarNama = (Array.isArray(untuk) ? untuk : [untuk]).map((x) => String(x || '').trim()).filter(Boolean);
      if (!daftarNama.length) return { error: 'Belum jelas tugas ini untuk siapa. Tanyakan.' };
      // di grup tidak ada riwayat obrolan, jadi jawabannya harus lewat reply ke pertanyaan yang lengkap
      if (!String(tenggat || '').trim()) return { error: `Tenggatnya wajib ada. Tanyakan ke pengirim kapan harus selesai${timGrup ? ', sebutkan lagi nama orang dan isi tugasnya, dan minta dia membalas (reply) pesanmu' : ''}.` };
      const sah = waktuSah(tenggat, 'Tenggat');
      if (sah.error) return sah;
      const batas = sah.w;
      let ingat = null;
      if (ingatkan) {
        const c = waktuSah(ingatkan, 'Waktu pengingat');
        if (c.error) return c;
        ingat = c.w.length > 10 ? c.w : `${c.w} 08:00`;
        if (ingat <= T.sekarang()) return { error: 'Jam berapa mau diingatkan? Tanyakan.' };
      }

      const timSaya = T.timDari(db, saya);
      const bisa = T.bolehDitugasi(db, saya, operator);
      const orang = new Map();
      for (const n of daftarNama) {
        if (/^(saya|aku)$/i.test(n)) orang.set(saya, { nomor: saya, nama: pengirim.nama });
        else if (/^semua$/i.test(n)) {
          const calon = tim ? [tim] : timGrup?.length === 1 ? timGrup : timSaya;
          if (!tim && calon.length !== 1) return { error: `"Semua" untuk tim yang mana: ${Object.keys(TIM).join(' atau ')}? Tanyakan.` };
          if (!operator && !timSaya.includes(calon[0])) return { error: 'Pengirim bukan anggota tim itu, jadi tidak bisa memberi tugas ke sana.' };
          for (const p of T.anggotaTim(db, calon[0])) if (p.nomor !== saya) orang.set(p.nomor, p);
          tim = calon[0];
        } else {
          const c = T.cariOrang(bisa, n);
          if (c.error) return c;
          orang.set(c.orang.nomor, c.orang);
        }
      }
      if (!orang.size) return { error: 'Tidak ada anggota lain di tim itu.' };
      if (orang.has(saya) && !ingat && !T.waktuIngat(batas, true)) return { error: 'Jam berapa mau diingatkan? Tanyakan.' };

      const f = ambilFile(ctx, lampiran_dari, lampiran);
      if (f.error) return f;
      const files = salinFile(f.files, ctx.dirLaporan, 'TUGAS');
      const baris = [];
      for (const o of orang.values()) {
        const calonTim = T.timDari(db, o.nomor).filter((x) => operator || timSaya.includes(x));
        const milik = pribadi && o.nomor === saya ? null : [tim, ...(timGrup || []), T.timTerakhir(db, o.nomor), ...calonTim].find((x) => x && calonTim.includes(x)) || null;
        const sendiri = o.nomor === saya;
        const t = sentuh(T.buatTugas(db, { isi: tugas, untuk: o, dari: { nomor: saya, nama: pengirim.nama }, tim: milik, tenggat: batas, ingatkanAt: ingat || T.waktuIngat(batas, sendiri), persetujuan: sendiri ? T.SEPAKAT.SETUJU : T.SEPAKAT.MENUNGGU }));
        T.catatFile(db, t.id, files);
        let kabar = `kuingatkan ${T.tampilWaktu(t.ingatkan_at)}`;
        if (!sendiri) kabar = (await tanyaTenggat(ctx, t, '📌 *Tugas baru*', null, files)) ? 'sudah kutanya, menunggu dia setuju' : 'GAGAL dihubungi lewat chat, coba hubungi langsung';
        // anggota beberapa tim: timnya bisa hasil tebakan, jadi harus kelihatan
        const infoTim = milik && calonTim.length > 1 ? ` (tim ${TIM[milik].nama})` : '';
        baris.push(`*${T.formatId(t)}* ${sendiri ? 'Kamu' : o.nama || o.nomor}${infoTim}: ${kabar}`);
      }
      ctx.kabar.push(`📌 *${String(tugas).trim()}*\nTenggat: ${T.tampilWaktu(batas)}${files.length ? `\nLampiran: ${lapLib.ringkasFile(files)}` : ''}\n${baris.join('\n')}`);
      return { ok: true, pesan: 'Tercatat. Kabarnya sudah ditampilkan otomatis.' };
    },

    async jawab_tenggat({ id, setuju, usul_tenggat, alasan, lampiran_dari }) {
      const a = ambil(id);
      if (a.error) return a;
      if (!T.terbuka(a.t)) return { error: `${id} statusnya sudah ${a.t.status}.` };
      let usul = null;
      if (usul_tenggat && !setuju) {
        const c = waktuSah(usul_tenggat, 'Usulan tenggat');
        if (c.error) return c;
        usul = c.w;
      }
      const f = ambilFile(ctx, lampiran_dari);
      if (f.error) return f;
      const r = await jawabTenggat(ctx, a.t, { setuju: setuju === true, usul, alasan: String(alasan || '').trim() || null, files: f.files });
      if (r.error) return r;
      ctx.kabar.push(r.kabar);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async selesaikan_tugas({ id, semua, catatan, lampiran_dari }) {
      const pilih = new Map();
      const gagal = [];
      if (semua) {
        // "semua selesai" tidak pernah menandai tugas orang lain, siapa pun yang bilang
        const acuan = ctx.rujukanTugas?.length ? ctx.rujukanTugas.map((t) => T.getTugas(db, t.id)) : T.daftarTugas(db, { untuk: saya, ...(timGrup ? { tim: timGrup } : {}), sampaiTanggal: T.sekarang().slice(0, 10) });
        for (const t of acuan) if (t.untuk_nomor === saya && T.terbuka(t) && (!timGrup || timGrup.includes(t.tim))) pilih.set(t.id, sentuh(t));
        if (!pilih.size) return { error: 'Tidak ada tugas milik pengirim ini yang masih terbuka di situ. Tanyakan nomor tugasnya.' };
      } else {
        for (const n of (Array.isArray(id) ? id : [id]).filter(Boolean)) {
          const a = ambil(n);
          if (a.error) gagal.push(a.error);
          else if (!T.terbuka(a.t)) gagal.push(`${n} statusnya sudah ${a.t.status}.`);
          else pilih.set(a.t.id, a.t);
        }
        if (!pilih.size) return { error: gagal.join(' ') || 'Tugas yang mana? Tanyakan nomornya.' };
      }
      const f = ambilFile(ctx, lampiran_dari);
      if (f.error) return f;
      ctx.kabar.push(await selesaikan(ctx, [...pilih.values()], catatan, f.files));
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.', ...(gagal.length ? { gagal, lanjut: 'Beri tahu pengirim nomor yang gagal ini.' } : {}) };
    },

    async kendala_tugas({ id, kendala, lampiran_dari }) {
      const a = ambil(id, ['untuk']);
      if (a.error) return a;
      if (!T.terbuka(a.t)) return { error: `${id} statusnya sudah ${a.t.status}.` };
      if (!String(kendala || '').trim()) return { error: 'Kendalanya apa? Tanyakan.' };
      const f = ambilFile(ctx, lampiran_dari);
      if (f.error) return f;
      const t = T.perbarui(db, a.t.id, { status: T.STATUS.KENDALA, kendala: String(kendala).trim() });
      const ke = lawan(t);
      const sampai = await kabari(ke, t, `⚠️ *Kendala tugas* · ${T.formatId(t)}\n*${t.isi}*\n${T.namaDari(db, saya, pengirim.nama)}: ${t.kendala}\n\n_Balas pesan ini kalau mau menanggapi._`, f.files);
      ctx.kabar.push(`⚠️ Kendala ${T.formatId(t)} dicatat.${ke ? (sampai ? ` ${T.namaDari(db, ke)} sudah kukabari.` : ` Tapi ${T.namaDari(db, ke)} gagal kukabari.`) : ''}`);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async ubah_tugas({ id, tugas, tenggat, ingatkan, buka_lagi, tambah_lampiran, lampiran_dari }) {
      const tambahFile = !!(tambah_lampiran || lampiran_dari);
      const besar = !!(tugas || tenggat || tambahFile);
      const semua = ambil(id);
      const orangLain = semua.t && semua.t.untuk_nomor !== semua.t.dari_nomor;
      if (tenggat && orangLain && semua.t.untuk_nomor === saya) return { error: 'Pengirim ini yang ditugasi, jadi dia cuma bisa mengusulkan tenggat lain lewat jawab_tenggat.' };
      const a = ambil(id, besar ? ['dari', 'operator'] : undefined);
      if (a.error) return a;
      if (!T.terbuka(a.t) && !buka_lagi) return { error: `${id} statusnya sudah ${a.t.status}. Pakai buka_lagi kalau ternyata belum selesai.` };
      if (a.t.status === T.STATUS.BATAL) return { error: `${id} sudah dibatalkan, buat tugas baru saja.` };
      const ubah = {};
      if (tugas) ubah.isi = String(tugas).trim();
      if (tenggat) {
        const c = waktuSah(tenggat, 'Tenggat');
        if (c.error) return c;
        Object.assign(ubah, { tenggat: c.w, ingatkan_at: T.waktuIngat(c.w, !orangLain), usul_tenggat: null, alasan_tenggat: null });
        if (orangLain) ubah.persetujuan = T.SEPAKAT.MENUNGGU;
      }
      if (ingatkan) {
        const c = waktuSah(ingatkan, 'Waktu pengingat');
        if (c.error) return c;
        ubah.ingatkan_at = c.w.length > 10 ? c.w : `${c.w} 08:00`;
        if (ubah.ingatkan_at <= T.sekarang()) return { error: 'Jam berapa mau diingatkan? Tanyakan.' };
      }
      if (buka_lagi) Object.assign(ubah, { status: T.STATUS.BELUM, selesai_at: null, catatan: null });
      const f = tambahFile ? ambilFile(ctx, lampiran_dari) : { files: [] };
      if (f.error) return f;
      if (!Object.keys(ubah).length && !f.files.length) return { error: tambahFile ? 'Tidak ada file di pesan ini. Minta filenya dikirim ulang.' : 'Tidak ada yang diubah.' };
      if ('ingatkan_at' in ubah) Object.assign(ubah, { diingatkan_at: null, gagal_ingat: 0 });
      const t = Object.keys(ubah).length ? T.perbarui(db, a.t.id, ubah) : a.t;
      const files = salinFile(f.files, ctx.dirLaporan, 'TUGAS');
      T.catatFile(db, t.id, files);
      const ke = besar || buka_lagi ? lawan(t) : null;
      const judul = buka_lagi ? '🔁 *Tugas dibuka lagi*' : tenggat ? '🗓️ *Tenggat diganti*' : files.length && !tugas ? '📎 *File tambahan*' : '✏️ *Tugas berubah*';
      let info = '';
      if (ke) {
        const sampai = ubah.persetujuan ? await tanyaTenggat(ctx, t, judul, null, files) : await kabari(ke, t, T.kartuTugas(db, t, judul), files);
        info = !sampai ? `\nTapi ${T.namaDari(db, ke)} gagal kukabari.` : ubah.persetujuan ? `\n${T.namaDari(db, ke)} sudah kutanya, menunggu dia setuju.` : `\n${T.namaDari(db, ke)} sudah kukabari.`;
      }
      ctx.kabar.push(`✏️ ${T.formatId(t)} diperbarui: *${t.isi}*${files.length ? `\nLampiran ditambah: ${lapLib.ringkasFile(files)}` : ''}${t.tenggat ? `\nTenggat: ${T.tampilWaktu(t.tenggat)}` : ''}${t.ingatkan_at && !t.diingatkan_at ? `\nDiingatkan: ${T.tampilWaktu(t.ingatkan_at)}` : ''}${info}`);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async pindah_tim({ id, tim }) {
      if (!TIM[tim]) return { error: `Tim yang mana: ${Object.keys(TIM).join(' atau ')}? Tanyakan.` };
      const { nama } = TIM[tim];
      if (!operator && !T.timDari(db, saya).includes(tim)) return { error: `Pengirim bukan anggota tim ${nama}, jadi tidak bisa memindahkan tugas ke sana.` };
      const pindah = new Map();
      const gagal = [];
      for (const n of (Array.isArray(id) ? id : [id]).filter(Boolean)) {
        const { t, error } = ambil(n);
        if (error) gagal.push(error);
        else if (t.status === T.STATUS.BATAL) gagal.push(`${n} sudah dibatalkan.`);
        else if (t.tim === tim) gagal.push(`${n} memang sudah di tim ${nama}.${operator ? ' Kalau rekapnya yang belum benar, pakai kirim_ulang_rekap.' : ''}`);
        else if (!T.timDari(db, t.untuk_nomor).includes(tim)) gagal.push(`${n} tidak bisa dipindah: ${T.namaDari(db, t.untuk_nomor, t.untuk_nama)} belum terdaftar di tim ${nama}. Operator bisa menambahkan perannya dulu.`);
        else pindah.set(t.id, t);
      }
      if (!pindah.size) return { error: gagal.join(' ') || 'Tugas yang mana? Tanyakan nomornya.' };
      const daftar = [...pindah.values()];
      const rekap = await pindahTim(db, wa, daftar, tim);
      ctx.kabar.push([`🔀 *${daftar.length === 1 ? 'Tugas' : `${daftar.length} tugas`} pindah ke tim ${nama}*\n${daftar.map((t) => `• *${T.formatId(t)}* ${t.isi}`).join('\n')}`, ...rekap].join('\n\n'));
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.', ...(gagal.length ? { gagal, lanjut: 'Beri tahu pengirim nomor yang gagal ini.' } : {}) };
    },

    async batalkan_tugas({ id }) {
      const a = ambil(id, ['dari', 'operator']);
      if (a.error) return a;
      if (!T.terbuka(a.t)) return { error: `${id} statusnya sudah ${a.t.status}.` };
      const t = T.perbarui(db, a.t.id, { status: T.STATUS.BATAL });
      if (t.dikabari && t.untuk_nomor !== saya) await kabari(t.untuk_nomor, t, `🚫 *Tugas dibatalkan* · ${T.formatId(t)}\n${t.isi}`);
      ctx.kabar.push(`🚫 ${T.formatId(t)} dibatalkan: ${t.isi}`);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async daftar_tugas({ lingkup, tim, orang, dengan_selesai }) {
      const f = { selesaiSejak: dengan_selesai ? T.sekarang(new Date(Date.now() - 7 * 86400000)) : null };
      const mode = lingkup || (tim || orang ? 'TIM' : 'TUGAS_SAYA');
      if (mode === 'TIM') {
        const boleh = timGrup || (operator ? Object.keys(TIM) : T.timDari(db, saya));
        const dipilih = tim ? boleh.filter((x) => x === tim) : boleh;
        if (!dipilih.length) return { error: 'Tugas tim itu tidak bisa ditampilkan untuk pengirim ini di sini.' };
        f.tim = dipilih;
        if (orang) {
          const c = T.cariOrang([...new Map(dipilih.flatMap((x) => T.anggotaTim(db, x)).map((p) => [p.nomor, p])).values()], orang);
          if (c.error) return c;
          f.untuk = c.orang.nomor;
        }
      } else {
        f[mode === 'DARI_SAYA' ? 'dari' : 'untuk'] = saya;
        if (timGrup) f.tim = timGrup;
      }
      const rows = T.daftarTugas(db, f);
      return { ok: true, jumlah: rows.length, hasil: rows.map((t) => T.barisTugas(db, t, { untukSiapa: mode !== 'TUGAS_SAYA' })) };
    },

    async file_tugas({ id }) {
      if (ctx.grup) return { error: 'File tugas dikirim lewat chat pribadi. Minta dia chat pribadi ke nomor ini.' };
      const a = ambil(id);
      if (a.error) return a;
      const files = T.fileTugas(db, a.t.id).filter(ada);
      if (!files.length) return { error: `${id} tidak punya file.` };
      ctx.fileDiminta.push(...files);
      return { ok: true, pesan: `${lapLib.ringkasFile(files)} dikirim otomatis setelah balasanmu.` };
    },

    async balas_tugas({ id, teks, lampiran_dari }) {
      const a = ambil(id);
      if (a.error) return a;
      const { files, error } = ambilFile(ctx, lampiran_dari);
      if (error) return { error };
      if (!String(teks || '').trim() && !files.length) return { error: 'Pesannya kosong.' };
      const ke = lawan(a.t);
      if (!ke) return { error: 'Ini tugas untuk diri sendiri, tidak ada yang perlu dikabari.' };
      const sampai = await kabari(ke, a.t, `💬 *${T.namaDari(db, saya, pengirim.nama)}* soal ${T.formatId(a.t)}\n${a.t.isi}\n\n${String(teks || '').trim()}`.trim(), files);
      ctx.kabar.push(sampai ? `✅ ${files.length && !sampai.gagal.length ? `Pesan dan ${lapLib.ringkasFile(files)}` : 'Pesanmu'} soal ${T.formatId(a.t)} sudah kuteruskan ke ${T.namaDari(db, ke)}.` : `Gagal mengirim ke ${T.namaDari(db, ke)}, coba lagi sebentar lagi ya.`);
      return { ok: !!sampai, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },
  };
}

/** Tanya yang ditugasi apakah setuju dengan tenggatnya. false kalau pesannya gagal terkirim. */
const tanyaTenggat = (ctx, t, judul, catatan, files = []) => kirim(ctx, t.untuk_nomor, T.kartuTugas(ctx.db, t, judul, catatan), [t.id], { tanya: [t.id], files });

/**
 * Jawaban soal tenggat, dari yang ditugasi atau dari pemberi tugas (operator boleh mewakili).
 * Dipakai tool dan jalan pintas "setuju". Mengembalikan { kabar } untuk yang menjawab, atau { error } tanpa mengubah apa pun.
 */
async function jawabTenggat(ctx, t, { setuju, usul = null, alasan = null, files = [] }) {
  const { db, pengirim } = ctx;
  const { SETUJU, MENUNGGU, NEGO } = T.SEPAKAT;
  const saya = pengirim.nomor;
  const id = T.formatId(t);
  const nama = T.namaDari(db, saya, pengirim.nama);
  const pesan = alasan ? `${nama}: ${alasan}` : null;
  const kepala = (judul) => `${judul} · ${id}\n*${t.isi}*`;
  const akhir = (sampai, ke) => (sampai ? '' : ` Tapi ${ke} gagal kukabari, coba hubungi langsung.`);
  if (t.untuk_nomor === t.dari_nomor) return { error: 'Ini tugas untuk diri sendiri, langsung ganti tenggatnya dengan ubah_tugas.' };

  if (t.untuk_nomor === saya) {
    const pemberi = T.namaDari(db, t.dari_nomor, t.dari_nama);
    if (setuju || (usul && usul === t.tenggat)) {
      if (t.persetujuan === SETUJU) return { error: `Tenggat ${id} memang sudah disepakati: ${T.tampilWaktu(t.tenggat)}.` };
      const baru = T.perbarui(db, t.id, { persetujuan: SETUJU, usul_tenggat: null, alasan_tenggat: null });
      const sampai = await kirim(ctx, t.dari_nomor, [`${kepala('👍 *Tenggat disetujui*')}\n${nama} setuju selesai ${T.tampilWaktu(t.tenggat)}.`, pesan].filter(Boolean).join('\n\n'), [t.id], { files });
      const ingat = baru.ingatkan_at && !baru.diingatkan_at ? ` Nanti kuingatkan ${T.tampilWaktu(baru.ingatkan_at)}.` : '';
      return { kabar: `👍 Sip, ${id} disepakati: *${t.isi}*, tenggat ${T.tampilWaktu(t.tenggat)}.${ingat}${akhir(sampai, pemberi)}` };
    }
    if (!usul && !alasan) return { error: 'Belum ada usulan waktu atau alasannya. Tanyakan bisanya kapan.' };
    T.perbarui(db, t.id, { persetujuan: NEGO, usul_tenggat: usul, alasan_tenggat: alasan });
    const isi = [
      `${kepala(usul ? '🗓️ *Minta tenggat lain*' : '🗓️ *Tidak setuju tenggatnya*')}\nTenggat sekarang: ${T.tampilWaktu(t.tenggat)}${usul ? `\nUsulan ${nama}: *${T.tampilWaktu(usul)}*` : ''}`,
      pesan,
      usul ? 'Balas *setuju* kalau cocok, atau tulis tenggat lain.' : 'Balas dengan tenggat lain, atau batalkan tugasnya.',
    ];
    const sampai = await kirim(ctx, t.dari_nomor, isi.filter(Boolean).join('\n\n'), [t.id], { tanya: [t.id], files });
    return { kabar: `🗓️ ${usul ? `Usulan tenggat ${T.tampilWaktu(usul)}` : 'Keberatanmu'} untuk ${id} ${sampai ? `sudah kusampaikan ke ${pemberi}` : 'kucatat'}. Sebelum ada jawaban, tenggatnya masih ${T.tampilWaktu(t.tenggat)}.${akhir(sampai, pemberi)}` };
  }

  const orang = T.namaDari(db, t.untuk_nomor, t.untuk_nama);
  if (t.persetujuan !== NEGO) return { error: `${t.persetujuan === MENUNGGU ? `${id} masih menunggu jawaban ${orang}` : `Tenggat ${id} sudah disepakati`}. Kalau pengirim mau mengganti tenggatnya, pakai ubah_tugas.` };
  if (setuju && !t.usul_tenggat) return { error: `${orang} tidak mengusulkan waktu. Tanyakan tenggat barunya kapan.` };
  const tenggat = setuju ? t.usul_tenggat : usul || t.tenggat;
  if (T.sudahLewat(tenggat)) return { error: `Tenggat ${T.tampilWaktu(tenggat)} sudah lewat. Tanyakan tenggat barunya kapan.` };
  const ganti = tenggat === t.tenggat ? {} : { tenggat, ingatkan_at: T.waktuIngat(tenggat, false), diingatkan_at: null, gagal_ingat: 0 };
  const baru = T.perbarui(db, t.id, { ...ganti, persetujuan: setuju ? SETUJU : MENUNGGU, usul_tenggat: null, alasan_tenggat: null });
  if (setuju) {
    const sampai = await kirim(ctx, t.untuk_nomor, T.kartuTugas(db, baru, '👍 *Usulan tenggatmu disetujui*', pesan), [t.id], { files });
    return { kabar: `👍 Tenggat ${id} jadi ${T.tampilWaktu(tenggat)}.${sampai ? ` ${orang} sudah kukabari.` : ''}${akhir(sampai, orang)}` };
  }
  const sampai = await tanyaTenggat(ctx, baru, usul ? '🗓️ *Tawaran tenggat lain*' : '🗓️ *Tenggat diminta tetap*', pesan, files);
  return { kabar: `🗓️ Tenggat ${id} ${usul ? 'jadi' : 'tetap'} ${T.tampilWaktu(tenggat)}.${sampai ? ` ${orang} kutanya lagi, menunggu dia setuju.` : ''}${akhir(sampai, orang)}` };
}

/**
 * Tandai selesai (satu atau beberapa tugas) dan kabari lawannya, satu pesan per orang. Dipakai tool dan jalan pintas
 * "selesai". Mengembalikan kabar untuk yang melapor.
 */
async function selesaikan(ctx, daftar, catatan, files = []) {
  const { db, pengirim } = ctx;
  const saya = pengirim.nomor;
  const hasil = String(catatan || '').trim() || null;
  const butir = (rows) => rows.map((t) => `• *${T.formatId(t)}* ${t.isi}`).join('\n');
  const perLawan = new Map();
  for (const t of daftar) {
    T.perbarui(db, t.id, { status: T.STATUS.SELESAI, selesai_at: T.sekarang(), catatan: hasil });
    const ke = t.untuk_nomor === saya ? t.dari_nomor : t.untuk_nomor;
    if (ke !== saya) perLawan.set(ke, [...(perLawan.get(ke) || []), t]);
  }
  let info = '';
  for (const [ke, rows] of perLawan) {
    const judul = rows.length === 1 ? `✅ *Tugas selesai* · ${T.formatId(rows[0])}\n*${rows[0].isi}*` : `✅ *${rows.length} tugas selesai*\n${butir(rows)}`;
    const sampai = await kirim(ctx, ke, `${judul}\nDitandai oleh ${T.namaDari(db, saya, pengirim.nama)}${hasil ? `: ${hasil}` : ''}`, rows.map((t) => t.id), { files });
    info += sampai ? ` ${T.namaDari(db, ke)} sudah kukabari.` : ` Tapi ${T.namaDari(db, ke)} gagal kukabari.`;
  }
  if (daftar.length === 1) return `✅ ${T.formatId(daftar[0])} selesai: ${daftar[0].isi}.${info}`;
  return `✅ *${daftar.length} tugas selesai*\n${butir(daftar)}${info ? `\n${info.trim()}` : ''}`;
}

module.exports = { FILE_DARI, ambilFile, kirim, TOOLS_TUGAS, buatEksekutorTugas, selesaikan, jawabTenggat };
