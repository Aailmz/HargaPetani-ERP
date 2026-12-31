// Tool untuk agent mode komunikasi.

const lapLib = require('./laporan');
const { bandingkanAngka } = require('./angka');
const { JENIS, BELUM_JELAS, jenisBolehDilihat, labelTujuan } = require('./konfig');
const { TOOLS_TUGAS, FILE_DARI, ambilFile, buatEksekutorTugas } = require('./tugas-tools');
const { TOOLS_SIARAN, TOOLS_BALAS_SIARAN, buatEksekutorSiaran } = require('./siaran-tools');
const { TOOLS_JADWAL, buatEksekutorJadwal } = require('./jadwal-tools');
const { toolsHapus, buatEksekutorHapus } = require('./hapus-pesan');
const rutin = require('./rutin');
const { toolsLampau, buatEksekutorLampau } = require('./lampau');
const { TANDA_TERUSAN } = require('./pengirim');
const { DATA_PO, DATA_TERIMA } = require('./dokumen');
const { DATA_BATCH } = require('./batch');
const { DATA_BAYAR } = require('./bayar');
const { TOOLS_ERP, buatEksekutorErp } = require('../erp/tools');
const { punyaPeran } = require('../erp/pengguna');
const { tampilQty } = require('../erp/satuan');
const { parseTanggalIndo, hariIniWIB, geserHari } = require('../utils');

const ID = { type: 'string', description: 'Nomor laporan, contoh "LAP-0012".' };
const PERTANYAAN = {
  type: 'array',
  items: { type: 'string' },
  description: 'Maksimal 3 pertanyaan spesifik tentang hal yang salah, janggal, atau kurang sehingga penerima bisa bingung. JANGAN tanya harga. [] kalau sudah jelas.',
};
/** Kata yang biasanya berarti ada kejadian yang harus dicatat sebagai batch. */
const KEJADIAN_BATCH = /\b(?:beli|dibeli|belanja|pembelian|nota|datang|diterima|penerimaan|batch|mulai|selesai|jadi|hasil)\b/i;
const tool = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

