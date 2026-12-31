// Menanyakan data lampau lewat chat pribadi: PO, pembayaran, dan isi chat grup PO dan Payment dari sebelum bot dipakai
// (erp/lampau.js). Hanya membaca. PO memuat harga jual, jadi untuk sales, keuangan, dan operator; pembayaran, pasangannya dengan
// PO, dan chat asli (ada nomor rekening dan telepon) hanya untuk keuangan dan operator.
// Pasangan PO dan pembayaran dikonfirmasi orang di tab "PO - Pembayaran", jadi kolom itu dibaca dulu sebelum menjawab.

const L = require('../erp/lampau');
const { punyaPeran } = require('../erp/pengguna');
const { tampilQty } = require('../erp/satuan');
const { rupiah: angkaRupiah, parseTanggalIndo, potong } = require('../utils');
const { idSheet } = require('./catat-sheets');
const { buatApi } = require('./lembar');

const rupiah = (n) => (n == null ? null : `Rp${angkaRupiah(n)}`);
const MAKS_BARIS = 20;
const MAKS_REKAP = 40;
const TAB_PASANGAN = 'PO - Pembayaran';
const JEDA_BACA_MS = 60 * 1000;

const S = L.STATUS_PASANGAN;
const STATUS = { COCOK: S.COCOK, PERLU_KONFIRMASI: S.RAGU, PO_BELUM_KETEMU_PEMBAYARAN: S.PO, PEMBAYARAN_BELUM_KETEMU_PO: S.BAYAR, PEMBAYARAN_TANPA_PO: S.TANPA_PO, SALAH_PASANGAN: S.SALAH, SELESAI: S.SELESAI };

// ========== KONFIRMASI DARI SHEET ==========

let bukaSheet = buatApi;
let dibacaPada = 0;

/** Menyalin kolom Konfirmasi dari sheet ke database. Mengembalikan catatan kalau tidak terbaca; jawaban terakhir tetap dipakai. */
async function segarkanKonfirmasi(db) {
  if (!idSheet() || Date.now() - dibacaPada < JEDA_BACA_MS) return null;
  try {
    const [[judul = [], ...isi]] = await bukaSheet(idSheet()).baca([`'${TAB_PASANGAN}'!A:Z`]);
    const [kunci, jawaban, catatan] = ['Kunci', 'Konfirmasi', 'Catatan konfirmasi'].map((n) => judul.indexOf(n));
    if (Math.min(kunci, jawaban, catatan) < 0) throw new Error('kolom Kunci, Konfirmasi, atau Catatan konfirmasi tidak ada');
    L.simpanKonfirmasi(db, isi.map((b) => ({ kunci: b[kunci], jawaban: b[jawaban], catatan: b[catatan] })));
    dibacaPada = Date.now();
    return null;
  } catch (e) {
    console.error(`Konfirmasi di tab ${TAB_PASANGAN} tidak terbaca: ${e.message}`);
    return 'Kolom Konfirmasi di sheet sedang tidak terbaca, jadi ini memakai konfirmasi terakhir yang tersimpan.';
  }
}

// ========== TOOL ==========

const bolehPo = (peran) => punyaPeran(peran, 'OPERATOR', 'KEUANGAN', 'SALES');
const bolehUang = (peran) => punyaPeran(peran, 'OPERATOR', 'KEUANGAN');

