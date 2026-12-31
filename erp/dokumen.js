// Render PDF Invoice & Surat Jalan dari template HTML menggunakan Puppeteer (PRD Bagian 8, BR-04, BR-08, BR-14)

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { rapikanSatuan, tampilQty, hitungTotal, tulisKemasan } = require('./satuan');
const { TEMPO_HARI } = require('./nomor');
const { rupiah, tglDMY, terbilang, geserHari } = require('../utils');

const ROOT = path.resolve(__dirname, '..');
const TPL_INV = path.join(ROOT, 'templates', 'invoice.html');
const TPL_SJ = path.join(ROOT, 'templates', 'surat-jalan.html');
const TPL_KW = path.join(ROOT, 'templates', 'kwitansi.html');
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
/** Satu-satunya rekening yang tercetak di invoice dan kwitansi. */
const REKENING = { bank: 'BCA', nomor: '1972828283', atas_nama: 'PT. Aljabar Sejahtera Asia' };
const BARIS_SJ = 19; // baris tabel surat jalan yang pas satu halaman
const LOGO_ALJABAR = path.join(ROOT, 'assets', 'logo-aljabar.png');
const DIR_HURUF = path.join(ROOT, 'assets', 'fonts');

let _browserPromise = null;

/** BR-04: data lama menulis botol sebagai "Pouch". */
const satuanCetak = (satuan) => (/^pouch$/i.test(satuan || '') ? 'Botol' : rapikanSatuan(satuan) || 'Botol');

