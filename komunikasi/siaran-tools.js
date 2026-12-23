// Tool agent untuk siaran. Membuat dan mengirim hanya untuk owner; penerima di chat pribadi bisa membalasnya.

const SR = require('./siaran');
const T = require('./tugas');
const { ambilFile, kirim, FILE_DARI } = require('./tugas-tools');
const { GRUP, jidGrup } = require('./konfig');
const { daftarPengguna, normalPeran } = require('../erp/pengguna');
const { potong } = require('../utils');

const ID = { type: 'string', description: 'Nomor siaran, contoh "S3".' };
const tool = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TOOLS_SIARAN = [
  tool(
    'siapkan_siaran',
    'Siapkan pengumuman atau pesan dari owner ke grup dan/atau orang. Pratinjaunya tampil otomatis ke owner; belum terkirim. Lampiran di pesan ini otomatis ikut. Untuk memperbaiki draf, isi id dan tulis ulang SELURUH pesannya.',
    {
      id: { ...ID, description: 'Isi hanya untuk memperbaiki draf siaran yang sudah ada, contoh "S3".' },
      pesan: {
        type: 'array',
        description: 'Satu entri per versi isi. Kalau isinya sama untuk semua tujuan, cukup satu entri.',
        items: {
          type: 'object',
          properties: {
            grup: { type: 'array', items: { type: 'string', enum: ['SEMUA', ...Object.keys(GRUP)] }, description: 'Grup tujuan. SEMUA = semua grup yang tidak disebut di entri lain.' },
            orang: { type: 'array', items: { type: 'string' }, description: 'Chat pribadi: nama orang, nama peran (contoh "SALES" untuk semua sales), atau "SEMUA" untuk semua yang terdaftar.' },
            isi: { type: 'string', description: 'Isi pesan siap kirim (format WhatsApp). Judul "PENGUMUMAN" ditambahkan otomatis, jangan ditulis lagi. Jangan menulis nama pengirim.' },
          },
          required: ['isi'],
        },
      },
      lampiran_dari: FILE_DARI,
      atas_nama: { type: 'string', description: 'Isi HANYA kalau owner minta ditulis dari siapa, contoh "Mirza" atau "Manajemen". Biasanya kosong. "" untuk menghapusnya dari draf.' },
    },
    ['pesan'],
  ),
  tool('kirim_siaran', 'Kirim siaran. HANYA kalau owner sudah melihat pratinjaunya dan menyetujui. Dipakai juga untuk mencoba lagi ke tujuan yang gagal.', { id: ID }, ['id']),
  tool('batal_siaran', 'Buang draf siaran yang belum terkirim.', { id: ID }, ['id']),
  tool('tarik_siaran', 'Hapus siaran yang SUDAH terkirim dari semua tujuannya, misalnya salah kirim.', { id: ID }, ['id']),
];
const TOOLS_BALAS_SIARAN = [tool('balas_siaran', 'Teruskan jawaban, pertanyaan, atau file dari pengirim ini soal siaran atau pesan dari owner ke owner. Lampiran di pesan ini otomatis ikut.', { id: ID, teks: { type: 'string', description: 'Isi balasan, dirapikan tanpa mengubah maksud. Boleh "" kalau cuma mengirim file.' }, lampiran_dari: FILE_DARI }, ['id', 'teks'])];