/** Kosong di grup, untuk peran lain, dan selama datanya belum dimuat di database ini. */
function toolsLampau(ctx) {
  if (ctx.grup || !bolehPo(ctx.peran)) return [];
  const r = L.rentang(ctx.db);
  if (!r) return [];
  const uang = bolehUang(ctx.peran);
  const pasangan = uang && !!L.pasanganSejak(ctx.db);
  return [{
    type: 'function',
    function: {
      name: 'cari_data_lampau',
      description: `Cari atau rekap DATA LAMPAU: riwayat chat grup PO${uang ? ' dan Payment' : ''} dari ${r.dari} sampai ${r.sampai}, sebelum laporan dicatat lewat bot. Pakai kalau ditanya PO${uang ? ', pembayaran, atau obrolan' : ''} lama ("Toko Maju pernah order apa aja?", "total Lemon Madu bulan Juli"${uang ? ', "transfer Toko Maju bulan lalu"' : ''}${pasangan ? ', "PO Toko Maju yang Juli sudah dibayar belum?"' : ''}), juga kalau tool lain tidak menemukannya. Hanya membaca, tidak bisa diubah.`,
      parameters: {
        type: 'object',
        properties: {
          apa: { type: 'string', enum: ['PO', ...(uang ? ['PEMBAYARAN', 'CHAT'] : []), ...(pasangan ? ['PASANGAN'] : [])], description: uang ? `CHAT = isi pesan aslinya, kalau yang dicari bukan PO atau pembayaran.${pasangan ? ' PASANGAN = PO dicocokkan dengan pembayarannya: sudah dibayar atau belum, transfer ini untuk PO mana, dan mana yang perlu dikonfirmasi.' : ''}` : 'Isi PO.' },
          toko: { type: 'string', description: 'Nama toko atau sebagian namanya, contoh "Maju".' },
          produk: { type: 'string', description: `${pasangan ? 'PO dan PASANGAN' : 'Khusus PO'}: nama barang atau sebagian, contoh "lemon madu 250".` },
          kata_kunci: { type: 'string', description: uang ? 'PO: nomor PO, nama sales, atau catatan. PEMBAYARAN: nama di bukti, bank, atau keterangan. CHAT: kata di pesannya.' : 'Nomor PO, nama sales, atau catatan.' },
          ...(uang ? { nominal: { type: 'integer', description: `${pasangan ? 'PEMBAYARAN dan PASANGAN' : 'Khusus PEMBAYARAN'}: nominal persis, tanpa titik.` } } : {}),
          ...(pasangan ? { status: { type: 'string', enum: Object.keys(STATUS), description: 'Khusus PASANGAN. Kosongkan untuk semua.' } } : {}),
          dari: { type: 'string', description: `Tanggal awal YYYY-MM-DD.${pasangan ? ' Untuk PASANGAN yang dilihat tanggal PO-nya, atau tanggal bayar kalau tidak ada PO-nya.' : ''}` },
          sampai: { type: 'string', description: 'Tanggal akhir YYYY-MM-DD (ikut dihitung).' },
          rekap: { type: 'string', enum: ['TOTAL', 'TOKO', 'BULAN', 'PRODUK'], description: 'Isi kalau ditanya jumlah, total, terbanyak, atau perbandingan; angkanya dihitung sistem. PRODUK hanya untuk PO. Kosongkan untuk melihat daftarnya.' },
          perlu_cek: { type: 'boolean', description: 'true untuk yang masih perlu dicek saja.' },
        },
        required: ['apa'],
      },
    },
  }];
}

function aturan(ctx) {
  if (!toolsLampau(ctx).length) return '';
  return `
DATA LAMPAU:
- Ditanya PO${bolehUang(ctx.peran) ? ', pembayaran, atau obrolan grup' : ''} dari sebelum memakai bot: cari_data_lampau. Jawab ringkas dengan tanggalnya, dan sebutkan kalau datanya masih perlu dicek.
${bolehUang(ctx.peran) && L.pasanganSejak(ctx.db) ? `- Ditanya PO lama sudah dibayar atau belum: apa PASANGAN. "Belum ketemu pembayaran" BUKAN berarti belum dibayar, karena bisa tunai atau buktinya tidak dikirim ke grup. Bilang begitu, dan jangan menyebutnya utang atau tunggakan.
- Pasangan yang perlu konfirmasi disebut sebagai perkiraan. Konfirmasinya diisi di sheet, tab "${TAB_PASANGAN}", kolom Konfirmasi (Benar / Salah / Selesai), bukan lewat chat.
` : ''}- Hanya untuk menjawab pertanyaan. JANGAN dipakai mengisi harga, jumlah, atau barang di PO baru.
- Yang punya juga_tercatat_sebagai (DUMP atau LAP) jangan dihitung dua kali dengan data dari tool lain.
`;
}

const bersih = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)));

const barang = (b) => `${b.qty == null ? 'jumlah tidak tertulis' : tampilQty(b.qty)}${b.satuan ? ` ${b.satuan}` : ''} ${b.produk}${b.harga == null ? '' : ` @${rupiah(b.harga)}`}${b.catatan ? ` (${b.catatan})` : ''}`;

/** Jumlah harga barangnya, hanya kalau semuanya tertulis, supaya nilai yang belum lengkap tidak dibaca sebagai total. */
function nilaiPo(p) {
  if (p.barang.some((b) => b.qty == null || b.harga == null)) return p.total == null ? 'harga tidak tertulis lengkap' : `${rupiah(p.total)} (total yang tertulis di PO)`;
  return rupiah(Math.round(p.barang.reduce((a, b) => a + b.qty * b.harga, 0)));
}

