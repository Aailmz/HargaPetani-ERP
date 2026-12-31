// Mode komunikasi: orang chat bot secara pribadi, bot merapikan isinya lalu meneruskan ke grup yang sesuai.
// Laporan PO dan barang diterima sekaligus menghasilkan surat jalan dan invoice (dokumen.js), laporan pembayaran mengisi invoicenya
// (bayar.js), laporan bahan dan produksi dicatat per batch (batch.js); DOKUMEN_ERP=off mematikan semuanya.
// MODE_BOT=erp menyalakan lagi alur ERP lama.

const JENIS = {
  PO: { label: 'Purchase Order', emoji: '📦', env: 'GRUP_PO', tujuan: 'PO', keterangan: 'pesanan toko atau pembeli, termasuk perubahan dan pembatalannya' },
  STOK: { label: 'Tanya Stok', emoji: '📊', env: 'GRUP_PRODUKSI', tujuan: 'Produksi', keterangan: 'pertanyaan atau permintaan stok barang (boleh dari siapa pun)' },
  PRODUKSI: { label: 'Produksi', emoji: '🏭', env: 'GRUP_PRODUKSI', tujuan: 'Produksi', keterangan: 'hasil produksi, rencana atau permintaan produksi, bahan baku' },
  PENGIRIMAN: { label: 'Pengiriman', emoji: '🚚', env: 'GRUP_DELIVERY', tujuan: 'Delivery', keterangan: 'barang jalan, barang sampai, surat jalan, bukti terima, retur' },
  PEMBAYARAN: { label: 'Pembayaran & Invoice', emoji: '💰', env: 'GRUP_KEUANGAN', tujuan: 'Payment & Invoice', keterangan: 'bukti transfer, setoran, giro, invoice, tukar faktur, tagihan' },
  CANVASSING: { label: 'Laporan Canvassing', emoji: '🛒', env: 'GRUP_CANVASSING', tujuan: 'Canvassing', keterangan: 'kunjungan toko, hasil canvassing, prospek' },
  GROWTH: { label: 'Laporan Growth', emoji: '🌱', env: 'GRUP_GROWTH', tujuan: 'Growth', keterangan: 'laporan kerja tim growth' },
  KENDALA: { label: 'Kendala', emoji: '⚠️', env: null, tujuan: 'operator', keterangan: 'masalah yang perlu diputuskan operator; dikirim ke chat pribadi operator, bukan ke grup' },
};
// Tim yang memakai tugas. Anggotanya = orang dengan peran ini; daftar pagi dan rekap sore masuk ke grup laporan jenisnya.
// hr: rekap sorenya memisahkan yang belum dan yang selesai per orang, lalu menagih yang belum (lihat rekap-tugas.js).
// teratas: nama depan yang selalu paling atas di rekap sore itu.
const TIM = {
  CANVASSING: { peran: 'SALES', nama: 'Canvassing' },
  GROWTH: { peran: 'GROWTH', nama: 'Growth', hr: true, teratas: 'Mirza' },
};
const BELUM_JELAS = 'BELUM_JELAS';
// Grup tujuan siaran: kode -> nama (STOK dan PRODUKSI memakai grup yang sama)
const GRUP = Object.fromEntries(Object.values(JENIS).filter((j) => j.env).map((j) => [j.env.replace('GRUP_', ''), j.tujuan]));

// Laporan orang lain yang boleh dilihat tiap peran (laporan sendiri selalu boleh, OPERATOR boleh semua)
const BOLEH_LIHAT = {
  OPERATOR: Object.keys(JENIS),
  SALES: ['PO', 'STOK', 'CANVASSING'],
  PRODUKSI: ['PO', 'STOK', 'PRODUKSI'],
  DRIVER: ['PO', 'PENGIRIMAN'],
  KEUANGAN: ['PO', 'PENGIRIMAN', 'PEMBAYARAN'],
  GROWTH: ['STOK', 'GROWTH'],
  PURCHASING: ['STOK', 'PRODUKSI'],
};

function modeKomunikasi() {
  return String(process.env.MODE_BOT || 'komunikasi').trim().toLowerCase() !== 'erp';
}

function dokumenAktif() {
  return String(process.env.DOKUMEN_ERP || 'on').trim().toLowerCase() !== 'off';
}

function bacaGrup(nama) {
  const s = String(process.env[nama] || '').trim();
  return s.endsWith('@g.us') ? s : null;
}

/** Grup percobaan: kalau diisi, SEMUA laporan grup diarahkan ke sana dan grup asli tidak disentuh. */
function grupUji() {
  return bacaGrup('GRUP_UJI');
}

/** JID grup tujuan jenis ini, atau null kalau belum diatur (atau memang tidak ke grup). */
function grupUntuk(jenis) {
  const j = JENIS[jenis];
  if (!j?.env) return null;
  return grupUji() || bacaGrup(j.env);
}

const jidGrup = (kode) => grupUji() || bacaGrup(`GRUP_${kode}`);

/** Jenis laporan yang masuk ke grup ini. Kosong = grup ini tidak dilayani bot sama sekali. */
function jenisDiGrup(jid) {
  return Object.keys(JENIS).filter((k) => grupUntuk(k) === jid);
}

/** Tim yang daftar tugasnya masuk ke grup ini (di grup percobaan bisa lebih dari satu). */
function timDiGrup(jid) {
  return Object.keys(TIM).filter((t) => grupUntuk(t) === jid);
}

function jenisBolehDilihat(peran = []) {
  return [...new Set(peran.flatMap((p) => BOLEH_LIHAT[p] || []))];
}

function labelTujuan(jenis) {
  const j = JENIS[jenis];
  if (!j) return 'belum jelas';
  if (!j.env) return 'operator (chat pribadi)';
  return grupUji() ? `grup percobaan (nantinya grup ${j.tujuan})` : `grup ${j.tujuan}`;
}

/** Untuk log saat start. */
function statusGrup() {
  if (grupUji()) return [`SEMUA laporan ke grup percobaan ${grupUji()}`];
  const env = [...new Set(Object.values(JENIS).map((j) => j.env).filter(Boolean))];
  return env.map((e) => `${e}: ${bacaGrup(e) || '(belum diisi, laporan jenis ini tidak bisa dikirim)'}`);
}

module.exports = { JENIS, TIM, GRUP, jidGrup, BELUM_JELAS, timDiGrup, modeKomunikasi, dokumenAktif, grupUji, grupUntuk, jenisDiGrup, jenisBolehDilihat, labelTujuan, statusGrup };