/** Ubah tujuan dari model jadi kode grup dan nomor. Tiap tujuan cuma dapat satu versi. Mengembalikan { pesan } atau { error }. */
function bacaPesan(db, saya, daftar) {
  if (!Array.isArray(daftar) || !daftar.length) return { error: 'Isi siarannya belum ada.' };
  const aktif = daftarPengguna(db).filter((p) => p.aktif && p.peran.length && p.nomor !== saya);
  const larik = (x) => (Array.isArray(x) ? x : x ? [x] : []).map((y) => String(y).trim()).filter(Boolean);
  const semua = (x) => /^semua$/i.test(x);

  const hasil = [];
  for (const d of daftar) {
    const grup = larik(d.grup).map((g) => g.toUpperCase());
    const asing = grup.find((g) => !semua(g) && !GRUP[g]);
    if (asing) return { error: `Grup "${asing}" tidak dikenal. Yang ada: ${Object.keys(GRUP).join(', ')}.` };
    const kosong = grup.find((g) => GRUP[g] && !jidGrup(g));
    if (kosong) return { error: `Grup ${GRUP[kosong]} belum diatur di bot (ID grupnya belum diisi).` };
    const orang = [];
    const nama = larik(d.orang);
    for (const n of nama.filter((x) => !semua(x))) {
      const peran = normalPeran(n);
      const cocok = peran ? aktif.filter((p) => p.peran.includes(peran)) : null;
      if (cocok && !cocok.length) return { error: `Belum ada orang lain yang terdaftar sebagai ${n}.` };
      const c = cocok ? null : T.cariOrang(aktif, n);
      if (c?.error) return c;
      orang.push(...(cocok || [c.orang]).map((p) => p.nomor));
    }
    hasil.push({ isi: String(d.isi || '').trim(), grup: [...new Set(grup.filter((g) => !semua(g)))], orang: [...new Set(orang)], semuaGrup: grup.some(semua), semuaOrang: nama.some(semua) });
  }

  const terpakai = new Set();
  for (const h of hasil) {
    for (const x of [...h.grup, ...h.orang]) {
      if (terpakai.has(x)) return { error: `${SR.ringkasSasaran(db, [x])} disebut di dua versi isi. Pilih satu.` };
      terpakai.add(x);
    }
  }
  // "SEMUA" = sisanya yang tidak punya versi sendiri
  const sisa = (arr) => arr.filter((x) => !terpakai.has(x) && terpakai.add(x));
  for (const h of hasil) {
    if (h.semuaGrup) h.grup.push(...sisa(Object.keys(GRUP).filter(jidGrup)));
    if (h.semuaOrang) h.orang.push(...sisa(aktif.map((p) => p.nomor)));
    if (!h.grup.length && !h.orang.length) return { error: 'Ada isi yang tujuannya belum jelas atau tidak ada penerimanya. Tanyakan mau dikirim ke mana.' };
  }
  return { pesan: hasil.map(({ isi, grup, orang }) => ({ isi, grup, orang })) };
}