const TOOLS_LAPORAN = [
  tool(
    'siapkan_laporan',
    'Buat draf laporan yang sudah dirapikan. Pratinjaunya otomatis ditampilkan ke pengirim untuk disetujui; belum terkirim ke mana pun. Pakai juga untuk tanya stok. Satu panggilan per laporan.',
    {
      jenis: { type: 'string', enum: [...Object.keys(JENIS), BELUM_JELAS], description: `Menentukan tujuan. ${BELUM_JELAS} kalau tidak bisa ditebak.` },
      judul: { type: 'string', description: 'Judul singkat dan spesifik, maksimal 80 karakter, contoh "PO Toko Maju 24 Des" atau "Stok Lemon Madu 250 ml".' },
      isi: { type: 'string', description: 'Isi laporan yang sudah rapi (format WhatsApp). Jangan ulangi judul, nama pengirim, atau pertanyaan di sini.' },
      pertanyaan: PERTANYAAN,
      lampiran: { type: 'array', items: { type: 'integer' }, description: 'Nomor lampiran yang ikut laporan ini. Kosongkan untuk semua lampiran di pesan ini.' },
    },
    ['jenis', 'judul', 'isi'],
  ),
  tool(
    'ubah_laporan',
    'Perbaiki draf sesuai koreksi atau jawaban pengirim. Bisa juga untuk laporan yang sudah terkirim: jadinya draf koreksi yang dikirim ulang setelah disetujui.',
    {
      id: ID,
      jenis: { type: 'string', enum: Object.keys(JENIS), description: 'Isi kalau tujuannya berubah. Tidak bisa diubah setelah terkirim.' },
      judul: { type: 'string', description: 'Isi juga kalau judul lamanya memuat hal yang berubah, misalnya jumlah atau tanggal.' },
      isi: { type: 'string', description: 'Isi lengkap yang baru, bukan cuma bagian yang berubah.' },
      pertanyaan: { ...PERTANYAAN, description: 'Pertanyaan yang MASIH belum terjawab. [] kalau semuanya sudah jelas.' },
      tambah_lampiran: { type: 'boolean', description: 'true kalau lampiran di pesan ini harus ikut ke laporan itu.' },
      buang_lampiran: { type: 'boolean', description: 'true untuk melepas semua lampiran draf yang belum terkirim (misal salah foto).' },
    },
    ['id'],
  ),
  tool('kirim_laporan', 'Kirim draf ke tujuannya. HANYA kalau pengirim sudah melihat pratinjaunya dan menyetujui.', { id: ID }, ['id']),
  tool('batal_laporan', 'Buang draf (atau koreksi) yang belum terkirim.', { id: ID }, ['id']),
  tool('tarik_laporan', 'Hapus laporan yang SUDAH terkirim dari grup, misalnya salah kirim. Untuk isi yang salah, lebih baik ubah_laporan.', { id: ID }, ['id']),
  tool(
    'balas_laporan',
    'Kirim balasan untuk laporan yang sudah terkirim. Dari pengirim laporan: masuk ke grupnya. Dari orang lain (misalnya operator): masuk ke chat pribadi pengirim laporan. Langsung terkirim tanpa pratinjau, jadi hanya untuk pesan yang membalas (reply) pesan tentang laporan itu, atau setelah pengirim ditanya dan menjawab bahwa ini memang balasan.',
    {
      id: ID,
      teks: { type: 'string', description: 'Isi balasan, dirapikan tanpa mengubah maksud.' },
      dengan_lampiran: { type: 'boolean', description: 'true kalau lampiran di pesan ini ikut dikirim.' },
      lampiran_dari: { ...FILE_DARI, description: 'Isi kalau filenya dikirim di pesan SEBELUMNYA (sebelum kamu bertanya) dan sekarang ada di draf laporan, contoh "LAP-0003".' },
      sudah_ditanya: { type: 'boolean', description: 'true HANYA kalau kamu sudah bertanya ini balasan atau bukan, dan pengirim sudah menjawab bahwa ini balasan.' },
    },
    ['id', 'teks'],
  ),
  tool('daftar_laporan', 'Cari laporan yang sudah terkirim, terbaru dulu ("PO hari ini apa aja?", "laporan saya minggu ini").', {
    jenis: { type: 'string', enum: Object.keys(JENIS) },
    dari: { type: 'string', description: 'Tanggal awal YYYY-MM-DD.' },
    sampai: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD (ikut dihitung).' },
    kata_kunci: { type: 'string' },
    milik_saya: { type: 'boolean' },
  }),
  tool('detail_laporan', 'Isi lengkap satu laporan.', { id: ID, kirim_file: { type: 'boolean', description: 'true kalau pengirim minta file lampirannya dikirim ke sini.' } }, ['id']),
];

/** Tool laporan yang juga membawa data untuk surat jalan, invoice, pembayaran, dan catatan produksi (dua yang terakhir hanya untuk peran yang mencatatnya). */
const toolsLaporanDok = (denganBatch, denganBayar) => TOOLS_LAPORAN.map((t) => {
  const f = t.function;
  if (!['siapkan_laporan', 'ubah_laporan'].includes(f.name)) return t;
  const pertanyaan = { ...f.parameters.properties.pertanyaan };
  pertanyaan.description = `${pertanyaan.description.replace(' JANGAN tanya harga.', '')} Kekurangan toko, jumlah, satuan, dan harga di po ditanyakan otomatis oleh sistem, jangan ditulis di sini.`;
  const wajib = f.name === 'ubah_laporan' ? { po: { ...DATA_PO, description: 'Isi PO yang baru SELENGKAPNYA (bukan cuma yang berubah). Wajib ikut setiap kali isi laporan PO diubah.' }, terima: { ...DATA_TERIMA, description: `${DATA_TERIMA.description} Isi ulang selengkapnya kalau isi laporannya diubah.` } } : { po: DATA_PO, terima: DATA_TERIMA };
  const ikut = (data) => (f.name === 'ubah_laporan' ? { ...data, description: `${data.description} Isi ulang selengkapnya kalau isi laporannya diubah.` } : data);
  if (denganBayar) wajib.bayar = ikut(DATA_BAYAR);
  if (denganBatch) wajib.batch = ikut(DATA_BATCH);
  return tool(f.name, f.description, { ...f.parameters.properties, pertanyaan, ...wajib }, f.parameters.required);
});

