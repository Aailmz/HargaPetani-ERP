// Master toko, produk, alias, pencarian harga terakhir (BR-05), lengkapi master (BR-11), log perubahan (BR-10)

const { normalTeks } = require('./normal');
const { rupiah } = require('../utils');

function logPerubahan(db, { oleh, aksi, tabel, rec_id, sebelum, sesudah }) {
  db.prepare(`
    INSERT INTO log_perubahan (oleh, aksi, tabel, rec_id, sebelum_json, sesudah_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    oleh || 'system',
    aksi,
    tabel,
    rec_id ?? null,
    sebelum !== undefined ? JSON.stringify(sebelum) : null,
    sesudah !== undefined ? JSON.stringify(sesudah) : null
  );
}

function getTokoById(db, id) {
  return db.prepare('SELECT * FROM toko WHERE id = ?').get(id) || null;
}

function getProdukById(db, id) {
  return db.prepare('SELECT * FROM produk WHERE id = ?').get(id) || null;
}

function getHargaTerakhir(db, tokoId, produkId) {
  return (
    db
      .prepare(`
        SELECT harga, tanggal, sumber
        FROM harga
        WHERE toko_id = ? AND produk_id = ?
        ORDER BY tanggal DESC, id DESC
        LIMIT 1
      `)
      .get(tokoId, produkId) || null
  );
}

/**
 * Harga paling sering dipakai produk itu di toko dengan grup sama (ASUMSI BR-05).
 */
function getHargaGrup(db, grup, produkId) {
  if (!grup) return null;
  return (
    db
      .prepare(`
        SELECT h.harga, COUNT(*) AS freq, MAX(h.tanggal) AS tgl_terakhir
        FROM harga h
        JOIN toko t ON t.id = h.toko_id
        WHERE t.grup = ? AND h.produk_id = ? AND h.harga > 0
        GROUP BY h.harga
        ORDER BY freq DESC, tgl_terakhir DESC
        LIMIT 1
      `)
      .get(grup, produkId) || null
  );
}

/**
 * BR-05: Tentukan harga per item:
 * (1) harga disebut di PO (bulatkan Math.round; jika beda > 10% dari harga terakhir -> perlu_konfirmasi)
 * (2) harga terakhir untuk toko + produk
 * (3) harga paling sering di grup yang sama -> tandai perlu_konfirmasi
 * (4) kosong -> tanya user
 */
function cariHarga(db, toko, produk, hargaPo = null) {
  const terakhir = toko && produk ? getHargaTerakhir(db, toko.id, produk.id) : null;

  if (hargaPo != null && Number.isFinite(Number(hargaPo)) && Number(hargaPo) > 0) {
    const hargaBulat = Math.round(Number(hargaPo));
    let perluKonfirmasi = null;
    if (terakhir && terakhir.harga > 0) {
      const selisihRasio = Math.abs(hargaBulat - terakhir.harga) / terakhir.harga;
      if (selisihRasio > 0.1) {
        const arah = hargaBulat > terakhir.harga ? 'naik' : 'turun';
        perluKonfirmasi = `harga ${produk.nama} ${arah} dari ${rupiah(terakhir.harga)} (terakhir). Pakai ${rupiah(hargaBulat)}?`;
      }
    }
    return {
      harga: hargaBulat,
      sumber: 'PO',
      harga_terakhir: terakhir ? terakhir.harga : null,
      perlu_konfirmasi: perluKonfirmasi,
    };
  }

  if (terakhir && terakhir.harga > 0) {
    return {
      harga: Math.round(terakhir.harga),
      sumber: 'HISTORI',
      harga_terakhir: Math.round(terakhir.harga),
      perlu_konfirmasi: null,
    };
  }

  if (toko && toko.grup && produk) {
    const grupHarga = getHargaGrup(db, toko.grup, produk.id);
    if (grupHarga && grupHarga.harga > 0) {
      const h = Math.round(grupHarga.harga);
      return {
        harga: h,
        sumber: 'GRUP',
        harga_terakhir: null,
        perlu_konfirmasi: `belum ada histori harga ${produk.nama} di ${toko.nama}. Harga umum grup ${toko.grup} = ${rupiah(h)}, pakai ini?`,
      };
    }
  }

  return {
    harga: null,
    sumber: 'KOSONG',
    harga_terakhir: null,
    perlu_konfirmasi: `belum ada harga untuk ${produk ? produk.nama : 'produk ini'} di ${toko ? toko.nama : 'toko ini'}. Berapa harganya?`,
  };
}

/**
 * BR-11: Usulkan kode toko (huruf kapital & angka, tanpa spasi, maks 14 karakter) yang belum dipakai.
 */
function usulKodeToko(db, namaToko) {
  const kata = String(namaToko || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!kata.length) return 'TOKO1';

  let base = '';
  if (kata[0] === 'APOTEK' && kata[1] === 'WELLINGS') {
    base = 'AWELL' + kata.slice(2).join('');
  } else if (kata[0] === 'DUTA' && kata[1] === 'BUAH') {
    const sisa = kata.slice(2).filter((k) => k !== 'SEGAR');
    base = 'DB' + sisa.join('');
  } else if (kata[0] === 'TOP' && kata[1] === 'BUAH') {
    base = 'TB' + kata.slice(2).join('');
  } else if (kata[0] === 'TOTAL' && kata[1] === 'BUAH') {
    base = 'TOPBUAH' + kata.slice(2).filter((k) => k !== 'SEGAR').join('');
  } else {
    base = kata.join('');
  }
  base = base.replace(/[^A-Z0-9]/g, '').slice(0, 14) || 'TOKO';

  const cek = db.prepare('SELECT id FROM toko WHERE kode = ?');
  if (!cek.get(base)) return base;
  for (let i = 2; i < 100; i++) {
    const suf = String(i);
    const k = base.slice(0, 14 - suf.length) + suf;
    if (!cek.get(k)) return k;
  }
  return base.slice(0, 10) + String(Date.now()).slice(-4);
}

function validasiKodeToko(kode) {
  const k = String(kode || '').trim().toUpperCase();
  if (!k) return null;
  if (!/^[A-Z0-9]{2,14}$/.test(k)) {
    throw new Error('Kode toko harus huruf kapital/angka tanpa spasi, 2-14 karakter.');
  }
  return k;
}

/**
 * BR-11: Lengkapi data toko yang kosong. Tidak menimpa nilai yang sudah ada tanpa timpa=true.
 */
function lengkapiToko(db, tokoId, updates = {}, opts = {}) {
  const sebelum = getTokoById(db, tokoId);
  if (!sebelum) throw new Error(`Toko id=${tokoId} tidak ditemukan.`);

  const timpa = Boolean(opts.timpa);
  const konflik = [];
  const next = {
    alamat: sebelum.alamat,
    kode: sebelum.kode,
    jenis: sebelum.jenis,
    nama_dokumen: sebelum.nama_dokumen,
  };

  if (updates.alamat !== undefined && updates.alamat !== null) {
    const val = String(updates.alamat).trim();
    if (sebelum.alamat && sebelum.alamat.trim() && !timpa && val !== sebelum.alamat) {
      konflik.push(`alamat sudah ada ("${sebelum.alamat}")`);
    } else {
      next.alamat = val || null;
    }
  }

  if (updates.kode !== undefined && updates.kode !== null && String(updates.kode).trim() !== '') {
    const k = validasiKodeToko(updates.kode);
    if (sebelum.kode && !timpa && k !== sebelum.kode) {
      konflik.push(`kode sudah ada ("${sebelum.kode}")`);
    } else {
      const dipakai = db.prepare('SELECT id, nama FROM toko WHERE kode = ? AND id <> ?').get(k, tokoId);
      if (dipakai) throw new Error(`Kode "${k}" sudah dipakai oleh toko ${dipakai.nama}.`);
      next.kode = k;
    }
  }

  if (updates.jenis !== undefined && updates.jenis !== null && String(updates.jenis).trim() !== '') {
    const j = String(updates.jenis).trim().toUpperCase().replace(/\s+/g, '_');
    const validJenis = ['KONSINYASI', 'BELI_PUTUS', 'LAINNYA'];
    if (!validJenis.includes(j)) {
      throw new Error('Jenis toko harus KONSINYASI, BELI_PUTUS, atau LAINNYA.');
    }
    if (sebelum.jenis && sebelum.jenis !== 'LAINNYA' && !timpa && j !== sebelum.jenis) {
      konflik.push(`jenis sudah ada ("${sebelum.jenis}")`);
    } else {
      next.jenis = j;
    }
  }

  if (updates.nama_dokumen !== undefined && updates.nama_dokumen !== null && String(updates.nama_dokumen).trim() !== '') {
    next.nama_dokumen = String(updates.nama_dokumen).trim();
  }

  if (konflik.length > 0) {
    return {
      ok: false,
      butuh_konfirmasi_timpa: true,
      pesan: `Data toko ${sebelum.nama} sudah terisi (${konflik.join(', ')}). Konfirmasi dulu kalau mau menimpa.`,
      toko: sebelum,
    };
  }

  db.prepare(`
    UPDATE toko
    SET alamat = ?, kode = ?, jenis = ?, nama_dokumen = ?, sumber = 'BOT'
    WHERE id = ?
  `).run(next.alamat, next.kode, next.jenis, next.nama_dokumen, tokoId);

  const sesudah = getTokoById(db, tokoId);
  logPerubahan(db, {
    oleh: opts.oleh || 'user',
    aksi: 'LENGKAPI_TOKO',
    tabel: 'toko',
    rec_id: tokoId,
    sebelum,
    sesudah,
  });

  return { ok: true, toko: sesudah };
}

function buatTokoBaru(db, { nama, jenis = 'LAINNYA', alamat = null, kode = null, nama_dokumen = null }, opts = {}) {
  const bersih = String(nama || '').replace(/\s+/g, ' ').trim();
  if (!bersih) throw new Error('Nama toko wajib diisi.');
  const norm = normalTeks(bersih);
  const existing = db.prepare('SELECT * FROM toko WHERE nama_norm = ?').get(norm);
  if (existing) throw new Error(`Toko "${existing.nama}" sudah ada di master.`);

  const k = kode ? validasiKodeToko(kode) : usulKodeToko(db, bersih);
  const j = String(jenis || 'LAINNYA').trim().toUpperCase().replace(/\s+/g, '_');
  const grup = bersih.toUpperCase().split(/\s+/)[0].slice(0, 12);

  const r = db.prepare(`
    INSERT INTO toko (kode, nama, nama_dokumen, nama_norm, alamat, jenis, grup, aktif, sumber)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'BOT')
  `).run(k, bersih, nama_dokumen || bersih, norm, alamat ? String(alamat).trim() : null, j, grup);

  const sesudah = getTokoById(db, Number(r.lastInsertRowid));
  logPerubahan(db, {
    oleh: opts.oleh || 'user',
    aksi: 'BUAT_TOKO',
    tabel: 'toko',
    rec_id: sesudah.id,
    sebelum: null,
    sesudah,
  });
  return sesudah;
}

module.exports = {
  logPerubahan,
  getTokoById,
  getProdukById,
  getHargaTerakhir,
  getHargaGrup,
  cariHarga,
  usulKodeToko,
  validasiKodeToko,
  lengkapiToko,
  buatTokoBaru,
};