function buatEksekutorSiaran(ctx) {
  const { db, wa, pengirim } = ctx;
  const milik = (id) => {
    const s = SR.getSiaran(db, SR.parseId(id));
    return s && s.dari_nomor === pengirim.nomor ? { s } : { error: `Siaran ${id} tidak ditemukan.` };
  };
  const tampil = { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };

  return {
    async siapkan_siaran({ id, pesan, atas_nama, lampiran_dari }) {
      let lama = null;
      if (id) {
        const a = milik(id);
        if (a.error) return a;
        if (a.s.status !== SR.STATUS.DRAF) return { error: `${id} sudah tidak berupa draf (${a.s.status}). Buat siaran baru tanpa id.` };
        lama = a.s;
      }
      const b = bacaPesan(db, pengirim.nomor, pesan);
      if (b.error) return b;
      const { files: lampiran, error } = ambilFile(ctx, lampiran_dari);
      if (error) return { error };
      if (b.pesan.some((p) => !p.isi) && !lampiran.length && !lama?.files.length) return { error: 'Isi pesannya kosong. Tanyakan mau menyampaikan apa.' };
      const s = lama ? SR.perbarui(db, lama.id, { pesan_json: JSON.stringify(b.pesan) }) : SR.buatSiaran(db, { dari: pengirim, pesan: b.pesan });
      if (atas_nama !== undefined) SR.perbarui(db, s.id, { atas_nama: String(atas_nama || '').trim() || null });
      if (lampiran.length) SR.gantiFile(db, s.id, lampiran, ctx.dirLaporan);
      ctx.siaran.add(s.id);
      return { ok: true, id: SR.formatId(s.id), pratinjau: 'ditampilkan otomatis ke owner, jangan ditulis ulang' };
    },

    async kirim_siaran({ id }) {
      const a = milik(id);
      if (a.error) return a;
      if (ctx.siaran.has(a.s.id)) return { error: 'Belum boleh dikirim: pratinjaunya baru akan tampil setelah kamu membalas. Tunggu owner menjawab ok.' };
      if (a.s.status !== SR.STATUS.DRAF) return { error: `${id} statusnya sudah ${a.s.status}.` };
      ctx.kabar.push(kabarSiaran(db, await wa.kirimSiaran(a.s.id)));
      return tampil;
    },

    async batal_siaran({ id }) {
      const a = milik(id);
      if (a.error) return a;
      if (a.s.status !== SR.STATUS.DRAF) return { error: `${id} bukan draf. Kalau sudah terkirim, pakai tarik_siaran.` };
      ctx.siaran.delete(a.s.id);
      ctx.kabar.push(batalkan(db, a.s));
      return tampil;
    },

    async tarik_siaran({ id }) {
      const a = milik(id);
      if (a.error) return a;
      const r = await wa.tarikSiaran(a.s.id);
      if (r.error) return r;
      ctx.siaran.delete(a.s.id);
      ctx.kabar.push(r.gagal.length ? `⚠️ ${id} ditarik, tapi gagal dihapus di ${SR.ringkasSasaran(db, r.gagal)}. Hapus manual ya.` : `🗑️ ${id} sudah dihapus dari semua tujuannya.`);
      return tampil;
    },

    async balas_siaran({ id, teks, lampiran_dari }) {
      const s = ctx.siaranMasuk.find((x) => x.id === SR.parseId(id));
      if (!s) return { error: `Siaran ${id} tidak ditemukan.` };
      const { files, error } = ambilFile(ctx, lampiran_dari);
      if (error) return { error };
      if (!String(teks || '').trim() && !files.length) return { error: 'Pesannya kosong.' };
      const milikku = s.pesan.find((p) => p.orang.includes(pengirim.nomor));
      const nama = SR.namaTampil(db, s);
      const sampai = await kirim(ctx, s.dari_nomor, `💬 *${T.namaDari(db, pengirim.nomor, pengirim.nama)}* membalas ${SR.formatId(s.id)}\n_${potong(milikku?.isi || '[lampiran]', 100)}_\n\n${String(teks || '').trim()}`.trim(), [], { files });
      ctx.kabar.push(sampai ? `✅ Sudah kusampaikan${nama ? ` ke ${nama}` : ''}.` : 'Gagal menyampaikannya, coba lagi sebentar lagi ya.');
      return { ...tampil, ok: !!sampai };
    },
  };
}

function batalkan(db, s) {
  const sudah = SR.pesanTerkirim(db, s.id).map((x) => x.sasaran);
  SR.perbarui(db, s.id, { status: sudah.length ? SR.STATUS.TERKIRIM : SR.STATUS.BATAL });
  return sudah.length ? `Oke, sisanya tidak dikirim. Yang di ${SR.ringkasSasaran(db, [...new Set(sudah)])} sudah telanjur terkirim.` : `Oke, siaran ${SR.formatId(s.id)} dibatalkan.`;
}

function kabarSiaran(db, { siaran, berhasil, gagal, fileGagal }) {
  const id = SR.formatId(siaran.id);
  return [
    berhasil.length ? `✅ Siaran ${id} terkirim ke ${SR.ringkasSasaran(db, berhasil)}.` : null,
    gagal.length ? `⚠️ Gagal terkirim ke ${SR.ringkasSasaran(db, gagal)}. Balas *ok* untuk coba lagi ke situ saja.` : null,
    fileGagal.length ? `⚠️ File ini ada yang gagal ikut: ${fileGagal.join(', ')}.` : null,
  ].filter(Boolean).join('\n');
}

module.exports = { TOOLS_SIARAN, TOOLS_BALAS_SIARAN, buatEksekutorSiaran, kabarSiaran, batalkan };
