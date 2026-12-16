const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFParse } = require('pdf-parse');
const { buatDokumenPengiriman, renderInvoiceHtml, tutupBrowser } = require('../erp/dokumen');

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

  it('Fixture A1: Invoice Gelael memuat INVOICE, 2111/GELAELMT/INV2026, 1.260.000, dan satuan Botol', async () => {
    const data = {
      nama_dokumen: 'GELAEL SUPERMARKET MT HARYONO',
      alamat: 'Jl. Letjen M.T. Haryono Jl. Tebet Barat Dalam Raya No.Kav.7 RT.1, RT.1/RW.6, Tebet Bar. Kec. Tebet, Kota Jakarta Selatan, Daerah Khusus Ibukota Jakarta 12810',
      jenis_toko: 'BELI_PUTUS',
      tanggal: '2026-11-21',
      no_inv: '2111/GELAELMT/INV2026',
      no_sj: '2111/GELAELMT/INV2026',
      no_po_toko: 'PO-0000-202611-02630',
      subtotal: 1260000,
      items: [
        { produk: 'Elowrie RTD Lemon Madu 500 Ml', qty: 12, satuan: 'Botol', harga: 35000, total: 420000 },
        { produk: 'Elowrie Pure Lemon 250 Ml', qty: 24, satuan: 'Pouch', harga: 35000, total: 840000 },
      ],
    };

    const { pdf_inv, pdf_sj } = await buatDokumenPengiriman(data, tmpDir);
    assert.ok(fs.existsSync(pdf_inv));
    assert.ok(fs.existsSync(pdf_sj));

    const inv = await bacaPdf(pdf_inv);
    assert.ok(inv.text.includes('INVOICE'));
    assert.ok(!inv.text.includes('FAKTUR'));
    assert.ok(inv.text.includes('2111/GELAELMT/INV2026'));
    assert.ok(inv.text.includes('1.260.000'));
    assert.ok(inv.text.includes('Botol'));
    assert.ok(!inv.text.includes('Pouch'));
  });

  it('Fixture A3: SJ Wellings memuat 2511/AWELLTLKGONG/INV2026, PRODUCT CONSIGNMENT FRESH, tanpa harga', async () => {
    const data = {
      nama_dokumen: 'APOTEK WELLINGS TELUK GONG',
      alamat: 'Jl. Kampung Gusti Blok Z-1 Kav No. 14 RT 12/RW 15 Pejagalan Kec Penjaringan, Daerah Khusus Ibukota Jakarta 14450',
      jenis_toko: 'KONSINYASI',
      tanggal: '2026-11-25',
      no_inv: '2511/AWELLTLKGONG/INV2026',
      no_sj: '2511/AWELLTLKGONG/INV2026',
      no_po_toko: 'PO-SHOULD-NOT-SHOW-IN-SJ',
      subtotal: 500000,
      items: [
        { produk: 'Elowrie RTD Lemon Madu 250 Ml', qty: 18, satuan: 'Botol', harga: 18000, total: 324000 },
        { produk: 'Elowrie RTD Lemon Madu 500 Ml', qty: 6, satuan: 'Botol', harga: 29333, total: 176000 },
      ],
    };

    const { pdf_sj } = await buatDokumenPengiriman(data, tmpDir);
    const sj = await bacaPdf(pdf_sj);
    assert.ok(sj.text.includes('SURAT JALAN'));
    assert.ok(sj.text.includes('2511/AWELLTLKGONG/INV2026'));
    assert.ok(sj.text.includes('PRODUCT CONSIGNMENT FRESH'));
    assert.ok(!sj.text.includes('324.000'), 'SJ tidak boleh memuat harga');
    assert.ok(!sj.text.includes('PO-SHOULD-NOT-SHOW-IN-SJ'), 'Kolom PEMESANAN # harus kosong (BR-04)');
  });

  it('15 item mengalir ke halaman 2 dan input HTML berbahaya di-escape (BR-14)', async () => {
    const items = [];
    for (let i = 1; i <= 15; i++) {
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
      alamat: '<script>alert(1)</script> Jl. Aman',
      jenis_toko: 'BELI_PUTUS',
      tanggal: '2026-11-26',
      no_inv: '2611/XSS/INV2026',
      no_sj: '2611/XSS/INV2026',
      items,
    };

    const html = renderInvoiceHtml(data);
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Script tag harus di-escape');
    assert.ok(html.includes('&lt;B&gt;&amp;&quot;XSS&quot;&lt;/B&gt;'));

    const { pdf_inv } = await buatDokumenPengiriman(data, tmpDir);
    const parsed = await bacaPdf(pdf_inv);
    assert.ok(parsed.numPages >= 2, `15 item harus mengalir ke halaman 2 (dapat ${parsed.numPages})`);
    assert.ok(parsed.text.includes('TOKO <B>&"XSS"</B> TEST'));
  });
});