const TOOLS_OPERATOR = TOOLS_ERP.filter((t) => ['atur_pengguna', 'daftar_pengguna'].includes(t.function.name));
const TOOLS_GRUP = TOOLS_LAPORAN.filter((t) => ['daftar_laporan', 'detail_laporan'].includes(t.function.name));

function toolsUntuk(ctx) {
  const operator = punyaPeran(ctx.peran, 'OPERATOR');
  const jadwalCanvassing = rutin.boleh(ctx.peran) ? rutin.TOOLS_RUTIN : [];
  // tugas di grup hanya untuk grup tim, dan hanya untuk orang yang terdaftar
  if (ctx.grup) return [...TOOLS_GRUP, ...(ctx.grup.tim.length && ctx.peran.length ? TOOLS_TUGAS : []), ...(ctx.grup.tim.includes('CANVASSING') ? jadwalCanvassing : []), ...(operator ? toolsHapus(ctx) : [])];
  return [...(ctx.dok ? [...toolsLaporanDok(ctx.dok.batch.boleh(ctx.peran), ctx.dok.bayar.boleh(ctx.peran)), ...ctx.dok.tools(ctx.peran)] : TOOLS_LAPORAN), ...TOOLS_TUGAS, ...jadwalCanvassing, ...(operator ? [...TOOLS_OPERATOR, ...toolsHapus(ctx)] : []), ...(ctx.isOwner ? [...TOOLS_SIARAN, ...TOOLS_JADWAL] : []), ...(ctx.siaranMasuk.length ? TOOLS_BALAS_SIARAN : []), ...toolsLampau(ctx)];
}

/** Pesan terakhir bot ke orang ini adalah pertanyaan "ini balasan, laporan, atau tugas?", bukan terusan dari orang lain. */
function baruDitanyaBalasan(ctx) {
  const akhir = ctx.riwayat.at(-1);
  return akhir?.role === 'assistant' && !akhir.content.startsWith(TANDA_TERUSAN) && /\bbalas/i.test(akhir.content) && akhir.content.includes('?');
}

/** Peringatan untuk pratinjau: angka di hasil rapi yang tidak ada di pesan pengirim. */
function periksaAngka(ctx, lap) {
  // nomor dan jumlah dari surat jalannya sendiri bukan angka karangan
  const pg = lap.dok?.terima && ctx.dok ? ctx.dok.cekTerima(lap.dok.terima).pg : null;
  const suratJalan = pg ? [pg.no_sj, pg.tanggal, pg.no_po, ...pg.items.map((it) => `${it.produk} ${tampilQty(it.qty_kirim ?? it.qty)}`)].join('\n') : '';
  const catatanBatch = lap.dok?.batch && ctx.dok ? ctx.dok.batch.catatan(lap.dok.batch) : '';
  const sumber = [lap.teks_asli, suratJalan, catatanBatch, ...ctx.riwayat.filter((r) => r.role === 'user').map((r) => r.content)].join('\n');
  const angkaDok = [...(lap.dok?.po?.item || []).flatMap((it) => [it.qty, it.isi_kemasan, it.harga]), ...(lap.dok?.terima?.item || []).map((it) => it.qty), lap.dok?.bayar?.jumlah, lap.dok?.bayar?.potongan].filter((x) => x != null).join('\n');
  const { baru } = bandingkanAngka(sumber, `${lap.judul}\n${lap.isi}\n${angkaDok}`);
  return baru.length ? [`Angka ini tidak ada di pesanmu: ${baru.join(', ')}. Pastikan benar.`] : [];
}

/**
 * Angka di pesan yang tidak masuk ke laporan mana pun. Dihitung setelah giliran selesai, karena satu pesan
 * bisa dipecah jadi beberapa laporan. Pesan berlampiran dilewati: isi file memang cuma diambil intinya.
 */
function periksaHilang(ctx) {
  if (!ctx.laporanBaru.length || ctx.konten.lampiran.length) return;
  const isi = [...ctx.pratinjau.keys()].map((id) => lapLib.getLaporan(ctx.db, id)).map((l) => [l.judul, l.isi, ...l.pertanyaan, l.dok?.batch ? ctx.dok?.batch.angka(l.dok.batch) : ''].join('\n'));
  const { hilang } = bandingkanAngka(ctx.konten.teks, isi.join('\n'));
  const id = ctx.laporanBaru.findLast((x) => ctx.pratinjau.has(x));
  if (hilang.length && id) ctx.pratinjau.set(id, [...ctx.pratinjau.get(id), `Angka ini ada di pesanmu tapi belum tertulis di laporan: ${hilang.join(', ')}.`]);
}

