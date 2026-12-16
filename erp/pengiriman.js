// Simpan pengiriman (transaksi tunggal), batalkan (soft delete), dan kirim ulang dokumen
// (BR-01, BR-02, BR-03, BR-10, BR-11, BR-12)

const fs = require('fs');
const { getDraft } = require('./po');
const { getTokoById, lengkapiToko, logPerubahan } = require('./master');
const { buatNomorInvoice } = require('./nomor');
const { buatDokumenPengiriman } = require('./dokumen');
const { rupiah, tglDMY } = require('../utils');

/**
 * Konfirmasi draft aktif di chatKey.
 * Menulis pengiriman + pengiriman_item + harga + log_perubahan + hapus draft dalam SATU transaksi SQLite.
 * Idempoten: pemanggilan kedua berturut-turut tidak membuat pengiriman ganda.
 */
async function konfirmasiDraft(db, chatKey, ctx = {}, opts = {}) {
  const draft = getDraft(db, chatKey, opts);
  if (!draft) {
    return {
      ok: false,
      pesan: 'Tidak ada draft aktif atau draft sudah kedaluwarsa (30 menit). Kirim ulang PO-nya ya.',
    };
  }

  // Pastikan semua item sudah punya harga (BR-12)
  const tanpaHarga = draft.items.filter((it) => it.harga == null || it.harga <= 0);
  if (tanpaHarga.length > 0) {
    const daftar = tanpaHarga.map((x) => x.produk_nama).join(', ');
    return {
      ok: false,
      pesan: `Harga belum lengkap untuk: ${daftar}. Sebutkan harganya dulu ya sebelum disimpan.`,
    };
  }

  const toko = getTokoById(db, draft.toko_id);
  if (!toko) {
    return { ok: false, pesan: 'Toko di draft tidak ditemukan di master.' };
  }

  const kodeFinal = toko.kode || draft.usul_kode;
  if (!kodeFinal) {
    return {
      ok: false,
      pesan: `Toko ${toko.nama} belum punya kode. Tentukan kodenya dulu ya.`,
    };
  }

  const oleh = ctx.pengirimNama || ctx.pengirimJid || 'user';
  let hasilTx = null;

  const jalankanTx = db.transaction(() => {
    // Guard idempotensi di dalam transaksi: pastikan draft masih ada
    const cekDraft = db.prepare('SELECT chat_key FROM draft_pengiriman WHERE chat_key = ?').get(chatKey);
    if (!cekDraft) {
      throw new Error('DRAFT_SUDAH_DIPROSES');
    }

    // Lengkapi kode/alamat toko jika baru diisi lewat draft (BR-11)
    const updateMaster = {};
    if (!toko.kode && draft.usul_kode) updateMaster.kode = draft.usul_kode;
    if (draft.alamat_baru && !toko.alamat) updateMaster.alamat = draft.alamat_baru;
    if (Object.keys(updateMaster).length > 0) {
      lengkapiToko(db, toko.id, updateMaster, { oleh });
    }

    // Nomor invoice & SJ final (BR-02, BR-03)
    const noInv = buatNomorInvoice(db, kodeFinal, draft.tanggal);
    const noSj = noInv;

    const subtotal = draft.items.reduce((acc, it) => acc + it.qty * it.harga, 0);

    // Opsional: arsipkan PO mentah ke tabel entri (dump) jika callback tersedia
    let entriId = null;
    if (typeof opts.simpanEntriPo === 'function') {
      entriId = opts.simpanEntriPo(draft, noInv);
    }

    const rPg = db
      .prepare(`
        INSERT INTO pengiriman (
          tanggal, toko_id, gudang, no_po_toko, no_sj, no_inv,
          subtotal, status, catatan, entri_id, sumber,
          dibuat_oleh_jid, dibuat_oleh_nama
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'AKTIF', ?, ?, 'BOT', ?, ?)
      `)
      .run(
        draft.tanggal,
        toko.id,
        draft.gudang,
        draft.no_po_toko || null,
        noSj,
        noInv,
        subtotal,
        draft.catatan || null,
        entriId,
        ctx.pengirimJid || null,
        ctx.pengirimNama || null
      );
    const pengirimanId = Number(rPg.lastInsertRowid);

    // Hook khusus pengujian rollback atomik (T7)
    if (typeof opts.afterInsertHook === 'function') {
      opts.afterInsertHook(pengirimanId);
    }

    const stmtItem = db.prepare(`
      INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, satuan, harga, total)
      VALUES (?, ?, ?, 'Botol', ?, ?)
    `);
    const stmtHarga = db.prepare(`
      INSERT INTO harga (toko_id, produk_id, harga, tanggal, sumber)
      VALUES (?, ?, ?, ?, 'PENGIRIMAN')
    `);

    for (const it of draft.items) {
      const total = it.qty * it.harga;
      stmtItem.run(pengirimanId, it.produk_id, it.qty, it.harga, total);
      stmtHarga.run(toko.id, it.produk_id, it.harga, draft.tanggal);
    }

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
      sesudah: { pengiriman: pengirimanRow, items: itemRows },
    });

    // Hapus draft setelah semua tulis berhasil
    db.prepare('DELETE FROM draft_pengiriman WHERE chat_key = ?').run(chatKey);

    hasilTx = { pengiriman: pengirimanRow, items: itemRows };
  });

  try {
    jalankanTx();
  } catch (err) {
    if (err.message === 'DRAFT_SUDAH_DIPROSES') {
      return { ok: false, pesan: 'Draft ini barusan sudah diproses.' };
    }
    throw err;
  }

  const tokoTerbaru = getTokoById(db, draft.toko_id);
  const dataDok = {
    nama_dokumen: tokoTerbaru.nama_dokumen || tokoTerbaru.nama,
    toko_nama: tokoTerbaru.nama,
    alamat: draft.kosongkan_alamat ? '' : tokoTerbaru.alamat || '',
    jenis_toko: tokoTerbaru.jenis,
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
    db.prepare('UPDATE pengiriman SET pdf_inv = ?, pdf_sj = ? WHERE id = ?').run(
      pdf_inv,
      pdf_sj,
      hasilTx.pengiriman.id
    );
    hasilTx.pengiriman.pdf_inv = pdf_inv;
    hasilTx.pengiriman.pdf_sj = pdf_sj;
  }

  const kartu = [
    '✅ *PENGIRIMAN TERCATAT*',
    `No Invoice/SJ: *${hasilTx.pengiriman.no_inv}*`,
    `Toko: ${tokoTerbaru.nama} · Tanggal: ${tglDMY(hasilTx.pengiriman.tanggal)} · Gudang: ${hasilTx.pengiriman.gudang}`,
    `Total: *${rupiah(hasilTx.pengiriman.subtotal)}* (${hasilTx.items.length} item)`,
  ].join('\n');

  return {
    ok: true,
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

  db.prepare("UPDATE pengiriman SET status = 'DIBATALKAN', catatan = ? WHERE id = ?").run(
    catatanBaru,
    sebelum.id
  );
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
  konfirmasiDraft,
  batalkanPengiriman,
  ambilDokumenPengiriman,
};
