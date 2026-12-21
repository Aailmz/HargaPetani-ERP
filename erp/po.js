// Penyusunan dan pembaruan draft PO (jadi pesanan setelah dikonfirmasi) (BR-01, BR-04, BR-05, BR-06, BR-07, BR-11, BR-12)

const { cocokkanToko, cocokkanProduk } = require('./match');
const { cariHarga, usulKodeToko, validasiKodeToko } = require('./master');
const { cekStokUntukItem, getGudangDefault } = require('./stok');
const { rupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

function getDraftMenit(override) {
  return Number(override || process.env.DRAFT_MENIT) || 30;
}

function simpanDraft(db, chatKey, draft) {
  db.prepare(`
    INSERT INTO draft_pengiriman (chat_key, isi_json, created_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(chat_key) DO UPDATE SET
      isi_json = excluded.isi_json,
      created_at = CURRENT_TIMESTAMP
  `).run(chatKey, JSON.stringify(draft));
}

function getDraft(db, chatKey, opts = {}) {
  const menit = getDraftMenit(opts.draftMenit);
  const row = db
    .prepare(`
      SELECT isi_json, created_at FROM draft_pengiriman
      WHERE chat_key = ? AND created_at >= datetime('now', ?)
    `)
    .get(chatKey, `-${menit} minutes`);
  if (!row) return null;
  try {
    return JSON.parse(row.isi_json);
  } catch {
    return null;
  }
}

function hapusDraft(db, chatKey) {
  const r = db.prepare('DELETE FROM draft_pengiriman WHERE chat_key = ?').run(chatKey);
  return r.changes > 0;
}

function labelJenisToko(jenis) {
  if (jenis === 'KONSINYASI') return 'Konsinyasi';
  if (jenis === 'BELI_PUTUS') return 'Beli putus';
  return 'Lainnya';
}

function namaPendekProduk(nama) {
  return String(nama || '')
    .replace(/^Elowrie\s+/i, '')
    .replace(/^RTD\s+/i, '')
    .replace(/\s+Ml$/i, '')
    .trim();
}

function selisihHari(tglIso, refIso) {
  const a = new Date(`${tglIso}T00:00:00Z`).getTime();
  const b = new Date(`${refIso}T00:00:00Z`).getTime();
  return Math.round((a - b) / (24 * 3600 * 1000));
}

/**
 * Format kartu draft untuk WhatsApp (PRD 6.2). Tanpa em-dash / double-dash.
 */
function formatKartuDraft(draft) {
  const lines = [];
  lines.push('📦 *DRAFT PO*');

  const kodeInfo = draft.toko_kode
    ? `kode ${draft.toko_kode}`
    : draft.usul_kode
    ? `usul kode ${draft.usul_kode}`
    : 'belum ada kode';
  lines.push(`Toko: *${draft.toko_nama}* (${kodeInfo}) · ${labelJenisToko(draft.toko_jenis)}`);

  const meta = [`Tanggal: ${tglDMY(draft.tanggal)}`, `Gudang: ${draft.gudang}`];
  if (draft.no_po_toko) meta.push(`No PO: ${draft.no_po_toko}`);
  lines.push(meta.join(' · '));

  draft.items.forEach((it, idx) => {
    const hargaStr = it.harga != null ? rupiah(it.harga) : 'belum ada harga';
    const totalStr = it.total != null ? rupiah(it.total) : '?';
    lines.push(`${idx + 1}. ${it.produk_nama} · ${it.qty} Botol × ${hargaStr} = ${totalStr}`);
  });

  if (draft.subtotal != null) {
    lines.push(`*Total: ${rupiah(draft.subtotal)}*`);
  } else {
    lines.push('*Total: menunggu harga*');
  }

  // Ringkasan stok (BR-09)
  if (draft.stok) {
    if (!draft.stok.bisa_dihitung) {
      lines.push(`Stok ${draft.stok.gudang} (${draft.stok.label}): ${draft.stok.pesan}`);
    } else if (draft.stok.detail && draft.stok.detail.length) {
      const stParts = draft.stok.detail.map((d) => {
        const mark = d.kurang || d.tersedia < 0 ? '⚠️ kurang' : '✅';
        return `${namaPendekProduk(d.produk)} = ${d.tersedia} ${mark}`;
      });
      lines.push(`Stok ${draft.stok.gudang} (${draft.stok.label}): ${stParts.join(' · ')}`);
    }
  }

  if (draft.perlu_konfirmasi && draft.perlu_konfirmasi.length) {
    for (const p of draft.perlu_konfirmasi) {
      lines.push(`❓ Perlu konfirmasi: ${p}`);
    }
  }

  lines.push('Balas *ya* untuk simpan PO ini, atau tulis koreksinya.');
  return lines.join('\n');
}

/**
 * Susun draft pengiriman dari input PO. Hanya menulis ke draft_pengiriman (BR-01).
 */
function susunDraft(db, chatKey, input, opts = {}) {
  const refDate = opts.refDate || new Date();
  const hariIni = hariIniWIB(refDate);

  if (!input || !input.toko) {
    return { ok: false, perlu_klarifikasi: true, pesan: 'Nama tokonya belum disebut. Mau kirim ke toko mana?' };
  }

  // 1. Cocokkan toko
  const mToko = cocokkanToko(db, input.toko);
  if (mToko.status === 'AMBIGU') {
    const daftar = mToko.kandidat.map((k, i) => `${i + 1}. ${k.nama}`).join('\n');
    return {
      ok: false,
      perlu_klarifikasi: true,
      jenis: 'TOKO_AMBIGU',
      kandidat: mToko.kandidat.map((k) => ({ id: k.id, nama: k.nama, kode: k.kode })),
      pesan: `Toko "${input.toko}" cocok ke beberapa pilihan. Yang mana maksudnya?\n${daftar}`,
    };
  }
  if (mToko.status === 'TIDAK_KETEMU') {
    return {
      ok: false,
      perlu_klarifikasi: true,
      jenis: 'TOKO_TIDAK_KETEMU',
      pesan: `Toko "${input.toko}" belum ada di master. Mau dibuatkan toko baru? Kalau iya, jenisnya Konsinyasi atau Beli putus?`,
    };
  }
  const toko = mToko.hasil;

  // 2. Validasi & cocokkan item
  const rawItems = Array.isArray(input.item) ? input.item : [];
  if (rawItems.length === 0) {
    return { ok: false, perlu_klarifikasi: true, pesan: 'Belum ada item produknya. Produk dan qty apa saja yang mau dikirim?' };
  }

  const perluKonfirmasi = [];
  const items = [];

  for (const raw of rawItems) {
    const qty = Number(raw.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 9999) {
      return {
        ok: false,
        perlu_klarifikasi: true,
        pesan: `Qty untuk "${raw.produk}" tidak valid (${raw.qty}). Harus bilangan bulat 1 sampai 9999.`,
      };
    }

    if (raw.harga !== undefined && raw.harga !== null && raw.harga !== '') {
      const hNum = Number(raw.harga);
      if (!Number.isFinite(hNum) || hNum <= 0) {
        return {
          ok: false,
          perlu_klarifikasi: true,
          pesan: `Harga untuk "${raw.produk}" harus lebih dari 0.`,
        };
      }
    }

    const mProd = cocokkanProduk(db, raw.produk);
    if (mProd.status === 'AMBIGU') {
      const daftar = mProd.kandidat.map((k, i) => `${i + 1}. ${k.nama}`).join('\n');
      return {
        ok: false,
        perlu_klarifikasi: true,
        jenis: 'PRODUK_AMBIGU',
        kandidat: mProd.kandidat.map((k) => ({ id: k.id, nama: k.nama })),
        pesan: `Produk "${raw.produk}" cocok ke beberapa pilihan. Yang mana maksudnya?\n${daftar}`,
      };
    }
    if (mProd.status === 'TIDAK_KETEMU') {
      return {
        ok: false,
        perlu_klarifikasi: true,
        jenis: 'PRODUK_TIDAK_KETEMU',
        pesan: `Produk "${raw.produk}" tidak dikenal di master. Coba sebutkan nama/ukuran lengkapnya ya.`,
      };
    }

    const produk = mProd.hasil;
    const infoHarga = cariHarga(db, toko, produk, raw.harga ?? null);
    if (infoHarga.perlu_konfirmasi) {
      perluKonfirmasi.push(infoHarga.perlu_konfirmasi);
    }

    items.push({
      produk_id: produk.id,
      produk_nama: produk.nama,
      qty,
      satuan: 'Botol', // BR-04
      harga: infoHarga.harga,
      harga_sumber: infoHarga.sumber,
      total: infoHarga.harga != null ? qty * infoHarga.harga : null,
    });
  }

  // 3. Tanggal (BR-07)
  let tanggal = hariIni;
  if (input.tanggal) {
    const parsed = parseTanggalIndo(input.tanggal, refDate);
    if (!parsed) {
      return {
        ok: false,
        perlu_klarifikasi: true,
        pesan: `Tanggal "${input.tanggal}" tidak terbaca. Contoh format: 21/11/2026 atau 21 nov.`,
      };
    }
    tanggal = parsed;
  }
  const bedaHari = selisihHari(tanggal, hariIni);
  if (bedaHari > 7) {
    perluKonfirmasi.push(`tanggal ${tglDMY(tanggal)} lebih dari 7 hari ke depan. Sudah benar?`);
  } else if (bedaHari < -31) {
    perluKonfirmasi.push(`tanggal ${tglDMY(tanggal)} lebih dari 31 hari ke belakang. Sudah benar?`);
  }

  // 4. Gudang (BR-06)
  const gudang = input.gudang
    ? String(input.gudang).trim().toUpperCase()
    : getGudangDefault();
  if (gudang !== 'DEPOK' && gudang !== 'KODAU') {
    return {
      ok: false,
      perlu_klarifikasi: true,
      pesan: `Gudang "${input.gudang}" tidak dikenal. Pilih DEPOK atau KODAU.`,
    };
  }

  // 5. Cek PO duplikat (BR-12)
  const noPoToko = input.no_po_toko ? String(input.no_po_toko).trim() : null;
  if (noPoToko) {
    const dup = db
      .prepare("SELECT no_inv, tanggal FROM pengiriman WHERE toko_id = ? AND no_po_toko = ? AND status = 'AKTIF' LIMIT 1")
      .get(toko.id, noPoToko);
    if (dup) {
      perluKonfirmasi.push(`PO ini sudah tercatat (No INV ${dup.no_inv || '-'}). Tetap buat baru?`);
    } else {
      const dupPo = db
        .prepare("SELECT no_po FROM pesanan WHERE toko_id = ? AND no_po_toko = ? AND status NOT IN ('DIBATALKAN', 'DITOLAK') LIMIT 1")
        .get(toko.id, noPoToko);
      if (dupPo) perluKonfirmasi.push(`PO ini sudah tercatat sebagai PO ${dupPo.no_po}. Tetap buat baru?`);
    }
  }

  // 6. Cek kelengkapan master toko (BR-11)
  let usulKode = null;
  let kodeAktif = toko.kode || null;
  if (!kodeAktif) {
    if (input.kode_toko) {
      usulKode = validasiKodeToko(input.kode_toko);
    } else {
      usulKode = usulKodeToko(db, toko.nama);
    }
    kodeAktif = usulKode;
    perluKonfirmasi.push(`toko ${toko.nama} belum punya kode. Pakai kode ${usulKode}?`);
  }

  const alamatEfektif = input.alamat_toko || toko.alamat || null;
  if (!alamatEfektif && !input.kosongkan_alamat) {
    perluKonfirmasi.push(`alamat toko ${toko.nama} masih kosong. Kirim alamatnya, atau ketik *kosongkan*.`);
  }

  // 8. Stok teoritis (BR-09)
  const stok = cekStokUntukItem(db, gudang, items);

  const semuaAdaHarga = items.every((it) => it.harga != null);
  const subtotal = semuaAdaHarga ? items.reduce((acc, it) => acc + it.total, 0) : null;

  const draft = {
    toko_id: toko.id,
    toko_nama: toko.nama,
    toko_nama_dokumen: toko.nama_dokumen || toko.nama,
    toko_kode: toko.kode || null,
    usul_kode: usulKode,
    toko_jenis: toko.jenis,
    alamat: alamatEfektif,
    alamat_baru: input.alamat_toko || null,
    kosongkan_alamat: Boolean(input.kosongkan_alamat),
    tanggal,
    gudang,
    no_po_toko: noPoToko,
    items,
    subtotal,
    stok,
    perlu_konfirmasi: perluKonfirmasi,
    catatan: input.catatan || null,
    lampiran: input.lampiran || [],
    teks_asli: input.teks_asli || null,
  };

  simpanDraft(db, chatKey, draft);
  const kartu = formatKartuDraft(draft);

  return { ok: true, draft, kartu };
}

/**
 * Perbarui draft aktif di chatKey dengan perubahan yang diminta user.
 */
function ubahDraft(db, chatKey, perubahan = {}, opts = {}) {
  const lama = getDraft(db, chatKey, opts);
  if (!lama) {
    return {
      ok: false,
      pesan: 'Tidak ada draft aktif (mungkin sudah kedaluwarsa 30 menit). Kirim ulang PO-nya ya.',
    };
  }

  // Bangun input baru dari draft lama + perubahan
  const itemsSekarang = lama.items.map((it) => ({
    produk: it.produk_nama,
    qty: it.qty,
    harga: it.harga_sumber === 'PO' ? it.harga : undefined,
  }));

  let nextItems = itemsSekarang;

  // Ganti seluruh daftar item jika diberikan `item`
  if (Array.isArray(perubahan.item) && perubahan.item.length > 0) {
    nextItems = perubahan.item;
  } else {
    // Hapus item tertentu
    if (Array.isArray(perubahan.hapus_item)) {
      for (const h of perubahan.hapus_item) {
        const m = cocokkanProduk(db, h);
        const targetNama = m.status === 'COCOK' ? m.hasil.nama : String(h).toLowerCase();
        nextItems = nextItems.filter(
          (it) => it.produk.toLowerCase() !== targetNama.toLowerCase()
        );
      }
    }
    // Ubah item tertentu (qty / harga)
    if (Array.isArray(perubahan.ubah_item)) {
      for (const u of perubahan.ubah_item) {
        const m = cocokkanProduk(db, u.produk);
        const targetNama = m.status === 'COCOK' ? m.hasil.nama : String(u.produk);
        const idx = nextItems.findIndex(
          (it) => it.produk.toLowerCase() === targetNama.toLowerCase()
        );
        if (idx >= 0) {
          if (u.qty != null) nextItems[idx].qty = u.qty;
          if (u.harga != null) nextItems[idx].harga = u.harga;
        } else if (u.qty != null) {
          nextItems.push({ produk: targetNama, qty: u.qty, harga: u.harga });
        }
      }
    }
    // Tambah item baru
    if (Array.isArray(perubahan.tambah_item)) {
      for (const t of perubahan.tambah_item) {
        nextItems.push({ produk: t.produk, qty: t.qty, harga: t.harga });
      }
    }
  }

  const nextInput = {
    toko: perubahan.toko || lama.toko_nama,
    tanggal: perubahan.tanggal || lama.tanggal,
    gudang: perubahan.gudang || lama.gudang,
    no_po_toko: perubahan.no_po_toko !== undefined ? perubahan.no_po_toko : lama.no_po_toko,
    kode_toko: perubahan.kode_toko || lama.usul_kode || undefined,
    alamat_toko: perubahan.alamat_toko !== undefined ? perubahan.alamat_toko : lama.alamat_baru,
    kosongkan_alamat:
      perubahan.kosongkan_alamat !== undefined ? perubahan.kosongkan_alamat : lama.kosongkan_alamat,
    catatan: perubahan.catatan !== undefined ? perubahan.catatan : lama.catatan,
    item: nextItems,
    lampiran: lama.lampiran,
    teks_asli: lama.teks_asli,
  };

  return susunDraft(db, chatKey, nextInput, opts);
}

module.exports = {
  getDraftMenit,
  simpanDraft,
  getDraft,
  hapusDraft,
  formatKartuDraft,
  susunDraft,
  ubahDraft,
};
