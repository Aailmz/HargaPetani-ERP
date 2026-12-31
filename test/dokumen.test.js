const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFParse } = require('pdf-parse');
const { buatDokumenPengiriman, renderInvoiceHtml, renderSuratJalanHtml, renderKwitansiHtml, tutupBrowser } = require('../erp/dokumen');

async function bacaPdf(pdfPath) {
  const buf = fs.readFileSync(pdfPath);
  const parser = new PDFParse({ data: buf });
  try {
    const res = await parser.getText();
    return { text: res.text || '', numPages: res.total || (res.pages ? res.pages.length : 1) };
  } finally {
    await parser.destroy();
  }
}

describe('T8: Generasi PDF Invoice & Surat Jalan (BR-04, BR-08, BR-14)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-pdf-test-'));

  after(async () => {
    await tutupBrowser();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const DATA = {
    nama_dokumen: 'Toko Maju Bekasi',
    alamat: 'Jl. Contoh Raya No. 12, Bekasi Timur, Kota Bekasi 17111',
    tanggal: '2026-12-22',
    no_inv: '2212/TMB-INV/2026',
    no_sj: 'DO/2212/TMB/2026',
    subtotal: 1690000,
    items: [
      { produk: 'Elowrie RTD Lemon Madu 250 ml', qty: 120, satuan: 'Botol', harga: 13000, total: 1560000, kemasan: 'Karton', isi_kemasan: 24 },
      { produk: 'Elowrie Pure Lemon 500 ml', qty: 2, satuan: 'Pouch', harga: 55000, total: 110000 },
      { produk: 'Sample RTD 80 ml', qty: 3, satuan: 'Botol', harga: 0, total: 0 },
      { produk: 'Ongkir', qty: 1, satuan: 'Resi', harga: 20000, total: 20000 },
    ],
  };

  it('invoice: nomor, jatuh tempo 7 hari, rekening BCA, isi karton, sample gratis, dan ongkir', async () => {
    const { pdf_inv } = await buatDokumenPengiriman(DATA, tmpDir);
    const { text, numPages } = await bacaPdf(pdf_inv);
    assert.equal(numPages, 1);
    for (const isi of ['FAKTUR PENAGIHAN / SALES INVOICE', '2212/TMB-INV/2026', 'Toko Maju Bekasi', '22/12/2026', '29/12/2026', 'Rp. 1.690.000', '5 Karton isi 24', '1.560.000', 'Gratis', 'Ongkir', 'Resi', 'Nama Bank : BCA', 'Nomor Rekening : 1972828283', 'Finance Aljabar Sejahtera Asia', 'Page 1 of 1']) assert.ok(text.includes(isi), isi);
    for (const html of [renderInvoiceHtml(DATA), renderSuratJalanHtml(DATA), renderKwitansiHtml({ ...DATA, no_kwitansi: '1', jumlah: 1 })]) assert.match(html, /<img src="data:image\/png;base64,\w/, 'logo ada di semua dokumen');
    assert.ok(!text.includes('Pouch') && !text.includes('BNI') && !text.includes('No. PO'));
  });

  it('invoice yang dicetak ulang sesudah retur dan cicilan memuat sisanya; yang lunas ditulis lunas', () => {
    const html = renderInvoiceHtml({ ...DATA, jatuh_tempo: '2027-01-05', retur: 90000, terbayar: 600000, no_po_toko: 'PO-77' });
    for (const isi of ['05/01/2027', 'Rp. 1.000.000', 'RETUR', '-90.000', 'SUDAH DIBAYAR', '-600.000', 'No. PO: <b>PO-77</b>']) assert.ok(html.includes(isi), isi);
    assert.ok(renderInvoiceHtml({ ...DATA, terbayar: 1690000 }).includes('LUNAS'));
  });

  it('surat jalan: harga, total, nomor PO, nama driver, dan tanda barang titipan', async () => {
    const { pdf_sj } = await buatDokumenPengiriman({ ...DATA, jenis_toko: 'KONSINYASI', no_po_toko: 'PO-77', driver_nama: 'Danu' }, tmpDir);
    const { text, numPages } = await bacaPdf(pdf_sj);
    assert.equal(numPages, 1);
    for (const isi of ['SURAT JALAN', 'DO/2212/TMB/2026', 'PO-77', '22/12/2026', '120 Botol', '5 Karton isi 24', '13.000', '1.690.000', 'Danu', 'Di Terima Dengan Baik', 'PRODUCT CONSIGNMENT FRESH']) assert.ok(text.includes(isi), isi);
    assert.ok(!renderSuratJalanHtml(DATA).includes('CONSIGNMENT'), 'toko beli putus tidak ditandai');
  });

  it('kwitansi: rekening yang sama dengan invoicenya, dan nama penanda tangan kalau diisi', () => {
    const data = { no_kwitansi: '001/2212/TMB', tanggal: '2026-12-22', toko_nama: 'Toko Maju Bekasi', jumlah: 1690000, no_inv: DATA.no_inv };
    const html = renderKwitansiHtml(data);
    for (const isi of ['001/2212/TMB', 'Satu Juta Enam Ratus Sembilan Puluh Ribu Rupiah', '2212/TMB-INV/2026', 'BCA 1972828283', 'Rp. 1.690.000', 'Depok, 22 Desember 2026']) assert.ok(html.includes(isi), isi);
    process.env.KWITANSI_PENANDATANGAN = 'Rina';
    try { assert.ok(renderKwitansiHtml(data).includes('<div class="nama">Rina</div>')); } finally { delete process.env.KWITANSI_PENANDATANGAN; }
  });

  it('30 item mengalir ke halaman 2 dan input HTML berbahaya di-escape (BR-14)', async () => {
    const items = [];
    for (let i = 1; i <= 30; i++) {
      items.push({
        produk: `Elowrie Produk Tes #${i} 250 Ml`,
        qty: i,
        satuan: 'Botol',
        harga: 10000,
        total: i * 10000,
      });
    }
    const data = {
      nama_dokumen: 'TOKO <b>&"XSS"</b> TEST',
      alamat: '<script>alert(1)</script> Jl. Aman $& {{BANK}}',
      jenis_toko: 'BELI_PUTUS',
      tanggal: '2026-11-26',
      no_inv: '2611/XSS-INV/2026',
      no_sj: 'DO/2611/XSS/2026',
      items,
    };

    const html = renderInvoiceHtml(data);
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Script tag harus di-escape');
    assert.ok(html.includes('&lt;b&gt;&amp;&quot;XSS&quot;&lt;/b&gt;'));
    assert.ok(html.includes('Jl. Aman $&amp; {{BANK}}'), 'isi dari user tidak dianggap bagian template');

    const { pdf_inv, pdf_sj } = await buatDokumenPengiriman(data, tmpDir);
    for (const f of [pdf_inv, pdf_sj]) {
      const parsed = await bacaPdf(f);
      assert.equal(parsed.numPages, 2, path.basename(f));
      assert.ok(parsed.text.includes('TOKO <b>&"XSS"</b> TEST') && parsed.text.includes('Elowrie Produk Tes #30'));
    }
  });
});
