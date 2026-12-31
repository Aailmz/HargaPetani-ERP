const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const schema = require('../erp/schema');
const { importExcel } = require('../scripts/import-excel');
const { buatEksekutorErp, cekAksesErp } = require('../erp/tools');
const { tutupBrowser } = require('../erp/dokumen');

const EXCEL_PATH = path.resolve(__dirname, '..', 'data-source', 'RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx');

describe('T7: Draft, konfirmasi transaksi tunggal, validasi & hak akses (BR-01, 06, 07, 10, 11, 12, 13)', () => {
  let tmpDir;
  let dokDir;
  let db;
  let eks;

  const ownerCtx = (chatKey = 'chat-owner', extra = {}) => ({
    chatKey,
    chatJid: chatKey,
    pengirimJid: '628111111111@s.whatsapp.net',
    pengirimNama: 'Owner',
    isOwner: true,
    isErp: true,
    refDate: new Date('2026-11-21T05:00:00.000Z'),
    ...extra,
  });

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-t7-'));
    dokDir = path.join(tmpDir, 'dokumen');
    db = new Database(path.join(tmpDir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec('CREATE TABLE entri (id INTEGER PRIMARY KEY AUTOINCREMENT)');
    schema.init(db);
    await importExcel(EXCEL_PATH, { db, dataDir: tmpDir });
    eks = buatEksekutorErp({ db, dirDokumen: dokDir, onErpWrite: () => {}, onPesananBerubah: () => {} });
  });

  after(async () => {
    await tutupBrowser();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('BR-01 & BR-06: buat_draft_po tidak menulis ke pengiriman, bisa ubah_draft gudang & qty', async () => {
    const countBefore = db.prepare('SELECT COUNT(*) AS c FROM pengiriman').get().c;

    const rDraft = await eks.buat_draft_po(
      {
        toko: 'gelael mt haryono',
        tanggal: '21 nov',
        no_po_toko: 'PO-0000-202611-02630',
        item: [
          { produk: 'lemon madu 500', qty: 12 },
          { produk: 'pure lemon 250', qty: 24 },
        ],
      },
      ownerCtx('chat-1')
    );

    assert.equal(rDraft.ok, true);
    assert.equal(rDraft.draft.gudang, 'DEPOK');
    assert.equal(rDraft.draft.no_inv, undefined, 'Draft tidak lagi memesan nomor invoice');
    assert.ok(rDraft.kartu.includes('DRAFT PO'));
    assert.ok(!rDraft.kartu.includes('—') && !rDraft.kartu.includes('--'));

    // BR-01: belum ada baris baru di tabel pengiriman
    const countAfterDraft = db.prepare('SELECT COUNT(*) AS c FROM pengiriman').get().c;
    assert.equal(countAfterDraft, countBefore);

    // Ubah ke KODAU -> tampil pesan tidak bisa dihitung
    const rKodau = await eks.ubah_draft({ gudang: 'KODAU' }, ownerCtx('chat-1'));
    assert.equal(rKodau.ok, true);
    assert.equal(rKodau.draft.gudang, 'KODAU');
    assert.ok(rKodau.kartu.includes('tidak bisa dihitung'));

    // Kembalikan ke DEPOK
    const rDepok = await eks.ubah_draft({ gudang: 'DEPOK' }, ownerCtx('chat-1'));
    assert.equal(rDepok.ok, true);
    assert.equal(rDepok.draft.gudang, 'DEPOK');
  });

  it('T7 atomicity: gagal di tengah transaksi konfirmasi_draft = tidak ada yang tersimpan', async () => {
    const countBefore = db.prepare('SELECT COUNT(*) AS c FROM pesanan').get().c;
    await assert.rejects(
      () =>
        eks.konfirmasi_draft(
          {},
          ownerCtx('chat-1', {
            skipPdf: true,
            afterInsertHook: () => {
              throw new Error('SIMULASI_ERROR_TENGAH');
            },
          })
        ),
      /SIMULASI_ERROR_TENGAH/
    );
    const countAfter = db.prepare('SELECT COUNT(*) AS c FROM pesanan').get().c;
    assert.equal(countAfter, countBefore, 'Rollback transaksi harus membatalkan insert pesanan');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM pesanan_item').get().c, 0);
    // Draft harus masih utuh
    const draftMasih = db.prepare('SELECT chat_key FROM draft_pengiriman WHERE chat_key = ?').get('chat-1');
    assert.ok(draftMasih, 'Draft harus tetap ada jika transaksi gagal');
  });

  it('T7 konfirmasi_draft jadi PO (owner = langsung disetujui), idempoten, dokumen dari PO, dan BR-12 PO duplikat', async () => {
    const rKonf = await eks.konfirmasi_draft({}, ownerCtx('chat-1'));
    assert.equal(rKonf.ok, true);
    assert.equal(rKonf.otomatis, true);
    assert.equal(rKonf.pesanan.status, 'DISETUJUI');
    assert.match(rKonf.pesanan.no_po, /^OW001-261121$/);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM pengiriman WHERE pesanan_id IS NOT NULL').get().c, 0, 'Belum ada invoice');

    // Panggilan kedua berturut-turut -> ditolak (idempoten)
    const rKonf2 = await eks.konfirmasi_draft({}, ownerCtx('chat-1'));
    assert.equal(rKonf2.ok, false);

    // Tahap 3: surat jalan (DO) dulu, invoice baru terbit saat barang diterima
    const sentFiles = [];
    const rDo = await eks.buat_do(
      { no_po: `PO ${rKonf.pesanan.no_po}` },
      ownerCtx('chat-1', { kirimFile: async (p) => sentFiles.push(p) })
    );
    assert.equal(rDo.ok, true, rDo.pesan);
    assert.equal(rDo.pengiriman.no_sj, 'DO/2111/GELAELMT/2026');
    assert.equal(rDo.pengiriman.no_inv, null, 'Invoice belum terbit saat DO dibuat');
    assert.equal(rDo.pengiriman.pesanan_id, rKonf.pesanan.id);
    assert.equal(rDo.pesanan.status, 'DIKIRIM');
    assert.equal(sentFiles.length, 1);
    assert.ok(fs.existsSync(rDo.pdf_sj));

    const rDo2 = await eks.buat_do({ no_po: rKonf.pesanan.no_po }, ownerCtx('chat-1', { skipPdf: true }));
    assert.equal(rDo2.ok, false, 'Surat jalan tidak dibuat dua kali untuk barang yang sama');

    const rTerima = await eks.lapor_terima(
      { no_do: 'DO/2111/GELAELMT/2026' },
      ownerCtx('chat-1', { kirimFile: async (p) => sentFiles.push(p) })
    );
    assert.equal(rTerima.ok, true, rTerima.pesan);
    assert.equal(rTerima.invoice.no_inv, '2111/GELAELMT-INV/2026');
    assert.equal(rTerima.pesanan.status, 'SELESAI');
    assert.ok(fs.existsSync(rTerima.pdf_inv));
    assert.equal(sentFiles.length, 2);

    // BR-12: PO duplikat untuk toko yang sama memunculkan peringatan
    const rDup = await eks.buat_draft_po(
      {
        toko: 'gelael mt haryono',
        tanggal: '21 nov',
        no_po_toko: 'PO-0000-202611-02630',
        item: [{ produk: 'lemon madu 500', qty: 6 }],
      },
      ownerCtx('chat-dup')
    );
    assert.equal(rDup.ok, true);
    assert.ok(
      rDup.draft.perlu_konfirmasi.some((p) => p.includes('PO ini sudah tercatat')),
      'Harus ada peringatan PO duplikat'
    );
    await eks.batalkan_draft({}, ownerCtx('chat-dup'));
  });

  it('BR-01: draft kedaluwarsa setelah 30 menit', async () => {
    await eks.buat_draft_po(
      { toko: 'gelael mt haryono', item: [{ produk: 'lemon madu 500', qty: 5 }] },
      ownerCtx('chat-exp')
    );
    // Mundurkan created_at 31 menit
    db.prepare("UPDATE draft_pengiriman SET created_at = datetime('now', '-31 minutes') WHERE chat_key = 'chat-exp'").run();
    const rKonf = await eks.konfirmasi_draft({}, ownerCtx('chat-exp', { skipPdf: true }));
    assert.equal(rKonf.ok, false);
    assert.ok(rKonf.pesan.includes('kedaluwarsa'));
  });

  it('BR-07 & BR-12: peringatan tanggal jauh, tolak qty tidak valid & produk tak dikenal', async () => {
    const rTglJauh = await eks.buat_draft_po(
      { toko: 'gelael mt haryono', tanggal: '2026-12-20', item: [{ produk: 'lemon madu 500', qty: 5 }] },
      ownerCtx('chat-tgl')
    );
    assert.equal(rTglJauh.ok, true);
    assert.ok(rTglJauh.draft.perlu_konfirmasi.some((p) => p.includes('lebih dari 7 hari')));
    await eks.batalkan_draft({}, ownerCtx('chat-tgl'));

    const rQtySalah = await eks.buat_draft_po(
      { toko: 'gelael mt haryono', item: [{ produk: 'lemon madu 500', qty: 0 }] },
      ownerCtx('chat-qty')
    );
    assert.equal(rQtySalah.ok, false);

    const rProdSalah = await eks.buat_draft_po(
      { toko: 'gelael mt haryono', item: [{ produk: 'jus mangga 1 liter', qty: 5 }] },
      ownerCtx('chat-prod')
    );
    assert.equal(rProdSalah.ok, false);
  });

  it('BR-10: batalkan_pengiriman melakukan soft delete dan mencatat log_perubahan', async () => {
    const rBatal = await eks.batalkan_pengiriman(
      { no_inv: '2111/GELAELMT-INV/2026', alasan: 'uji batal' },
      ownerCtx('chat-1')
    );
    assert.equal(rBatal.ok, true);
    assert.equal(rBatal.pengiriman.status, 'DIBATALKAN');
    const po = db.prepare('SELECT status FROM pesanan WHERE id = ?').get(rBatal.pengiriman.pesanan_id);
    assert.equal(po.status, 'DISETUJUI', 'PO kembali ke disetujui setelah invoice dibatalkan');
    const iv = db.prepare("SELECT status FROM invoice WHERE no_inv = '2111/GELAELMT-INV/2026'").get();
    assert.equal(iv.status, 'DIBATALKAN', 'Invoice ikut dibatalkan');

    const log = db
      .prepare("SELECT * FROM log_perubahan WHERE aksi = 'BATALKAN_PENGIRIMAN' ORDER BY id DESC LIMIT 1")
      .get();
    assert.ok(log);
    assert.ok(log.sebelum_json && log.sesudah_json);
  });

  it('BR-13: user non-ERP_USERS ditolak tulis tapi boleh cek_stok dan rekap_pengiriman', async () => {
    const prevEnv = process.env.ERP_USERS;
    process.env.ERP_USERS = '628222222222';
    try {
      assert.equal(cekAksesErp('628222222222@s.whatsapp.net', false), true);
      assert.equal(cekAksesErp('628999999999@s.whatsapp.net', false), false);

      const guestCtx = {
        chatKey: 'chat-guest',
        chatJid: 'chat-guest',
        pengirimJid: '628999999999@s.whatsapp.net',
        pengirimNama: 'Tamu',
        isOwner: false,
      };
      const rTolak = await eks.buat_draft_po(
        { toko: 'gelael mt haryono', item: [{ produk: 'lemon madu 500', qty: 5 }] },
        guestCtx
      );
      assert.equal(rTolak.ok, false);
      assert.equal(rTolak.ditolak, true);

      const rStok = await eks.cek_stok({ gudang: 'DEPOK' }, guestCtx);
      assert.equal(rStok.ok, true);
      assert.ok(rStok.items.length > 0);

      const rRekap = await eks.rekap_pengiriman({ kelompok: 'produk' }, guestCtx);
      assert.equal(rRekap.ok, true);
    } finally {
      if (prevEnv === undefined) delete process.env.ERP_USERS;
      else process.env.ERP_USERS = prevEnv;
    }
  });
});