function sumberKonten(ctx) {
  return [ctx.konten.teks, ...ctx.konten.lampiran.map((l) => (l.teksHasil ? `[Lampiran ${l.idx}: ${l.tipe}]\n${l.teksHasil}` : ''))].filter(Boolean).join('\n\n');
}

function buatEksekutor(ctx) {
  const { db, wa, pengirim } = ctx;
  const operator = punyaPeran(ctx.peran, 'OPERATOR');
  const jenisLihat = ctx.grup ? ctx.grup.jenis : jenisBolehDilihat(ctx.peran);

  const ambil = (id, { ubah = false } = {}) => {
    const lap = lapLib.getLaporan(db, lapLib.parseId(id));
    const milik = !ctx.grup && lap?.pengirim_nomor === pengirim.nomor;
    const boleh = lap && (milik || (ubah ? operator && !!lap.dikirim_at : !!lap.dikirim_at && jenisLihat.includes(lap.jenis)));
    // tidak membedakan "tidak ada" dan "tidak boleh", supaya nomor laporan orang lain tidak bisa ditebak-tebak
    return boleh ? { lap, milik } : { error: `Laporan ${id} tidak ditemukan atau bukan yang bisa kamu ${ubah ? 'ubah' : 'lihat'}.` };
  };

  const tampilkan = (lap, peringatan) => {
    ctx.pratinjau.set(lap.id, peringatan);
    const sistem = ctx.dok?.bagianPratinjau(lap, ctx.peran)?.peringatan || [];
    const tanpaPo = ctx.dok && lap.jenis === 'PO' && !lap.dok?.po;
    const tanpaBatch = lap.jenis === 'PRODUKSI' && !lap.dok?.batch && ctx.dok?.batch.boleh(ctx.peran) && KEJADIAN_BATCH.test(`${lap.judul}\n${lap.isi}\n${lap.teks_asli}`);
    return {
      ok: true,
      id: lapLib.formatId(lap.id),
      pratinjau: 'ditampilkan otomatis ke pengirim, jangan ditulis ulang',
      ...(sistem.length ? { sudah_ditanyakan_sistem: sistem } : {}),
      ...(tanpaPo ? { catatan_po: 'po belum diisi. Kalau ini PO baru, panggil ubah_laporan sekarang dengan po lengkap.' } : {}),
      ...(tanpaBatch ? { catatan_batch: 'batch belum diisi. Kalau ini pembelian barang, barang belian datang, mulai mengolah, atau selesai mengolah, panggil ubah_laporan sekarang dengan batch. Kalau cuma rencana, permintaan, atau kabar lain, biarkan.' } : {}),
      ...(peringatan.length ? { peringatan_angka: peringatan, catatan: 'Kalau ini salah tulis olehmu, perbaiki dengan ubah_laporan sekarang juga. Kalau memang benar, biarkan.' } : {}),
    };
  };

  /** Data dokumen yang ikut laporan ini. undefined = tidak disebut; { error } kalau tidak masuk akal. lama: laporan yang sedang diubah. */
  const susunDok = (jenis, { po, terima, batch, bayar }, teks, lama) => {
    if (!ctx.dok) return undefined;
    if (jenis === 'PRODUKSI') {
      const r = batch?.aksi ? ctx.dok.batch.susun(batch, { peran: ctx.peran, terkirim: !!lama?.dikirim_at, lapId: lama?.id, lamaDok: lama?.dok?.batch }) : undefined;
      const bocor = r?.error || ctx.dok.batch.hargaBocor(r?.batch || lama?.dok?.batch, teks);
      return bocor ? { error: bocor } : r;
    }
    if (jenis === 'PO' && po && typeof po === 'object') return { po: { ...po, item: Array.isArray(po.item) ? po.item : [] } };
    if (jenis === 'PENGIRIMAN' && terima?.no_do) {
      const { error } = ctx.dok.cekTerima(terima);
      return error ? { error } : { terima };
    }
    if (jenis === 'PEMBAYARAN' && bayar && typeof bayar === 'object' && ctx.dok.bayar.boleh(ctx.peran)) return { bayar };
    return undefined;
  };

  const erp = buatEksekutorErp({ db, notif: { kirimKeNomor: async () => null, kirimKePeran: async () => [], kirimFileKeNomor: async () => null } });
  const ctxErp = { peran: ctx.peran, isOwner: ctx.isOwner, pengirimJid: pengirim.jid, pengirimNama: pengirim.nama };

  return {
    async siapkan_laporan({ jenis, judul, isi, pertanyaan, lampiran, po, terima, batch, bayar }) {
      if (!lapLib.jenisSah(jenis)) return { error: `Jenis "${jenis}" tidak dikenal.` };
      if (!String(judul || '').trim() || !String(isi || '').trim()) return { error: 'Judul dan isi wajib diisi.' };
      const dok = susunDok(jenis, { po, terima, batch, bayar }, { judul, isi, pertanyaan });
      if (dok?.error) return dok;
      const dipilih = ctx.konten.lampiran.filter((l) => l.path && !l.dipakai && (!Array.isArray(lampiran) || !lampiran.length || lampiran.includes(l.idx)));
      const baru = lapLib.buatLaporan(db, { jenis, judul, isi, teksAsli: sumberKonten(ctx), pertanyaan, pengirim, dok });
      lapLib.simpanFile(db, baru.id, dipilih, ctx.dirLaporan);
      ctx.laporanBaru.push(baru.id);
      const lap = lapLib.getLaporan(db, baru.id);
      return tampilkan(lap, periksaAngka(ctx, lap));
    },

    async ubah_laporan({ id, jenis, judul, isi, pertanyaan, tambah_lampiran, buang_lampiran, po, terima, batch, bayar }) {
      const a = ambil(id, { ubah: true });
      if (a.error) return a;
      if (jenis && jenis !== a.lap.jenis) {
        if (!lapLib.jenisSah(jenis)) return { error: `Jenis "${jenis}" tidak dikenal.` };
        if (a.lap.dikirim_at) return { error: 'Tujuan laporan yang sudah terkirim tidak bisa diganti. Tarik dulu dengan tarik_laporan, lalu buat laporan baru.' };
      }
      const jenisBaru = jenis || a.lap.jenis;
      let dok = susunDok(jenisBaru, { po, terima, batch, bayar }, { judul, isi, pertanyaan }, a.lap);
      if (dok?.error) return dok;
      if (jenisBaru !== a.lap.jenis) dok ??= null; // data PO tidak berlaku lagi di jenis lain
      const lama = a.lap.dok;
      // isi dan data dokumennya harus berubah bersama, kalau tidak surat jalannya memuat angka lama
      if (ctx.dok && lama && dok === undefined && isi && String(isi).trim() !== a.lap.isi) {
        const nama = Object.keys(lama)[0];
        const isiLama = nama === 'batch' ? ctx.dok.batch.tampil(lama.batch, ctx.peran, a.milik) : lama[nama];
        return { error: `Belum diubah: isi berubah, jadi sertakan juga ${nama} yang lengkap dan sudah disesuaikan. ${nama} sekarang: ${JSON.stringify(isiLama)}` };
      }
      const sudahTertulis = ctx.pratinjau.has(a.lap.id); // perbaikan kedua di giliran yang sama: pesannya sudah tercatat
      const lap = lapLib.ubahLaporan(db, a.lap.id, { jenis, judul, isi, pertanyaan, tambahanAsli: sudahTertulis ? null : sumberKonten(ctx), dok });
      if (!lap) return { error: `${id} sudah dibatalkan atau ditarik, buat laporan baru saja.` };
      if (buang_lampiran) lapLib.lepasFile(db, lap.id);
      if (tambah_lampiran) lapLib.simpanFile(db, lap.id, ctx.konten.lampiran, ctx.dirLaporan);
      const akhir = lapLib.getLaporan(db, lap.id);
      return tampilkan(akhir, periksaAngka(ctx, akhir));
    },

    async kirim_laporan({ id }) {
      const a = ambil(id, { ubah: true });
      if (a.error) return a;
      // Pengirim harus melihat versi terakhir dulu; isi yang baru dibuat/diubah di giliran ini belum pernah dia lihat
      if (ctx.pratinjau.has(a.lap.id)) return { error: 'Belum boleh dikirim: pratinjau terbarunya baru akan tampil setelah kamu membalas. Tunggu pengirim menjawab ok.' };
      if (ctx.dok && a.lap.pesanan_id && a.lap.status === lapLib.STATUS.TERKIRIM) return { error: `${lapLib.formatId(a.lap.id)} sudah terkirim, tidak perlu dikirim lagi. Kalau maksudnya menyetujui PO-nya pakai setujui_pesanan, kalau minta barangnya dikirim pakai buat_do.` };
      const r = await wa.kirimLaporan(a.lap.id, { tambahan: ctx.dok?.untukGrup });
      ctx.kabar.push(r.ok ? kabarTerkirim(r) : r.pesan);
      if (r.ok && ctx.dok) {
        const d = await ctx.dok.setelahKirim(r.laporan, { ...pengirim, peran: ctx.peran });
        ctx.kabar.push(...d.kabar);
        ctx.fileDiminta.push(...d.files);
        ctx.pesananTerkait.push(...d.pesananIds);
        ctx.kartuTerkait.push(...(d.kartu || []));
        if (d.tanya) ctx.tanyaDriver = d.tanya;
      }
      return r.ok ? { ok: true, pesan: 'Terkirim. Kabarnya sudah ditampilkan otomatis.' } : { ok: false, pesan: 'Gagal. Alasannya sudah ditampilkan otomatis.' };
    },

    async batal_laporan({ id }) {
      const a = ambil(id, { ubah: true });
      if (a.error) return a;
      const r = lapLib.batalkanDraf(db, a.lap.id);
      if (!r) return { error: `${id} bukan draf. Kalau sudah terkirim, pakai tarik_laporan.` };
      ctx.pratinjau.delete(a.lap.id);
      ctx.kabar.push(kabarBatal(r));
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async tarik_laporan({ id }) {
      const a = ambil(id, { ubah: true });
      if (a.error) return a;
      const r = await wa.tarikLaporan(a.lap.id, pengirim.nama);
      if (!r.ok) return r;
      ctx.pratinjau.delete(a.lap.id);
      ctx.kabar.push(r.dihapus ? `🗑️ ${lapLib.formatId(a.lap.id)} sudah ditarik.` : `🚫 ${lapLib.formatId(a.lap.id)} sudah terlalu lama untuk dihapus, jadi kukirim pemberitahuan batal.`);
      const kabarPo = await ctx.dok?.setelahTarik(a.lap, { ...pengirim, peran: ctx.peran });
      if (kabarPo) ctx.kabar.push(kabarPo);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async balas_laporan({ id, teks, dengan_lampiran, lampiran_dari, sudah_ditanya }) {
      const a = ambil(id);
      if (a.error) return a;
      if (!String(teks || '').trim()) return { error: 'Isi balasannya kosong.' };
      // tanpa reply, model cuma menebak ini untuk siapa, padahal balasan langsung terbaca satu grup
      if (ctx.rujukan?.id !== a.lap.id && !(sudah_ditanya && baruDitanyaBalasan(ctx))) {
        return { error: `Belum dikirim: pesan ini tidak membalas (reply) pesan tentang ${lapLib.formatId(a.lap.id)}, jadi belum pasti ini balasan. Kalau isinya kerjaan yang belum selesai, itu tugas (lihat aturan tugas). Selain itu tanya dulu dalam satu kalimat, sebut isinya: mau dikirim sebagai balasan ke ${a.lap.pengirim_nomor === pengirim.nomor ? labelTujuan(a.lap.jenis) : lapLib.namaPengirim(db, a.lap)}, dijadikan laporan baru, atau dicatat sebagai tugas?` };
      }
      const { files, error } = dengan_lampiran || lampiran_dari ? ambilFile(ctx, lampiran_dari) : { files: [] };
      if (error) return { error };
      const r = await wa.balas({ lap: a.lap, dariNomor: pengirim.nomor, teks: String(teks).trim(), files, pesanPribadi: ctx.rujukanPesan });
      if (!r.ok) return r;
      for (const f of files) f.ikut = true; // supaya tidak ditawarkan lagi sebagai laporan
      ctx.kabar.push(`✅ Balasanmu untuk ${lapLib.formatId(a.lap.id)} sudah dikirim ke ${r.tujuan}.`);
      return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis.' };
    },

    async daftar_laporan({ jenis, dari, sampai, kata_kunci, milik_saya }) {
      const tglDari = dari ? parseTanggalIndo(dari) : null;
      const tglSampai = sampai ? parseTanggalIndo(sampai) : null;
      if ((dari && !tglDari) || (sampai && !tglSampai)) return { error: 'Tanggal tidak terbaca, pakai YYYY-MM-DD.' };
      if (jenis && !jenisLihat.includes(jenis) && !milik_saya && ctx.grup) return { error: `Laporan ${lapLib.namaJenis(jenis)} tidak ditampilkan di grup ini.` };
      const rows = lapLib.daftarLaporan(db, {
        jenis: milik_saya ? [] : jenisLihat,
        nomor: ctx.grup && !milik_saya ? null : pengirim.nomor,
        hanyaJenis: jenis,
        sejakUtc: tglDari ? lapLib.awalHariUtc(tglDari) : null,
        sampaiUtc: tglSampai ? lapLib.awalHariUtc(geserHari(tglSampai, 1)) : null,
        kataKunci: kata_kunci,
      }).filter((l) => !ctx.grup || jenisLihat.includes(l.jenis));
      const terbatas = jenis && !jenisLihat.includes(jenis);
      return { ok: true, hari_ini: hariIniWIB(), jumlah: rows.length, hasil: rows.map((l) => lapLib.barisLaporan(db, l)), ...(terbatas ? { catatan: 'Cuma laporan milik pengirim sendiri yang tampil, sesuai perannya.' } : {}) };
    },

    async detail_laporan({ id, kirim_file }) {
      const a = ambil(id);
      if (a.error) return a;
      const b = a.lap.dok?.batch;
      const tertutup = lapLib.fileTertutup(a.lap) && !a.milik && !ctx.dok?.batch.lihatHarga(ctx.grup ? [] : ctx.peran);
      if (kirim_file && !tertutup) ctx.fileDiminta.push(...a.lap.files);
      const dok = b && ctx.dok ? { batch: ctx.dok.batch.tampil(b, ctx.grup ? [] : ctx.peran, a.milik) } : a.lap.dok;
      return { ok: true, laporan: lapLib.barisLaporan(db, a.lap), status: a.lap.status, judul: a.lap.judul, isi: a.lap.isi, belum_dipastikan: a.lap.pertanyaan, ...(ctx.dok && dok ? dok : {}), lampiran: `${lapLib.ringkasFile(a.lap.files) || 'tidak ada'}${tertutup ? ' (nota pembelian, cuma boleh dilihat operator dan keuangan)' : ''}`, sudah_dibalas: !!a.lap.dibalas_at };
    },

    ...buatEksekutorTugas({ ...ctx, operator }),
    ...buatEksekutorSiaran(ctx),
    ...buatEksekutorJadwal(ctx),
    ...buatEksekutorHapus(ctx),
    ...rutin.buatEksekutorRutin(ctx),
    ...buatEksekutorLampau(ctx),
    ...(ctx.dok ? ctx.dok.eksekutor(ctx) : {}),

    async atur_pengguna(args) {
      const r = await erp.atur_pengguna(args, ctxErp);
      if (!r.ok) return r;
      ctx.kabar.push(`👤 ${r.pesan}`);
      return { ok: true, pesan: 'Sudah disimpan. Kabarnya sudah ditampilkan otomatis.' };
    },
    daftar_pengguna: async (args) => erp.daftar_pengguna(args, ctxErp),
  };
}

function kabarTerkirim({ laporan, koreksi, gagal }) {
  const baris = [`✅ ${koreksi ? 'Koreksi ' : ''}${lapLib.formatId(laporan.id)} terkirim ke ${labelTujuan(laporan.jenis)}. Kalau ada yang membalas, kuteruskan ke sini.`];
  if (gagal.length) baris.push(`⚠️ File ini gagal terkirim: ${gagal.join(', ')}. Coba kirim ulang filenya.`);
  return baris.join('\n');
}

function kabarBatal({ koreksi, laporan }) {
  return koreksi ? `Oke, koreksinya batal. Isi ${lapLib.formatId(laporan.id)} di grup tetap seperti semula.` : `Oke, ${lapLib.formatId(laporan.id)} dibatalkan.`;
}

module.exports = { toolsUntuk, buatEksekutor, periksaHilang, kabarTerkirim, kabarBatal };