const barisPo = (p) => bersih({ sumber: p.sumber, no_po: p.no_po, tanggal: p.tanggal, toko: p.toko || 'toko tidak tertulis', sales: p.sales, minta_kirim: p.kirim, barang: p.barang.map(barang), nilai: nilaiPo(p), catatan: p.catatan, perlu_dicek: p.cek, juga_tercatat_sebagai: p.sudah_ada, file: p.tautan });
const barisBayar = (b) => bersih({ sumber: b.sumber, tanggal: b.tanggal, dari: b.toko || 'tidak tertulis', jenis: b.jenis, bank: b.bank, nominal: rupiah(b.nominal) || 'tidak terbaca', untuk: b.untuk, nama_di_bukti: b.nama, catatan: b.catatan, perlu_dicek: b.cek, juga_tercatat_sebagai: b.sudah_ada, foto: b.tautan });
const barisChat = (c) => bersih({ waktu: c.waktu, grup: c.grup === 'PO' ? 'PO' : 'Payment', pengirim: c.pengirim, teks: potong(c.teks || '', 600), lampiran: c.file });

function barisPasangan(x) {
  const po = x.po && bersih({ tanggal: x.tgl_po, no_po: x.no_po, sales: x.sales, barang: x.barang.map(barang), nilai: x.hitung_po ? rupiah(x.nilai_po) || 'harga tidak tertulis' : 'PO ini dibayar beberapa kali, nilainya ada di baris yang lain', sumber: x.po_tercatat || x.po });
  const bayar = x.bayar && bersih({ tanggal: x.tgl_bayar, jenis: x.jenis, untuk_po_ini: rupiah(x.dibayar), nominal_di_bukti: x.nominal !== x.dibayar ? rupiah(x.nominal) : null, untuk: x.untuk, foto: x.tautan, sumber: x.bayar_tercatat || x.bayar });
  return bersih({ toko: x.toko || 'tidak tertulis', status: x.status_akhir, po, pembayaran: bayar, selisih: x.selisih ? `${x.selisih < 0 ? 'kurang' : 'lebih'} ${rupiah(Math.abs(x.selisih))}` : null, dibayar_setelah_hari: x.lama, keyakinan: x.keyakinan, alasan: x.alasan, konfirmasi: x.jawaban, catatan_konfirmasi: x.catatan_konfirmasi && potong(String(x.catatan_konfirmasi), 300) });
}

const namaRekap = (r) => r.nama || 'toko tidak tertulis';
const rekapPo = (r) => bersih({ nama: namaRekap(r), jumlah_po: r.po, qty: r.qty.map((q) => `${tampilQty(q.qty)} ${q.satuan || '(satuan tidak tertulis)'}`), nilai: r.nilai ? rupiah(r.nilai) : null, po_tanpa_harga_lengkap: r.tanpa_harga || null, pertama: r.pertama, terakhir: r.terakhir });
const rekapBayar = (r) => bersih({ nama: namaRekap(r), jumlah_pembayaran: r.pembayaran, uang_masuk: rupiah(r.uang_masuk), cek_giro: r.cek_giro ? rupiah(r.cek_giro) : null, tanpa_nominal: r.tanpa_nominal || null, pertama: r.pertama, terakhir: r.terakhir });

const rekapPasangan = (r) => bersih({
  nama: namaRekap(r), jumlah_po: r.po, nilai_po: r.nilai_po ? rupiah(r.nilai_po) : null, po_tanpa_harga: r.tanpa_harga || null, uang_masuk: rupiah(r.uang_masuk), sudah_cocok_atau_selesai: rupiah(r.beres),
  perlu_konfirmasi: r.ragu ? `${r.ragu} baris, ${rupiah(r.ragu_rp)}` : null, po_belum_ketemu_pembayaran: r.po_belum ? `${r.po_belum} PO, nilai yang tertulis ${rupiah(r.po_belum_rp)}` : null,
  pembayaran_belum_ketemu_po: r.bayar_belum ? rupiah(r.bayar_belum) : null, pembayaran_tanpa_po_di_grup: r.tanpa_po ? rupiah(r.tanpa_po) : null, rata_rata_hari_sampai_dibayar: r.lama,
});