/** BR-14: Escape semua teks dari input user sebelum masuk template HTML. */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fileKeDataUri(filePath) {
  if (!fs.existsSync(filePath)) return '';
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:image/png;base64,${b64}`;
}

function namaFileAman(prefix, nomor) {
  const bersih = String(nomor || 'DOK')
    .replace(/\//g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_');
  return `${prefix}-${bersih}.pdf`;
}

/** Isi {{NAMA}} di template sekali jalan, jadi teks dari user yang memuat "{{...}}" atau "$&" tetap tercetak apa adanya. */
const isiTemplate = (file, nilai) => fs.readFileSync(file, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => nilai[k] ?? '');

let _huruf = null;
/** Open Sans ditanam di PDF, karena server Linux tidak punya font yang dipakai di format aslinya. */
function huruf() {
  _huruf ??= [400, 600, 700].map((tebal) => `@font-face { font-family: 'Open Sans'; font-weight: ${tebal}; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(DIR_HURUF, `open-sans-latin-${tebal}-normal.woff2`)).toString('base64')}) format('woff2'); }`).join('\n');
  return _huruf;
}

const totalBaris = (it) => it.total ?? hitungTotal(it.qty, it.harga);
const jumlahkan = (data) => data.subtotal ?? (data.items || []).reduce((a, it) => a + totalBaris(it), 0);
/** Barang tanpa harga cuma yang memang gratis (sample, bonus): PO tidak bisa tercatat kalau harganya belum jelas. */
const cetakHarga = (it) => (it.harga > 0 ? rupiah(it.harga) : 'Gratis');

/** Jatuh tempo ikut yang dicatat di invoicenya. data.retur dan data.terbayar cuma ada kalau dicetak ulang sesudah dipotong atau dicicil. */
function renderInvoiceHtml(data) {
  const subtotal = jumlahkan(data);
  const total = subtotal - (data.retur || 0);
  const sisa = Math.max(0, total - (data.terbayar || 0));
  const baris = (data.items || []).map((it) => `<tr>
        <td class="l">${escapeHtml(it.produk || it.nama_produk || '')}${tulisKemasan(it) ? `<div class="kemasan">${escapeHtml(tulisKemasan(it))}</div>` : ''}</td>
        <td class="r">${escapeHtml(tampilQty(it.qty))}</td>
        <td class="c">${escapeHtml(satuanCetak(it.satuan))}</td>
        <td class="r">${cetakHarga(it)}</td>
        <td class="r">${rupiah(totalBaris(it))}</td>
      </tr>`);
  const rincian = [
    ['SUBTOTAL', subtotal],
    data.retur ? ['RETUR', -data.retur] : null,
    ['TOTAL', total],
    data.terbayar ? ['SUDAH DIBAYAR', -data.terbayar] : null,
    ['SISA TAGIHAN', sisa],
  ].filter(Boolean);
  return isiTemplate(TPL_INV, {
    HURUF: huruf(),
    LOGO_ALJABAR: fileKeDataUri(LOGO_ALJABAR),
    NO_INV: escapeHtml(data.no_inv || ''),
    NAMA_TOKO: escapeHtml(data.nama_dokumen || data.toko_nama || ''),
    ALAMAT_TOKO: escapeHtml(data.alamat || ''),
    TANGGAL: tglDMY(data.tanggal),
    JATUH_TEMPO: tglDMY(data.jatuh_tempo || geserHari(data.tanggal, TEMPO_HARI)),
    MOHON_BAYAR: sisa ? `Rp. ${rupiah(sisa)}` : 'LUNAS',
    NO_PO: data.no_po_toko ? `<div class="po">No. PO: <b>${escapeHtml(data.no_po_toko)}</b></div>` : '',
    BARIS_ITEM: baris.join('\n'),
    BARIS_TOTAL: rincian.map(([nama, n]) => `<tr${nama === 'SISA TAGIHAN' ? ' class="sisa"' : ''}><td>${nama}</td><td class="r" style="width:12%;">Rp</td><td class="r" style="width:28%;">${rupiah(n)}</td></tr>`).join('\n'),
    BANK: REKENING.bank,
    NO_REKENING: REKENING.nomor,
    ATAS_NAMA: REKENING.atas_nama,
  });
}

/** Mengikuti nota surat jalan cetakan Aljabar, termasuk harganya. Kolom Cek dan tanda tangan diisi tangan. */
function renderSuratJalanHtml(data) {
  const items = data.items || [];
  const baris = items.map((it, i) => `<tr>
        <td class="c">${i + 1}</td>
        <td>${escapeHtml(it.produk || it.nama_produk || '')}</td>
        <td class="c">${escapeHtml(tampilQty(it.qty))} ${escapeHtml(satuanCetak(it.satuan))}${tulisKemasan(it) ? `<div class="kemasan">${escapeHtml(tulisKemasan(it))}</div>` : ''}</td>
        <td></td>
        <td class="r">${cetakHarga(it)}</td>
        <td class="r">${rupiah(totalBaris(it))}</td>
      </tr>`);
  // nama panjang dan keterangan karton memakan dua baris, jadi baris kosongnya dikurangi supaya tanda tangannya tetap di halaman yang sama
  const dobel = items.filter((it) => tulisKemasan(it) || (it.produk || '').length > 32).length;
  while (baris.length + Math.ceil(dobel / 2) < BARIS_SJ) baris.push(`<tr>${'<td></td>'.repeat(6)}</tr>`);
  return isiTemplate(TPL_SJ, {
    HURUF: huruf(),
    LOGO_ALJABAR: fileKeDataUri(LOGO_ALJABAR),
    NAMA_TOKO: escapeHtml(data.nama_dokumen || data.toko_nama || ''),
    ALAMAT_TOKO: escapeHtml(data.alamat || ''),
    NO_SJ: escapeHtml(data.no_sj || data.no_inv || ''),
    NO_PO: escapeHtml(data.no_po_toko || ''),
    TGL_KIRIM: tglDMY(data.tanggal),
    DRIVER: escapeHtml(data.driver_nama || ''),
    BARIS_ITEM: baris.join('\n'),
    // BR-08 (ASUMSI): barang titipan ditandai supaya tidak dikira beli putus
    KETERANGAN: String(data.jenis_toko || '').toUpperCase() === 'KONSINYASI' ? 'PRODUCT CONSIGNMENT FRESH' : '',
    TOTAL: rupiah(jumlahkan(data)),
  });
}

async function getBrowser() {
  if (!_browserPromise) {
    // gagal dibuka atau tertutup sendiri: lupakan, supaya dokumen berikutnya membuka yang baru
    const lupakan = () => {
      _browserPromise = null;
    };
    _browserPromise = puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    _browserPromise.then((b) => b.on('disconnected', lupakan), lupakan);
  }
  return _browserPromise;
}

async function tutupBrowser() {
  if (_browserPromise) {
    const b = await _browserPromise;
    _browserPromise = null;
    await b.close();
  }
}

/** kaki: teks kecil di bawah tiap halaman, bersama nomor halamannya. */
async function renderHtmlKePdf(html, outPath, kaki) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: outPath,
      printBackground: true,
      preferCSSPageSize: true, // ukuran dan posisi kertas ada di templatenya
      ...(kaki && {
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: `<style>${huruf()}</style><div style="width:100%;padding:0 17mm;display:flex;justify-content:space-between;font-family:'Open Sans',sans-serif;font-size:7.5pt;color:#6b7280;"><span>${escapeHtml(kaki)}</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
      }),
    });
  } finally {
    await page.close();
  }
  return outPath;
}

