// Buat invoice & surat jalan dari PO yang disetujui (transaksi tunggal), batalkan (soft delete), kirim ulang dokumen
// (BR-01, BR-02, BR-03, BR-10, BR-11, BR-12)

const fs = require('fs');
const { getTokoById, logPerubahan } = require('./master');
const { getPesanan, catatEvent, STATUS, LABEL_STATUS } = require('./pesanan');
const { buatNomorInvoice } = require('./nomor');
const { buatDokumenPengiriman } = require('./dokumen');
const { rupiah, tglDMY } = require('../utils');

/**
 * Buat invoice + surat jalan dari pesanan yang sudah DISETUJUI (jembatan sampai tahap 3).
 * Menulis pengiriman + item + histori harga + status pesanan DIKIRIM dalam SATU transaksi.
 * Idempoten: pesanan yang sudah punya dokumen tidak dibuatkan lagi.
 */
async function buatDokumenPesanan(db, input, ctx = {}, opts = {}) {
  const p = getPesanan(db, input);
  if (!p) return { ok: false, pesan: `PO "${input}" tidak ditemukan.` };
  if (p.status === STATUS.DIKIRIM) {
    const pg = db.prepare("SELECT no_inv FROM pengiriman WHERE pesanan_id = ? AND status = 'AKTIF' ORDER BY id DESC LIMIT 1").get(p.id);
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} sudah punya dokumen (${pg?.no_inv || '-'}). Pakai kirim ulang dokumen kalau perlu PDF-nya lagi.` };
  }
  if (p.status !== STATUS.DISETUJUI) {
    return { ok: false, pesanan: p, pesan: `PO ${p.no_po} statusnya ${LABEL_STATUS[p.status]}. Dokumen baru bisa dibuat setelah PO di-approve.` };
  }
  const toko = getTokoById(db, p.toko_id);
  if (!toko?.kode) return { ok: false, pesan: `Toko ${p.toko_nama} belum punya kode, lengkapi dulu kodenya.` };

  const oleh = ctx.pengirimNama || ctx.pengirimJid || 'user';
  let hasilTx = null;

  const jalankanTx = db.transaction(() => {
    const cek = db.prepare('SELECT status FROM pesanan WHERE id = ?').get(p.id);
    if (cek.status !== STATUS.DISETUJUI) throw new Error('PESANAN_SUDAH_DIPROSES');

    // Nomor invoice & SJ final (BR-02, BR-03)
    const noInv = buatNomorInvoice(db, toko.kode, p.tanggal_kirim);
    const subtotal = p.items.reduce((acc, it) => acc + it.qty * it.harga, 0);

    const rPg = db
      .prepare(`
        INSERT INTO pengiriman (
          tanggal, toko_id, gudang, no_po_toko, no_sj, no_inv,
          subtotal, status, catatan, sumber, dibuat_oleh_jid, dibuat_oleh_nama, pesanan_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AKTIF', ?, 'BOT', ?, ?, ?)
      `)
      .run(
        p.tanggal_kirim,
        toko.id,
        p.gudang,
        p.no_po_toko || null,
        noInv,
        noInv,
        subtotal,
        p.catatan || null,
        ctx.pengirimJid || null,
        ctx.pengirimNama || null,
        p.id
      );
    const pengirimanId = Number(rPg.lastInsertRowid);

    // Hook khusus pengujian rollback atomik (T7)
    if (typeof opts.afterInsertHook === 'function') opts.afterInsertHook(pengirimanId);

    const stmtItem = db.prepare(`
      INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, satuan, harga, total)
      VALUES (?, ?, ?, 'Botol', ?, ?)
    `);
    const stmtHarga = db.prepare(`
      INSERT INTO harga (toko_id, produk_id, harga, tanggal, sumber)
      VALUES (?, ?, ?, ?, 'PENGIRIMAN')
    `);
    for (const it of p.items) {
      stmtItem.run(pengirimanId, it.produk_id, it.qty, it.harga, it.qty * it.harga);
      stmtHarga.run(toko.id, it.produk_id, it.harga, p.tanggal_kirim);
    }

    db.prepare('UPDATE pesanan SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(STATUS.DIKIRIM, p.id);
    catatEvent(db, p.id, { aksi: 'DOKUMEN_DIBUAT', dari: STATUS.DISETUJUI, ke: STATUS.DIKIRIM, ctx, catatan: noInv });

    const pengirimanRow = db.prepare('SELECT * FROM pengiriman WHERE id = ?').get(pengirimanId);
    const itemRows = db
      .prepare(`
        SELECT pi.*, pr.nama AS produk
        FROM pengiriman_item pi
        JOIN produk pr ON pr.id = pi.produk_id
        WHERE pi.pengiriman_id = ?
      `)
      .all(pengirimanId);

    logPerubahan(db, {
      oleh,
      aksi: 'BUAT_PENGIRIMAN',
      tabel: 'pengiriman',
      rec_id: pengirimanId,
      sebelum: null,
      sesudah: { pengiriman: pengirimanRow, items: itemRows, no_po: p.no_po },
    });

    hasilTx = { pengiriman: pengirimanRow, items: itemRows };
  });

  try {
    jalankanTx();
  } catch (err) {
    if (err.message === 'PESANAN_SUDAH_DIPROSES') return { ok: false, pesan: `PO ${p.no_po} barusan sudah diproses.` };
    throw err;
  }

  const dataDok = {
    nama_dokumen: toko.nama_dokumen || toko.nama,
    toko_nama: toko.nama,
    alamat: toko.alamat || '',
    jenis_toko: toko.jenis,
    tanggal: hasilTx.pengiriman.tanggal,
    no_inv: hasilTx.pengiriman.no_inv,
    no_sj: hasilTx.pengiriman.no_sj,
    no_po_toko: hasilTx.pengiriman.no_po_toko || '',
    subtotal: hasilTx.pengiriman.subtotal,
    items: hasilTx.items,
  };

  let pdf_inv = null;
  let pdf_sj = null;
  if (!opts.skipPdf) {
    const dok = await buatDokumenPengiriman(dataDok, opts.dirDokumen);
    pdf_inv = dok.pdf_inv;
    pdf_sj = dok.pdf_sj;
    db.prepare('UPDATE pengiriman SET pdf_inv = ?, pdf_sj = ? WHERE id = ?').run(pdf_inv, pdf_sj, hasilTx.pengiriman.id);
    hasilTx.pengiriman.pdf_inv = pdf_inv;
    hasilTx.pengiriman.pdf_sj = pdf_sj;
  }

  const kartu = [
    '🧾 *INVOICE & SURAT JALAN DIBUAT*',
    `No Invoice/SJ: *${hasilTx.pengiriman.no_inv}* · PO ${p.no_po}`,
    `Toko: ${toko.nama} · Tanggal: ${tglDMY(hasilTx.pengiriman.tanggal)} · Gudang: ${hasilTx.pengiriman.gudang}`,
    `Total: *${rupiah(hasilTx.pengiriman.subtotal)}* (${hasilTx.items.length} item)`,
  ].join('\n');

  return {
    ok: true,
    pesanan: getPesanan(db, p.id),
    pengiriman: hasilTx.pengiriman,
    items: hasilTx.items,
    pdf_inv,
    pdf_sj,
    kartu,
  };
}

/**
 * BR-10: Batalkan pengiriman secara lunak (status = DIBATALKAN). Nomor tidak dipakai ulang (BR-03).
 */
function batalkanPengiriman(db, noInv, alasan = '', ctx = {}) {
  const nomor = String(noInv || '').trim();
  if (!nomor) return { ok: false, pesan: 'Nomor invoice wajib disebutkan.' };

  const sebelum = db
    .prepare('SELECT * FROM pengiriman WHERE no_inv = ? OR no_sj = ? ORDER BY id DESC LIMIT 1')
    .get(nomor, nomor);
  if (!sebelum) {
    return { ok: false, pesan: `Pengiriman dengan nomor ${nomor} tidak ditemukan.` };
  }
  if (sebelum.status === 'DIBATALKAN') {
    return { ok: false, pesan: `Pengiriman ${sebelum.no_inv} memang sudah dibatalkan sebelumnya.` };
  }

  const catatanBaru = [sebelum.catatan, alasan ? `Batal: ${alasan}` : 'Dibatalkan']
    .filter(Boolean)
    .join(' | ');

  db.transaction(() => {
    db.prepare("UPDATE pengiriman SET status = 'DIBATALKAN', catatan = ? WHERE id = ?").run(catatanBaru, sebelum.id);
    // PO-nya kembali ke "disetujui" supaya dokumen bisa dibuat ulang (atau PO-nya dibatalkan operator)
    if (sebelum.pesanan_id) {
      const r = db
        .prepare("UPDATE pesanan SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ?")
        .run(STATUS.DISETUJUI, sebelum.pesanan_id, STATUS.DIKIRIM);
      if (r.changes) {
        catatEvent(db, sebelum.pesanan_id, {
          aksi: 'DOKUMEN_DIBATALKAN',
          dari: STATUS.DIKIRIM,
          ke: STATUS.DISETUJUI,
          ctx,
          catatan: [sebelum.no_inv, alasan].filter(Boolean).join(': '),
        });
      }
    }
  })();
  const sesudah = db.prepare('SELECT * FROM pengiriman WHERE id = ?').get(sebelum.id);

  logPerubahan(db, {
    oleh: ctx.pengirimNama || ctx.pengirimJid || 'user',
    aksi: 'BATALKAN_PENGIRIMAN',
    tabel: 'pengiriman',
    rec_id: sebelum.id,
    sebelum,
    sesudah,
  });

  return {
    ok: true,
    pengiriman: sesudah,
    pesan: `Pengiriman *${sesudah.no_inv}* sudah dibatalkan. Stok otomatis kembali dan nomor ini tidak dipakai ulang.`,
  };
}

/**
 * Ambil (atau buat ulang jika file hilang) PDF Invoice & SJ berdasarkan no_inv.
 */
async function ambilDokumenPengiriman(db, noInv, dirDokumen) {
  const nomor = String(noInv || '').trim();
  const pg = db
    .prepare('SELECT * FROM pengiriman WHERE no_inv = ? OR no_sj = ? ORDER BY id DESC LIMIT 1')
    .get(nomor, nomor);
  if (!pg) {
    return { ok: false, pesan: `Pengiriman dengan nomor ${nomor} tidak ditemukan.` };
  }

  let pdf_inv = pg.pdf_inv;
  let pdf_sj = pg.pdf_sj;
  if (!pdf_inv || !fs.existsSync(pdf_inv) || !pdf_sj || !fs.existsSync(pdf_sj)) {
    const toko = getTokoById(db, pg.toko_id);
    const items = db
      .prepare(`
        SELECT pi.*, pr.nama AS produk
        FROM pengiriman_item pi
        JOIN produk pr ON pr.id = pi.produk_id
        WHERE pi.pengiriman_id = ?
      `)
      .all(pg.id);
    const dok = await buatDokumenPengiriman(
      {
        nama_dokumen: toko.nama_dokumen || toko.nama,
        toko_nama: toko.nama,
        alamat: toko.alamat || '',
        jenis_toko: toko.jenis,
        tanggal: pg.tanggal,
        no_inv: pg.no_inv || pg.no_sj,
        no_sj: pg.no_sj || pg.no_inv,
        no_po_toko: pg.no_po_toko || '',
        subtotal: pg.subtotal,
        items,
      },
      dirDokumen
    );
    pdf_inv = dok.pdf_inv;
    pdf_sj = dok.pdf_sj;
    db.prepare('UPDATE pengiriman SET pdf_inv = ?, pdf_sj = ? WHERE id = ?').run(
      pdf_inv,
      pdf_sj,
      pg.id
    );
  }

  return { ok: true, pengiriman: pg, pdf_inv, pdf_sj };
}

module.exports = {
  buatDokumenPesanan,
  batalkanPengiriman,
  ambilDokumenPengiriman,
};