const CATATAN_REKAP = {
  PO: 'nilai cuma dari barang yang harganya tertulis. Kalau ada po_tanpa_harga_lengkap, sebutkan bahwa nilainya belum semua. PO lama kebanyakan memang tidak menulis harga.',
  PEMBAYARAN: 'uang_masuk = transfer dan setoran tunai. Cek giro dihitung terpisah karena belum tentu cair. Yang dihitung cuma yang buktinya dikirim ke grup.',
  PASANGAN: 'po_belum_ketemu_pembayaran bukan berarti belum dibayar. pembayaran_tanpa_po_di_grup = pembayarnya tidak pernah kirim PO di grup, atau membayar per periode.',
};
const APA = {
  PO: { per: L.PER_PO, cari: L.cariPo, rekap: L.rekapPo, baris: barisPo, barisRekap: rekapPo },
  PEMBAYARAN: { per: L.PER_BAYAR, cari: L.cariBayar, rekap: L.rekapBayar, baris: barisBayar, barisRekap: rekapBayar },
  PASANGAN: { per: L.PER_PASANGAN, cari: L.cariPasangan, rekap: L.rekapPasangan, baris: barisPasangan, barisRekap: rekapPasangan },
};

function buatEksekutorLampau(ctx) {
  return {
    async cari_data_lampau({ apa, toko, produk, kata_kunci: kata, nominal, status, dari, sampai, rekap, perlu_cek: perluCek }) {
      if (ctx.grup) return { error: 'Data lampau cuma bisa ditanyakan lewat chat pribadi.' };
      if (apa === 'PO' ? !bolehPo(ctx.peran) : !bolehUang(ctx.peran)) return { error: apa === 'PO' ? 'PO lama cuma untuk sales, keuangan, dan operator.' : 'Pembayaran dan chat lama cuma untuk keuangan dan operator.' };
      const r = L.rentang(ctx.db);
      if (!r) return { error: 'Data lampau belum dimuat di bot ini.' };
      const tglDari = dari ? parseTanggalIndo(dari) : null;
      const tglSampai = sampai ? parseTanggalIndo(sampai) : null;
      if ((dari && !tglDari) || (sampai && !tglSampai)) return { error: 'Tanggal tidak terbaca, pakai YYYY-MM-DD.' };
      const filter = { toko, produk, kata, nominal: Number(nominal) || null, dari: tglDari, sampai: tglSampai, perluCek: !!perluCek };
      let cakupan = `chat grup ${r.dari} sampai ${r.sampai}`;
      let info = {};
      if (apa === 'PASANGAN') {
        const sejak = L.pasanganSejak(ctx.db);
        if (!sejak) return { error: 'Pasangan PO dan pembayaran belum dimuat di bot ini.' };
        if (status && !STATUS[status]) return { error: `Status tidak dikenal. Pilihannya: ${Object.keys(STATUS).join(', ')}.` };
        filter.status = STATUS[status] || (perluCek ? S.RAGU : null);
        cakupan = `PO sejak ${sejak} sampai ${r.sampai}, karena bukti bayar baru dikirim ke grup sejak itu`;
        const gagal = await segarkanKonfirmasi(ctx.db);
        if (gagal) info = { peringatan: gagal };
      }
      const kosong = { ok: true, cakupan, ...info, jumlah: 0, catatan: 'Tidak ada yang cocok. Coba nama yang lebih pendek sebelum bilang tidak ada.' };

      if (apa === 'CHAT') {
        const h = L.cariChat(ctx.db, { ...filter, kata: [toko, produk, kata].filter(Boolean).join(' ') }, MAKS_BARIS);
        return h.total ? { ok: true, cakupan, jumlah: h.total, ...sisa(h), hasil: h.rows.map(barisChat) } : kosong;
      }
      const x = APA[apa];
      if (!x) return { error: `Tidak ada pencarian ${apa}.` };
      if (rekap) {
        if (!x.per[rekap]) return { error: `Rekap ${rekap} tidak ada untuk ${apa}.` };
        const h = x.rekap(ctx.db, filter, rekap, MAKS_REKAP);
        return h.total ? { ok: true, cakupan, ...info, rekap_per: rekap, jumlah: h.total, ...sisa(h), hasil: h.rows.map(x.barisRekap), catatan: CATATAN_REKAP[apa] } : kosong;
      }
      const h = x.cari(ctx.db, filter, MAKS_BARIS);
      return h.total ? { ok: true, cakupan, ...info, jumlah: h.total, ...sisa(h), hasil: h.rows.map(x.baris) } : kosong;
    },
  };
}

const sisa = (h) => (h.total > h.rows.length ? { ditampilkan: `${h.rows.length} teratas saja. Untuk angka total pakai rekap, jangan menjumlah sendiri.` } : {});

/** Untuk tes: ganti pembaca sheet, dan baca ulang tanpa menunggu jeda. */
function _setSheet(buka) {
  bukaSheet = buka || buatApi;
  dibacaPada = 0;
}

module.exports = { toolsLampau, aturan, buatEksekutorLampau, _setSheet };
