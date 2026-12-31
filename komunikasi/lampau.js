// Menanyakan data lampau lewat chat pribadi: PO, pembayaran, dan isi chat grup PO dan Payment dari sebelum bot dipakai
// (erp/lampau.js). Hanya membaca. PO memuat harga jual, jadi untuk sales, keuangan, dan operator; pembayaran dan chat asli
// (ada nomor rekening dan telepon) hanya untuk keuangan dan operator.

const L = require('../erp/lampau');
const { punyaPeran } = require('../erp/pengguna');
const { tampilQty } = require('../erp/satuan');
const { rupiah: angkaRupiah, parseTanggalIndo, potong } = require('../utils');

const rupiah = (n) => (n == null ? null : `Rp${angkaRupiah(n)}`);
const MAKS_BARIS = 20;
const MAKS_REKAP = 40;

const bolehPo = (peran) => punyaPeran(peran, 'OPERATOR', 'KEUANGAN', 'SALES');
const bolehUang = (peran) => punyaPeran(peran, 'OPERATOR', 'KEUANGAN');

/** Kosong di grup, untuk peran lain, dan selama datanya belum dimuat di database ini. */
function toolsLampau(ctx) {
  if (ctx.grup || !bolehPo(ctx.peran)) return [];
  const r = L.rentang(ctx.db);
  if (!r) return [];
  const uang = bolehUang(ctx.peran);
  return [{
    type: 'function',
    function: {
      name: 'cari_data_lampau',
      description: `Cari atau rekap DATA LAMPAU: riwayat chat grup PO${uang ? ' dan Payment' : ''} dari ${r.dari} sampai ${r.sampai}, sebelum laporan dicatat lewat bot. Pakai kalau ditanya PO${uang ? ', pembayaran, atau obrolan' : ''} lama ("Toko Maju pernah order apa aja?", "total Lemon Madu bulan Juli"${uang ? ', "transfer Toko Maju bulan lalu"' : ''}), juga kalau tool lain tidak menemukannya. Hanya membaca, tidak bisa diubah.`,
      parameters: {
        type: 'object',
        properties: {
          apa: { type: 'string', enum: uang ? ['PO', 'PEMBAYARAN', 'CHAT'] : ['PO'], description: uang ? 'CHAT = isi pesan aslinya, kalau yang dicari bukan PO atau pembayaran.' : 'Isi PO.' },
          toko: { type: 'string', description: 'Nama toko atau sebagian namanya, contoh "Maju".' },
          produk: { type: 'string', description: 'Khusus PO: nama barang atau sebagian, contoh "lemon madu 250".' },
          kata_kunci: { type: 'string', description: uang ? 'PO: nomor PO, nama sales, atau catatan. PEMBAYARAN: nama di bukti, bank, atau keterangan. CHAT: kata di pesannya.' : 'Nomor PO, nama sales, atau catatan.' },
          ...(uang ? { nominal: { type: 'integer', description: 'Khusus PEMBAYARAN: nominal persis, tanpa titik.' } } : {}),
          dari: { type: 'string', description: 'Tanggal awal YYYY-MM-DD.' },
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
- Hanya untuk menjawab pertanyaan. JANGAN dipakai mengisi harga, jumlah, atau barang di PO baru.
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

const namaRekap = (r) => r.nama || 'toko tidak tertulis';
const rekapPo = (r) => bersih({ nama: namaRekap(r), jumlah_po: r.po, qty: r.qty.map((q) => `${tampilQty(q.qty)} ${q.satuan || '(satuan tidak tertulis)'}`), nilai: r.nilai ? rupiah(r.nilai) : null, po_tanpa_harga_lengkap: r.tanpa_harga || null, pertama: r.pertama, terakhir: r.terakhir });
const rekapBayar = (r) => bersih({ nama: namaRekap(r), jumlah_pembayaran: r.pembayaran, uang_masuk: rupiah(r.uang_masuk), cek_giro: r.cek_giro ? rupiah(r.cek_giro) : null, tanpa_nominal: r.tanpa_nominal || null, pertama: r.pertama, terakhir: r.terakhir });

const CATATAN_REKAP = {
  PO: 'nilai cuma dari barang yang harganya tertulis. Kalau ada po_tanpa_harga_lengkap, sebutkan bahwa nilainya belum semua. PO lama kebanyakan memang tidak menulis harga.',
  PEMBAYARAN: 'uang_masuk = transfer dan setoran tunai. Cek giro dihitung terpisah karena belum tentu cair. Yang dihitung cuma yang buktinya dikirim ke grup.',
};

function buatEksekutorLampau(ctx) {
  return {
    async cari_data_lampau({ apa, toko, produk, kata_kunci: kata, nominal, dari, sampai, rekap, perlu_cek: perluCek }) {
      if (ctx.grup) return { error: 'Data lampau cuma bisa ditanyakan lewat chat pribadi.' };
      if (apa === 'PO' ? !bolehPo(ctx.peran) : !bolehUang(ctx.peran)) return { error: apa === 'PO' ? 'PO lama cuma untuk sales, keuangan, dan operator.' : 'Pembayaran dan chat lama cuma untuk keuangan dan operator.' };
      const r = L.rentang(ctx.db);
      if (!r) return { error: 'Data lampau belum dimuat di bot ini.' };
      const tglDari = dari ? parseTanggalIndo(dari) : null;
      const tglSampai = sampai ? parseTanggalIndo(sampai) : null;
      if ((dari && !tglDari) || (sampai && !tglSampai)) return { error: 'Tanggal tidak terbaca, pakai YYYY-MM-DD.' };
      const filter = { toko, produk, kata, nominal: Number(nominal) || null, dari: tglDari, sampai: tglSampai, perluCek: !!perluCek };
      const cakupan = `chat grup ${r.dari} sampai ${r.sampai}`;
      const kosong = { ok: true, cakupan, jumlah: 0, catatan: 'Tidak ada yang cocok. Coba nama yang lebih pendek sebelum bilang tidak ada.' };

      if (apa === 'CHAT') {
        const h = L.cariChat(ctx.db, { ...filter, kata: [toko, produk, kata].filter(Boolean).join(' ') }, MAKS_BARIS);
        return h.total ? { ok: true, cakupan, jumlah: h.total, ...sisa(h), hasil: h.rows.map(barisChat) } : kosong;
      }
      const po = apa === 'PO';
      if (rekap) {
        if (!(po ? L.PER_PO : L.PER_BAYAR)[rekap]) return { error: `Rekap ${rekap} tidak ada untuk ${apa}.` };
        const h = (po ? L.rekapPo : L.rekapBayar)(ctx.db, filter, rekap, MAKS_REKAP);
        return h.total ? { ok: true, cakupan, rekap_per: rekap, jumlah: h.total, ...sisa(h), hasil: h.rows.map(po ? rekapPo : rekapBayar), catatan: CATATAN_REKAP[apa] } : kosong;
      }
      const h = (po ? L.cariPo : L.cariBayar)(ctx.db, filter, MAKS_BARIS);
      return h.total ? { ok: true, cakupan, jumlah: h.total, ...sisa(h), hasil: h.rows.map(po ? barisPo : barisBayar) } : kosong;
    },
  };
}

const sisa = (h) => (h.total > h.rows.length ? { ditampilkan: `${h.rows.length} teratas saja. Untuk angka total pakai rekap, jangan menjumlah sendiri.` } : {});

module.exports = { toolsLampau, aturan, buatEksekutorLampau };
