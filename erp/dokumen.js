// Render PDF Invoice & Surat Jalan dari template HTML menggunakan Puppeteer (PRD Bagian 8, BR-04, BR-08, BR-14)

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { rapikanSatuan, tampilQty, hitungTotal } = require('./satuan');
const { rupiah, tglDMY, terbilang } = require('../utils');

const ROOT = path.resolve(__dirname, '..');
const TPL_INV = path.join(ROOT, 'templates', 'invoice.html');
const TPL_SJ = path.join(ROOT, 'templates', 'surat-jalan.html');
const TPL_KW = path.join(ROOT, 'templates', 'kwitansi.html');
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const METODE_KWITANSI_DEFAULT = 'Transfer Ke Rekening BNI No.2024525461 an. PT Aljabar Sejahtera Asia.';
const LOGO_ALJABAR = path.join(ROOT, 'assets', 'logo-aljabar.png');
const LOGO_ELOWRIE = path.join(ROOT, 'assets', 'logo-elowrie.png');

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

function renderInvoiceHtml(data) {
  const tpl = fs.readFileSync(TPL_INV, 'utf8');
  const items = data.items || [];
  const minRows = Math.max(3, items.length);
  const rowsHtml = [];

  for (let i = 0; i < minRows; i++) {
    const it = items[i];
    if (it) {
      const total = it.total != null ? it.total : hitungTotal(it.qty, it.harga);
      rowsHtml.push(`<tr>
        <td class="c">${i + 1}</td>
        <td>${escapeHtml(it.produk || it.nama_produk || '')}</td>
        <td class="c">${escapeHtml(tampilQty(it.qty))}</td>
        <td class="c">${escapeHtml(satuanCetak(it.satuan))}</td>
        <td class="r">${escapeHtml(rupiah(it.harga))}</td>
        <td class="r">${escapeHtml(rupiah(total))}</td>
      </tr>`);
    } else {
      rowsHtml.push(`<tr>
        <td class="c"></td>
        <td></td>
        <td class="c"></td>
        <td class="c"></td>
        <td class="r"></td>
        <td class="r">-</td>
      </tr>`);
    }
  }

  const subtotal = data.subtotal != null
    ? data.subtotal
    : items.reduce((acc, it) => acc + (it.total != null ? it.total : hitungTotal(it.qty, it.harga)), 0);

  const tgl = tglDMY(data.tanggal);
  const namaToko = (data.nama_dokumen || data.toko_nama || '').toUpperCase();

  return tpl
    .replace('{{LOGO_ALJABAR}}', fileKeDataUri(LOGO_ALJABAR))
    .replace('{{LOGO_ELOWRIE}}', fileKeDataUri(LOGO_ELOWRIE))
    .replace('{{NAMA_TOKO}}', escapeHtml(namaToko))
    .replace('{{ALAMAT_TOKO}}', escapeHtml(data.alamat || ''))
    .replace('{{NO_INV}}', escapeHtml(data.no_inv || ''))
    .replace('{{TGL_INV}}', escapeHtml(tgl))
    .replace('{{TGL_KIRIM}}', escapeHtml(data.tanggal_kirim ? tglDMY(data.tanggal_kirim) : tgl))
    .replace('{{NO_PO}}', escapeHtml(data.no_po_toko || ''))
    .replace('{{BARIS_ITEM}}', rowsHtml.join('\n'))
    .replace('{{SUBTOTAL}}', escapeHtml(rupiah(subtotal)))
    .replace('{{GRAND_TOTAL}}', escapeHtml(rupiah(subtotal)));
}