const kakiInvoice = (data) => `Sales Invoice #${data.no_inv}`;

/**
 * Buat 2 PDF: Invoice dan Surat Jalan.
 * Mengembalikan { pdf_inv, pdf_sj }.
 */
async function buatDokumenPengiriman(data, dirDokumen) {
  const outDir = dirDokumen || path.resolve(process.env.DIR_DOKUMEN || path.join(ROOT, 'data', 'dokumen'));
  const invPath = path.join(outDir, namaFileAman('INV', data.no_inv));
  const sjPath = path.join(outDir, namaFileAman('SJ', data.no_sj || data.no_inv));

  const invHtml = renderInvoiceHtml(data);
  const sjHtml = renderSuratJalanHtml(data);

  await renderHtmlKePdf(invHtml, invPath, kakiInvoice(data));
  await renderHtmlKePdf(sjHtml, sjPath);

  return { pdf_inv: invPath, pdf_sj: sjPath };
}

/** Kwitansi per invoice, segaya dengan invoicenya. Tempat tanda tangannya kosong. */
function renderKwitansiHtml(data) {
  const [y, m, d] = String(data.tanggal).split('-');
  const nama = process.env.KWITANSI_PENANDATANGAN;
  return isiTemplate(TPL_KW, {
    HURUF: huruf(),
    LOGO_ALJABAR: fileKeDataUri(LOGO_ALJABAR),
    NO_KWITANSI: escapeHtml(data.no_kwitansi),
    NAMA_TOKO: escapeHtml(data.nama_dokumen || data.toko_nama || ''),
    TERBILANG: escapeHtml(terbilang(data.jumlah)),
    NO_INV: escapeHtml(data.no_inv),
    METODE: escapeHtml(process.env.KWITANSI_METODE || `Transfer ke rekening ${REKENING.bank} ${REKENING.nomor} a.n. ${REKENING.atas_nama}`),
    JUMLAH: rupiah(data.jumlah),
    KOTA: escapeHtml(process.env.KWITANSI_KOTA || 'Depok'),
    TANGGAL_PANJANG: escapeHtml(`${Number(d)} ${BULAN_PANJANG[Number(m) - 1]} ${y}`),
    PENANDATANGAN: nama ? `<div class="nama">${escapeHtml(nama)}</div>` : '',
  });
}

function dirKeluaran(dirDokumen) {
  return dirDokumen || path.resolve(process.env.DIR_DOKUMEN || path.join(ROOT, 'data', 'dokumen'));
}

/** Tahap 3: surat jalan saja (saat DO dibuat). */
async function buatPdfSuratJalan(data, dirDokumen) {
  const sjPath = path.join(dirKeluaran(dirDokumen), namaFileAman('SJ', data.no_sj));
  await renderHtmlKePdf(renderSuratJalanHtml(data), sjPath);
  return sjPath;
}

/** Tahap 3: invoice saja (saat barang diterima toko). data.tanggal = tanggal invoice, data.tanggal_kirim = tanggal DO. */
async function buatPdfInvoice(data, dirDokumen) {
  const invPath = path.join(dirKeluaran(dirDokumen), namaFileAman('INV', data.no_inv));
  await renderHtmlKePdf(renderInvoiceHtml(data), invPath, kakiInvoice(data));
  return invPath;
}

async function buatPdfKwitansi(data, dirDokumen) {
  const kwPath = path.join(dirKeluaran(dirDokumen), namaFileAman('KW', data.no_kwitansi));
  await renderHtmlKePdf(renderKwitansiHtml(data), kwPath);
  return kwPath;
}

module.exports = {
  buatPdfKwitansi,
  renderKwitansiHtml,
  buatPdfSuratJalan,
  buatPdfInvoice,
  escapeHtml,
  namaFileAman,
  renderInvoiceHtml,
  renderSuratJalanHtml,
  buatDokumenPengiriman,
  tutupBrowser,
};