function renderSuratJalanHtml(data) {
  const tpl = fs.readFileSync(TPL_SJ, 'utf8');
  const items = data.items || [];
  const minRows = Math.max(4, items.length);
  // BR-08 (ASUMSI): KONSINYASI -> PRODUCT CONSIGNMENT FRESH; selain itu kosong
  const keterangan =
    String(data.jenis_toko || '').toUpperCase() === 'KONSINYASI'
      ? 'PRODUCT CONSIGNMENT FRESH'
      : '';

  // sel gabungan tidak bisa terpotong halaman: kalau barangnya banyak, tabelnya pindah semua dan halaman pertama kosong
  const gabung = minRows <= 10 ? minRows : 1;
  const rowsHtml = [];
  for (let i = 0; i < minRows; i++) {
    const it = items[i];
    const ketCell = i % gabung === 0 ? `<td class="ket" rowspan="${gabung}">${escapeHtml(keterangan)}</td>` : '';
    if (it) {
      rowsHtml.push(`<tr>
        <td class="c">${i + 1}</td>
        <td>${escapeHtml(it.produk || it.nama_produk || '')}</td>
        <td class="c">${escapeHtml(tampilQty(it.qty))}</td>
        <td class="c">${escapeHtml(satuanCetak(it.satuan))}</td>
        ${ketCell}
      </tr>`);
    } else {
      rowsHtml.push(`<tr>
        <td class="c"></td>
        <td>-</td>
        <td class="c"></td>
        <td class="c"></td>
        ${ketCell}
      </tr>`);
    }
  }

  const tgl = tglDMY(data.tanggal);
  const namaToko = (data.nama_dokumen || data.toko_nama || '').toUpperCase();

  return tpl
    .replace('{{LOGO_ALJABAR}}', fileKeDataUri(LOGO_ALJABAR))
    .replace('{{LOGO_ELOWRIE}}', fileKeDataUri(LOGO_ELOWRIE))
    .replace('{{NAMA_TOKO}}', escapeHtml(namaToko))
    .replace('{{ALAMAT_TOKO}}', escapeHtml(data.alamat || ''))
    .replace('{{NO_SJ}}', escapeHtml(data.no_sj || data.no_inv || ''))
    .replace('{{TGL_KIRIM}}', escapeHtml(tgl))
    .replace('{{BARIS_ITEM}}', rowsHtml.join('\n'));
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

async function renderHtmlKePdf(html, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    await page.pdf({
      path: outPath,
      format: 'A4',
      landscape: true,
      printBackground: true,
      preferCSSPageSize: true,
    });
  } finally {
    await page.close();
  }
  return outPath;
}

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

  await renderHtmlKePdf(invHtml, invPath);
  await renderHtmlKePdf(sjHtml, sjPath);

  return { pdf_inv: invPath, pdf_sj: sjPath };
}

/** Kwitansi per invoice (format mengikuti contoh kwitansi Aljabar). */
function renderKwitansiHtml(data) {
  const tpl = fs.readFileSync(TPL_KW, 'utf8');
  const [y, m, d] = String(data.tanggal).split('-');
  const jumlahDesimal = `${String(Math.round(data.jumlah)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.00`;
  return tpl
    .replace('{{LOGO_ALJABAR}}', fileKeDataUri(LOGO_ALJABAR))
    .replace('{{LOGO_ELOWRIE}}', fileKeDataUri(LOGO_ELOWRIE))
    .replace('{{NO_KWITANSI}}', escapeHtml(data.no_kwitansi))
    .replace('{{TANGGAL}}', escapeHtml(tglDMY(data.tanggal)))
    .replace('{{NAMA_TOKO}}', escapeHtml(String(data.nama_dokumen || data.toko_nama || '').toUpperCase()))
    .replace('{{TERBILANG}}', escapeHtml(terbilang(data.jumlah)))
    .replace('{{NO_INV}}', escapeHtml(data.no_inv))
    .replace('{{METODE}}', escapeHtml(process.env.KWITANSI_METODE || METODE_KWITANSI_DEFAULT))
    .replace('{{JUMLAH}}', escapeHtml(jumlahDesimal))
    .replace('{{KOTA}}', escapeHtml(process.env.KWITANSI_KOTA || 'Depok'))
    .replace('{{TANGGAL_PANJANG}}', escapeHtml(`${Number(d)} ${BULAN_PANJANG[Number(m) - 1]} ${y}`))
    .replace('{{PENANDATANGAN}}', escapeHtml(process.env.KWITANSI_PENANDATANGAN || ''));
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
  await renderHtmlKePdf(renderInvoiceHtml(data), invPath);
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
