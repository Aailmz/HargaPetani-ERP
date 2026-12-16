#!/usr/bin/env node
// Skrip impor master & histori dari Excel ke SQLite (PRD Bagian 9)
// Idempoten: menjalankan ulang tidak menggandakan data dan tidak menimpa data manual/bot.

const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { normalTeks, skorKemiripan } = require('../erp/normal');
const { parseTanggalIndo, rupiah } = require('../utils');

// Produk kanonik (PRD 6.5)
const PRODUK_KANONIK = [
  { nama: 'Elowrie RTD Lemon Madu 80 Ml', varian: 'RTD Lemon Madu', ukuran_ml: 80, alias: ['lemon madu 80', 'lm 80', 'rtd 80', 'rtd lemon madu 80'] },
  { nama: 'Elowrie RTD Lemon Madu 250 Ml', varian: 'RTD Lemon Madu', ukuran_ml: 250, alias: ['lemon madu 250', 'lm 250', 'rtd 250', 'rtd lemon madu 250'] },
  { nama: 'Elowrie RTD Lemon Madu 330 Ml', varian: 'RTD Lemon Madu', ukuran_ml: 330, alias: ['lemon madu 330', 'lm 330', 'rtd 330', 'rtd lemon madu 330'] },
  { nama: 'Elowrie RTD Lemon Madu 500 Ml', varian: 'RTD Lemon Madu', ukuran_ml: 500, alias: ['lemon madu 500', 'lm 500', 'rtd 500', 'rtd lemon madu 500'] },
  { nama: 'Elowrie Pure Lemon 250 Ml', varian: 'Pure Lemon', ukuran_ml: 250, alias: ['pure 250', 'pure lemon 250', 'pl 250'] },
  { nama: 'Elowrie Pure Lemon 500 Ml', varian: 'Pure Lemon', ukuran_ml: 500, alias: ['pure 500', 'pure lemon 500', 'pl 500'] },
  { nama: 'Elowrie Air Kelapa 200 Ml', varian: 'Air Kelapa', ukuran_ml: 200, alias: ['air kelapa 200', 'kelapa 200', 'ak 200'] },
  { nama: 'Elowrie Air Kelapa 500 Ml', varian: 'Air Kelapa', ukuran_ml: 500, alias: ['air kelapa 500', 'kelapa 500', 'ak 500'] },
];

// Angka acuan stok PRD 9.6 (gudang DEPOK, cutoff 2026-08-08)
const ACUAN_STOK_9_6 = [
  { nama: 'Elowrie RTD Lemon Madu 250 Ml', masuk: 1104, keluar: 814, teoritis: 290 },
  { nama: 'Elowrie RTD Lemon Madu 330 Ml', masuk: 552, keluar: 576, teoritis: -24 },
  { nama: 'Elowrie RTD Lemon Madu 500 Ml', masuk: 584, keluar: 462, teoritis: 122 },
  { nama: 'Elowrie Pure Lemon 250 Ml', masuk: 762, keluar: 828, teoritis: -66 },
  { nama: 'Elowrie Pure Lemon 500 Ml', masuk: 72, keluar: 48, teoritis: 24 },
  { nama: 'Elowrie RTD Lemon Madu 80 Ml', masuk: 500, keluar: 0, teoritis: 500 },
  { nama: 'Elowrie Air Kelapa 500 Ml', masuk: 108, keluar: 0, teoritis: 108 },
  { nama: 'Elowrie Air Kelapa 200 Ml', masuk: 240, keluar: 0, teoritis: 240 },
];

function ambilNilaiSel(cell) {
  let v = cell ? cell.value : null;
  if (v == null) return null;
  if (typeof v === 'object') {
    if (v instanceof Date) return v;
    if (v.result !== undefined) return v.result;
    if (Array.isArray(v.richText)) return v.richText.map((x) => x.text || '').join('');
    if (v.text !== undefined) return v.text;
    return null;
  }
  return v;
}

function teksSel(row, col) {
  const v = ambilNilaiSel(row.getCell(col));
  if (v == null) return '';
  return String(v).trim();
}

function angkaSel(row, col) {
  const v = ambilNilaiSel(row.getCell(col));
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function deteksiGrup(nama) {
  const u = String(nama || '').trim().toUpperCase();
  if (!u) return null;
  if (u.startsWith('APOTEK WELLINGS') || u.startsWith('WELLINGS')) return 'AWELL';
  if (u.startsWith('DUTA BUAH') || u.includes('DUTA CAHAYA')) return 'DUTA';
  if (u.startsWith('TOP BUAH')) return 'TOP';
  if (u.startsWith('TOTAL BUAH')) return 'TOTAL';
  if (u.startsWith('GELAEL')) return 'GELAEL';
  const first = u.split(/\s+/)[0];
  if (['FM', 'RM', 'FF', 'PM', 'JFM'].includes(first)) return first;
  return first.slice(0, 12);
}

function deteksiJenis(typePembelian, namaToko) {
  const raw = String(typePembelian || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (raw === 'CONSIGNMENT' || raw === 'KONSINYASI') return 'KONSINYASI';
  if (raw === 'BELI PUTUS' || raw === 'BELI_PUTUS') return 'BELI_PUTUS';
  // ASUMSI (PRD 9.2): Apotek Wellings adalah KONSINYASI (dari contoh SJ)
  if (String(namaToko || '').trim().toUpperCase().startsWith('APOTEK WELLINGS')) return 'KONSINYASI';
  return 'LAINNYA';
}

function kanonikProduk(rawNama) {
  const norm = normalTeks(rawNama);
  if (!norm) return null;
  for (const p of PRODUK_KANONIK) {
    if (normalTeks(p.nama) === norm) return p;
    if (p.alias.some((a) => normalTeks(a) === norm)) return p;
  }
  // Fallback: coba ekstrak varian + ukuran
  const mUkuran = norm.match(/(\d+)\s*ml/);
  const ukuran = mUkuran ? Number(mUkuran[1]) : null;
  let varian = null;
  if (norm.includes('pure')) varian = 'Pure Lemon';
  else if (norm.includes('kelapa')) varian = 'Air Kelapa';
  else if (norm.includes('lemon') || norm.includes('madu')) varian = 'RTD Lemon Madu';
  if (varian && ukuran) {
    const found = PRODUK_KANONIK.find((p) => p.varian === varian && p.ukuran_ml === ukuran);
    if (found) return found;
  }
  return {
    nama: String(rawNama).replace(/\s+/g, ' ').trim(),
    varian,
    ukuran_ml: ukuran,
    alias: [],
  };
}

function ekstrakKodeDariNomor(nomor) {
  const s = String(nomor || '').trim();
  if (!s || !s.includes('/')) return null;
  const parts = s.split('/').map((x) => x.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const kandidat = parts[1].toUpperCase().replace(/[^A-Z0-9]/g, '');
  return kandidat || null;
}

function gabungAlamat(alamat, kelurahan, kecamatan) {
  const parts = [];
  const a = String(alamat || '').replace(/\s+/g, ' ').trim();
  if (a) parts.push(a);
  const aLow = a.toLowerCase();
  const kel = String(kelurahan || '').replace(/\s+/g, ' ').trim();
  if (kel && !aLow.includes(kel.toLowerCase())) parts.push(`Kel. ${kel}`);
  const kec = String(kecamatan || '').replace(/\s+/g, ' ').trim();
  if (kec && !aLow.includes(kec.toLowerCase())) parts.push(`Kec. ${kec}`);
  return parts.length ? parts.join(', ') : null;
}

async function importExcel(excelPath, opts = {}) {
  const dbMod = opts.db ? { db: opts.db, DATA_DIR: opts.dataDir || path.join(__dirname, '..', 'data') } : require('../db');
  const db = dbMod.db;
  const dataDir = opts.dataDir || dbMod.DATA_DIR;
  const cutoff = opts.cutoff || process.env.STOK_CUTOFF || '2026-08-08';

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(excelPath);

  const report = {
    sumberFile: excelPath,
    dilewati: [],
    pouchDiubah: 0,
    hargaDibulatkan: 0,
    gudangKosongDefault: [],
    multiKodeToko: [],
  };

  // Helper DB
  const stmtCariProduk = db.prepare('SELECT * FROM produk WHERE nama_norm = ?');
  const stmtInsProduk = db.prepare(`
    INSERT INTO produk (nama, nama_norm, varian, ukuran_ml, satuan, hpp, aktif)
    VALUES (?, ?, ?, ?, 'Botol', ?, 1)
  `);
  const stmtUpdHpp = db.prepare('UPDATE produk SET hpp = ? WHERE id = ? AND hpp IS NULL');
  const stmtInsProdukAlias = db.prepare(
    'INSERT OR IGNORE INTO produk_alias (alias_norm, produk_id) VALUES (?, ?)'
  );

  const stmtCariToko = db.prepare('SELECT * FROM toko WHERE nama_norm = ?');
  const stmtInsToko = db.prepare(`
    INSERT INTO toko (kode, nama, nama_dokumen, nama_norm, alamat, kota, jenis, smd, kode_pm, grup, aktif, sumber)
    VALUES (@kode, @nama, @nama_dokumen, @nama_norm, @alamat, @kota, @jenis, @smd, @kode_pm, @grup, 1, 'IMPOR')
  `);
  const stmtUpdTokoImpor = db.prepare(`
    UPDATE toko SET
      alamat = COALESCE(NULLIF(@alamat, ''), alamat),
      kota = COALESCE(NULLIF(@kota, ''), kota),
      jenis = CASE WHEN @jenis <> 'LAINNYA' THEN @jenis ELSE jenis END,
      smd = COALESCE(NULLIF(@smd, ''), smd),
      kode_pm = COALESCE(NULLIF(@kode_pm, ''), kode_pm),
      grup = COALESCE(NULLIF(@grup, ''), grup)
    WHERE id = @id AND (sumber = 'IMPOR' OR sumber IS NULL)
  `);
  const stmtInsTokoAlias = db.prepare(
    'INSERT OR IGNORE INTO toko_alias (alias_norm, toko_id) VALUES (?, ?)'
  );

  function pastikanProduk(rawNama, hpp = null) {
    const info = kanonikProduk(rawNama);
    if (!info) return null;
    const norm = normalTeks(info.nama);
    let row = stmtCariProduk.get(norm);
    if (!row) {
      const r = stmtInsProduk.run(info.nama, norm, info.varian, info.ukuran_ml, hpp != null ? Math.round(hpp) : null);
      row = { id: Number(r.lastInsertRowid), nama: info.nama, nama_norm: norm };
    } else if (hpp != null && hpp > 0) {
      stmtUpdHpp.run(Math.round(hpp), row.id);
    }
    for (const a of info.alias || []) {
      stmtInsProdukAlias.run(normalTeks(a), row.id);
    }
    return row;
  }

  function pastikanToko(nama, extra = {}) {
    const bersih = String(nama || '').replace(/\s+/g, ' ').trim();
    if (!bersih) return null;
    const norm = normalTeks(bersih);
    if (!norm) return null;
    let row = stmtCariToko.get(norm);
    const jenis = extra.jenis || deteksiJenis(null, bersih);
    const grup = extra.grup || deteksiGrup(bersih);
    if (!row) {
      const r = stmtInsToko.run({
        kode: null,
        nama: bersih,
        nama_dokumen: extra.nama_dokumen || bersih,
        nama_norm: norm,
        alamat: extra.alamat || null,
        kota: extra.kota || null,
        jenis,
        smd: extra.smd || null,
        kode_pm: extra.kode_pm || null,
        grup,
      });
      row = stmtCariToko.get(norm);
      if (!row) row = { id: Number(r.lastInsertRowid), nama: bersih, nama_norm: norm };
    } else if (row.sumber === 'IMPOR' || row.sumber == null) {
      stmtUpdTokoImpor.run({
        id: row.id,
        alamat: extra.alamat || null,
        kota: extra.kota || null,
        jenis,
        smd: extra.smd || null,
        kode_pm: extra.kode_pm || null,
        grup,
      });
    }
    return row;
  }

  // Eksekusi seluruh impor dalam SATU transaksi (PRD 9.5)
  const jalankanTransaksi = db.transaction(() => {
    // 1. Bersihkan data lama sumber='IMPOR' (idempoten)
    db.prepare(`
      DELETE FROM pengiriman_item
      WHERE pengiriman_id IN (SELECT id FROM pengiriman WHERE sumber = 'IMPOR')
    `).run();
    db.prepare("DELETE FROM pengiriman WHERE sumber = 'IMPOR'").run();
    db.prepare("DELETE FROM harga WHERE sumber = 'IMPOR'").run();
    db.prepare("DELETE FROM stok_masuk WHERE sumber = 'IMPOR'").run();

    // Seed produk kanonik & alias
    for (const p of PRODUK_KANONIK) {
      pastikanProduk(p.nama);
    }

    // 2. Sheet STOCK & PROFIT (baris >= 5)
    const wsStock = wb.getWorksheet('STOCK & PROFIT');
    if (wsStock) {
      for (let r = 5; r <= wsStock.rowCount; r++) {
        const row = wsStock.getRow(r);
        const namaToko = teksSel(row, 3);
        if (!namaToko) continue;
        const kodePm = teksSel(row, 2) || null;
        const alamat = gabungAlamat(teksSel(row, 4), teksSel(row, 5), teksSel(row, 6));
        const kota = teksSel(row, 7) || null;
        const smd = teksSel(row, 9) || null;
        const jenis = deteksiJenis(teksSel(row, 10), namaToko);
        const namaProduk = teksSel(row, 11);
        const hpp = angkaSel(row, 12);

        pastikanToko(namaToko, { kode_pm: kodePm, alamat, kota, smd, jenis });
        if (namaProduk) {
          pastikanProduk(namaProduk, hpp);
        }
      }
    }

    // 3. Sheet RINCIAN PENGIRIMAN (baris >= 2)
    const wsRincian = wb.getWorksheet('RINCIAN PENGIRIMAN');
    const grupPengiriman = new Map(); // key -> { tanggal, toko_id, gudang, no_po_toko, no_sj, no_inv, items: [] }
    const kandidatKode = new Map(); // toko_id -> Map<kode, { count, lastDate }>

    if (wsRincian) {
      for (let r = 2; r <= wsRincian.rowCount; r++) {
        const row = wsRincian.getRow(r);
        const namaToko = teksSel(row, 4);
        if (!namaToko) continue; // Lewati baris kosong atau baris total di dasar sheet

        const rawTanggal = ambilNilaiSel(row.getCell(2));
        const tanggal = parseTanggalIndo(rawTanggal);
        if (!tanggal) {
          report.dilewati.push({
            sheet: 'RINCIAN PENGIRIMAN',
            baris: r,
            alasan: `Tanggal tidak valid: ${JSON.stringify(rawTanggal)} (${namaToko})`,
          });
          continue;
        }

        const namaProduk = teksSel(row, 5);
        if (!namaProduk) {
          report.dilewati.push({
            sheet: 'RINCIAN PENGIRIMAN',
            baris: r,
            alasan: `Produk kosong (${namaToko}, ${tanggal})`,
          });
          continue;
        }

        const rawQty = angkaSel(row, 6);
        if (rawQty == null || rawQty <= 0) {
          report.dilewati.push({
            sheet: 'RINCIAN PENGIRIMAN',
            baris: r,
            alasan: `Qty tidak valid/nol: ${rawQty} (${namaToko}, ${namaProduk}, ${tanggal})`,
          });
          continue;
        }
        const qty = Math.round(rawQty);

        const rawSatuan = teksSel(row, 7);
        if (rawSatuan.toLowerCase() === 'pouch') {
          report.pouchDiubah++;
        }
        // BR-04: satuan selalu Botol
        const satuan = 'Botol';

        const rawHarga = angkaSel(row, 8) ?? 0;
        const harga = Math.round(rawHarga);
        if (rawHarga !== harga) {
          report.hargaDibulatkan++;
        }

        const noPo = teksSel(row, 10) || null;
        const noSj = teksSel(row, 11) || null;
        const noInv = teksSel(row, 12) || null;
        let gudang = teksSel(row, 14).toUpperCase();
        if (gudang !== 'KODAU' && gudang !== 'DEPOK') {
          report.gudangKosongDefault.push({ baris: r, toko: namaToko, tanggal, nilaiAsli: gudang || '(kosong)' });
          gudang = 'DEPOK';
        }

        const toko = pastikanToko(namaToko);
        const produk = pastikanProduk(namaProduk);

        // Kumpulkan kandidat kode toko dari NO INV (cadangan NO SJ) (PRD 9.3)
        const kode = ekstrakKodeDariNomor(noInv) || ekstrakKodeDariNomor(noSj);
        if (kode) {
          if (!kandidatKode.has(toko.id)) kandidatKode.set(toko.id, new Map());
          const mp = kandidatKode.get(toko.id);
          const cur = mp.get(kode) || { count: 0, lastDate: '' };
          cur.count++;
          if (tanggal > cur.lastDate) cur.lastDate = tanggal;
          mp.set(kode, cur);
        }

        // Grup pengiriman (PRD 9.2): (tanggal, toko, NO INV) -> fallback NO SJ -> (tanggal, toko)
        const grupKey = noInv
          ? `${tanggal}|${toko.id}|INV:${noInv}`
          : noSj
          ? `${tanggal}|${toko.id}|SJ:${noSj}`
          : `${tanggal}|${toko.id}|NONE`;

        if (!grupPengiriman.has(grupKey)) {
          grupPengiriman.set(grupKey, {
            tanggal,
            toko_id: toko.id,
            gudang,
            no_po_toko: noPo,
            no_sj: noSj,
            no_inv: noInv,
            items: [],
          });
        }
        const grp = grupPengiriman.get(grupKey);
        if (!grp.no_po_toko && noPo) grp.no_po_toko = noPo;
        if (!grp.no_sj && noSj) grp.no_sj = noSj;
        if (!grp.no_inv && noInv) grp.no_inv = noInv;
        grp.items.push({
          produk_id: produk.id,
          qty,
          satuan,
          harga,
          total: qty * harga,
        });
      }
    }

    // Simpan pengiriman + item + harga
    const stmtInsPengiriman = db.prepare(`
      INSERT INTO pengiriman (tanggal, toko_id, gudang, no_po_toko, no_sj, no_inv, subtotal, status, sumber)
      VALUES (@tanggal, @toko_id, @gudang, @no_po_toko, @no_sj, @no_inv, @subtotal, 'AKTIF', 'IMPOR')
    `);
    const stmtInsItem = db.prepare(`
      INSERT INTO pengiriman_item (pengiriman_id, produk_id, qty, satuan, harga, total)
      VALUES (@pengiriman_id, @produk_id, @qty, @satuan, @harga, @total)
    `);
    const stmtInsHarga = db.prepare(`
      INSERT INTO harga (toko_id, produk_id, harga, tanggal, sumber)
      VALUES (?, ?, ?, ?, 'IMPOR')
    `);

    for (const grp of grupPengiriman.values()) {
      const subtotal = grp.items.reduce((acc, it) => acc + it.total, 0);
      const r = stmtInsPengiriman.run({
        tanggal: grp.tanggal,
        toko_id: grp.toko_id,
        gudang: grp.gudang,
        no_po_toko: grp.no_po_toko,
        no_sj: grp.no_sj,
        no_inv: grp.no_inv,
        subtotal,
      });
      const pengirimanId = Number(r.lastInsertRowid);
      for (const it of grp.items) {
        stmtInsItem.run({ pengiriman_id: pengirimanId, ...it });
        if (it.harga > 0) {
          stmtInsHarga.run(grp.toko_id, it.produk_id, it.harga, grp.tanggal);
        }
      }
    }

    // Tetapkan kode toko (paling sering, lalu terbaru) (PRD 9.3)
    const stmtSetKode = db.prepare(`
      UPDATE toko SET kode = ?
      WHERE id = ? AND (kode IS NULL OR sumber = 'IMPOR')
    `);
    const stmtCekKodeDipakai = db.prepare('SELECT id, nama FROM toko WHERE kode = ?');
    const stmtNamaTokoById = db.prepare('SELECT nama FROM toko WHERE id = ?');

    for (const [tokoId, mp] of kandidatKode.entries()) {
      const sorted = [...mp.entries()].sort((a, b) => {
        if (b[1].count !== a[1].count) return b[1].count - a[1].count;
        return b[1].lastDate.localeCompare(a[1].lastDate);
      });
      const chosen = sorted[0][0];
      if (sorted.length > 1) {
        const nm = stmtNamaTokoById.get(tokoId)?.nama || `#${tokoId}`;
        report.multiKodeToko.push({
          toko: nm,
          dipakai: chosen,
          lainnya: sorted.slice(1).map(([k, v]) => `${k} (${v.count}x)`),
        });
      }
      const existing = stmtCekKodeDipakai.get(chosen);
      if (!existing || existing.id === tokoId) {
        stmtSetKode.run(chosen, tokoId);
      } else {
        const nm = stmtNamaTokoById.get(tokoId)?.nama || `#${tokoId}`;
        report.multiKodeToko.push({
          toko: nm,
          dipakai: '(konflik UNIQUE)',
          lainnya: [`${chosen} sudah dipakai oleh ${existing.nama}`],
        });
      }
    }

    // 4. Sheet SUDAH TUKAR FAKTUR SBL (baris >= 3) -> hanya tandai BELI_PUTUS
    const wsSbl = wb.getWorksheet('SUDAH TUKAR FAKTUR SBL');
    const stmtSetJenisImpor = db.prepare(`
      UPDATE toko SET jenis = ?
      WHERE id = ? AND (sumber = 'IMPOR' OR sumber IS NULL)
    `);
    if (wsSbl) {
      const seenSbl = new Set();
      for (let r = 3; r <= wsSbl.rowCount; r++) {
        const nama = teksSel(wsSbl.getRow(r), 4);
        if (!nama) continue;
        const norm = normalTeks(nama);
        if (seenSbl.has(norm)) continue;
        seenSbl.add(norm);
        const t = stmtCariToko.get(norm);
        if (t) stmtSetJenisImpor.run('BELI_PUTUS', t.id);
      }
    }

    // 5. Sheet TUKAR FAKTUR KONSINYASI (baris >= 2) -> tandai KONSINYASI & alias tetap (9.4)
    const ALIAS_TETAP = [
      ['PT DUTA CAHAYA SUKSES ( ALAM SUTERA )', 'Duta Buah Segar Alam Sutera'],
      ['PT DUTA CAHAYA SUKSES ( GADING SERPONG )', 'Duta Buah Segar Gading Serpong'],
      ['PT DUTA CAHAYA SUKSES ( GREEN GARDEN )', 'Duta Buah Segar Green Garden'],
      ['PT DUTA CAHAYA SUKSES ( DUTA BUAH BSD )', 'Duta Buah Segar BSD'],
      ['PT DUTA CAHAYA SUKSES (DUTA BUAH BSD)', 'Duta Buah Segar BSD'],
      ['gelael haryono', 'GELAEL MT HARYONO'],
      ['gelael mt haryono', 'GELAEL MT HARYONO'],
    ];
    for (const [alias, targetNama] of ALIAS_TETAP) {
      const target = stmtCariToko.get(normalTeks(targetNama));
      if (target) {
        stmtInsTokoAlias.run(normalTeks(alias), target.id);
      }
    }

    const wsKonsi = wb.getWorksheet('TUKAR FAKTUR KONSINYASI');
    const stmtCariAlias = db.prepare('SELECT toko_id FROM toko_alias WHERE alias_norm = ?');
    if (wsKonsi) {
      for (let r = 2; r <= wsKonsi.rowCount; r++) {
        const nama = teksSel(wsKonsi.getRow(r), 2);
        if (!nama) continue;
        const norm = normalTeks(nama);
        const direct = stmtCariToko.get(norm);
        if (direct) {
          stmtSetJenisImpor.run('KONSINYASI', direct.id);
        } else {
          const al = stmtCariAlias.get(norm);
          if (al) stmtSetJenisImpor.run('KONSINYASI', al.toko_id);
        }
      }
    }

    // 6. Sheet PO BMA KE ALJABAR (baris >= 2) -> stok_masuk (gudang DEPOK, ASUMSI PRD 9.1)
    const wsPoAljabar = wb.getWorksheet('PO BMA KE ALJABAR');
    const stmtInsStokMasuk = db.prepare(`
      INSERT INTO stok_masuk (tanggal, gudang, produk_id, qty, harga, no_po_vendor, no_sj_vendor, sumber, catatan)
      VALUES (?, 'DEPOK', ?, ?, ?, ?, ?, 'IMPOR', ?)
    `);
    if (wsPoAljabar) {
      for (let r = 2; r <= wsPoAljabar.rowCount; r++) {
        const row = wsPoAljabar.getRow(r);
        const namaProduk = teksSel(row, 4);
        if (!namaProduk) continue;
        const rawTanggal = ambilNilaiSel(row.getCell(2));
        const tanggal = parseTanggalIndo(rawTanggal);
        if (!tanggal) {
          report.dilewati.push({
            sheet: 'PO BMA KE ALJABAR',
            baris: r,
            alasan: `Tanggal tidak valid: ${JSON.stringify(rawTanggal)} (${namaProduk})`,
          });
          continue;
        }
        const rawQty = angkaSel(row, 5);
        if (rawQty == null || rawQty <= 0) {
          report.dilewati.push({
            sheet: 'PO BMA KE ALJABAR',
            baris: r,
            alasan: `Qty tidak valid: ${rawQty} (${namaProduk})`,
          });
          continue;
        }
        const rawHarga = angkaSel(row, 7) ?? 0;
        const harga = Math.round(rawHarga);
        const noPoVendor = teksSel(row, 9) || null;
        const noSjVendor = teksSel(row, 10) || null;
        const catatan = harga === 0 ? 'gratis/sampel' : null;
        const produk = pastikanProduk(namaProduk, harga > 0 ? harga : null);
        stmtInsStokMasuk.run(tanggal, produk.id, Math.round(rawQty), harga, noPoVendor, noSjVendor, catatan);
      }
    }

    // 7. Seed alamat demo (scripts/seed-alamat.json, PRD Lampiran A6)
    const seedPath = path.join(__dirname, 'seed-alamat.json');
    if (fs.existsSync(seedPath)) {
      const seeds = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
      const stmtSeedAlamat = db.prepare(`
        UPDATE toko SET
          alamat = COALESCE(NULLIF(alamat, ''), @alamat),
          nama_dokumen = COALESCE(@nama_dokumen, nama_dokumen)
        WHERE id = @id AND (sumber = 'IMPOR' OR sumber IS NULL)
      `);
      for (const s of seeds) {
        const t = stmtCariToko.get(normalTeks(s.nama));
        if (t) {
          stmtSeedAlamat.run({
            id: t.id,
            alamat: s.alamat || null,
            nama_dokumen: s.nama_dokumen || t.nama_dokumen || t.nama,
          });
        }
      }
    }
  });

  jalankanTransaksi();

  // Hitung ringkasan & buat data/import-report.md (PRD 9.5)
  const hitung = (tbl) => db.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get().c;
  const ringkasan = {
    gudang: hitung('gudang'),
    toko: hitung('toko'),
    toko_alias: hitung('toko_alias'),
    produk: hitung('produk'),
    produk_alias: hitung('produk_alias'),
    pengiriman: hitung('pengiriman'),
    pengiriman_item: hitung('pengiriman_item'),
    harga: hitung('harga'),
    stok_masuk: hitung('stok_masuk'),
  };

  const tokoTanpaKode = db.prepare('SELECT nama, jenis, grup FROM toko WHERE kode IS NULL ORDER BY nama').all();
  const tokoTanpaAlamat = db.prepare("SELECT nama, kode FROM toko WHERE alamat IS NULL OR trim(alamat) = '' ORDER BY nama").all();

  // Pasangan nama toko yang mirip (>= 0.85)
  const semuaToko = db.prepare('SELECT id, nama, nama_norm, kode FROM toko ORDER BY nama').all();
  const pasanganMirip = [];
  for (let i = 0; i < semuaToko.length; i++) {
    for (let j = i + 1; j < semuaToko.length; j++) {
      const skor = skorKemiripan(semuaToko[i].nama, semuaToko[j].nama);
      if (skor >= 0.85) {
        pasanganMirip.push({
          a: semuaToko[i].nama,
          b: semuaToko[j].nama,
          skor: skor.toFixed(2),
        });
      }
    }
  }

  // Perbandingan stok teoritis DEPOK vs tabel acuan PRD 9.6
  const stokPerbandingan = ACUAN_STOK_9_6.map((ac) => {
    const p = db.prepare('SELECT id FROM produk WHERE nama_norm = ?').get(normalTeks(ac.nama));
    let masuk = 0;
    let keluar = 0;
    if (p) {
      masuk = db
        .prepare("SELECT COALESCE(SUM(qty), 0) AS s FROM stok_masuk WHERE gudang = 'DEPOK' AND produk_id = ? AND tanggal >= ?")
        .get(p.id, cutoff).s;
      keluar = db
        .prepare(`
          SELECT COALESCE(SUM(pi.qty), 0) AS s
          FROM pengiriman_item pi
          JOIN pengiriman pg ON pg.id = pi.pengiriman_id
          WHERE pg.gudang = 'DEPOK' AND pg.status = 'AKTIF' AND pi.produk_id = ? AND pg.tanggal >= ?
        `)
        .get(p.id, cutoff).s;
    }
    const teoritis = masuk - keluar;
    const cocok = masuk === ac.masuk && keluar === ac.keluar && teoritis === ac.teoritis;
    return { ...ac, hasilMasuk: masuk, hasilKeluar: keluar, hasilTeoritis: teoritis, cocok };
  });

  // Tulis markdown report
  const md = [
    '# Laporan Impor Excel ERP',
    '',
    `- Sumber: \`${excelPath}\``,
    `- Cutoff stok: \`${cutoff}\``,
    `- Waktu impor: \`${new Date().toISOString()}\``,
    '',
    '## 1. Jumlah Baris per Tabel',
    '| Tabel | Jumlah |',
    '|---|---:|',
    ...Object.entries(ringkasan).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '## 2. Normalisasi & Pembersihan',
    `- Baris satuan \`Pouch\` diubah ke \`Botol\` (BR-04): **${report.pouchDiubah}**`,
    `- Baris harga desimal dibulatkan dengan \`Math.round\` (BR-05): **${report.hargaDibulatkan}**`,
    `- Baris \`STOCK GUDANG\` kosong/tak dikenal di-default ke \`DEPOK\`: **${report.gudangKosongDefault.length}**`,
    ...report.gudangKosongDefault.map(
      (g) => `  - Baris ${g.baris}: ${g.toko} (${g.tanggal}), nilai asli: ${g.nilaiAsli}`
    ),
    '',
    '## 3. Perbandingan Stok Teoritis DEPOK vs Acuan PRD 9.6',
    '| Produk | Masuk (Hasil / Acuan) | Keluar (Hasil / Acuan) | Teoritis (Hasil / Acuan) | Status |',
    '|---|---:|---:|---:|---|',
    ...stokPerbandingan.map(
      (s) =>
        `| ${s.nama} | ${rupiah(s.hasilMasuk)} / ${rupiah(s.masuk)} | ${rupiah(s.hasilKeluar)} / ${rupiah(s.keluar)} | ${rupiah(s.hasilTeoritis)} / ${rupiah(s.teoritis)} | ${s.cocok ? 'COCOK' : 'BEDA'} |`
    ),
    ...(report.gudangKosongDefault.length
      ? [
          '',
          `> Catatan selisih: ${report.gudangKosongDefault.length} baris di \`RINCIAN PENGIRIMAN\` memiliki \`STOCK GUDANG\` kosong dan di-default ke \`DEPOK\` sesuai PRD 9.2 (baris ${report.gudangKosongDefault.map((g) => g.baris).join(', ')}), sehingga keluar \`DEPOK\` lebih besar sesuai qty baris tersebut dibanding filter \`STOCK GUDANG = DEPOK\` mentah di Excel.`,
        ]
      : []),
    '',
    `## 4. Baris Dilewati (${report.dilewati.length})`,
    ...(report.dilewati.length
      ? report.dilewati.map((d) => `- [${d.sheet} baris ${d.baris}] ${d.alasan}`)
      : ['- Tidak ada.']),
    '',
    `## 5. Toko dengan Lebih dari Satu Kode (${report.multiKodeToko.length})`,
    ...(report.multiKodeToko.length
      ? report.multiKodeToko.map((m) => `- **${m.toko}**: dipakai \`${m.dipakai}\`, lainnya: ${m.lainnya.join(', ')}`)
      : ['- Tidak ada.']),
    '',
    `## 6. Pasangan Nama Toko Mirip (kemiripan >= 0.85) (${pasanganMirip.length})`,
    ...(pasanganMirip.length
      ? pasanganMirip.map((p) => `- \`${p.a}\` <-> \`${p.b}\` (skor ${p.skor})`)
      : ['- Tidak ada.']),
    '',
    `## 7. Toko Tanpa Kode (${tokoTanpaKode.length})`,
    ...tokoTanpaKode.slice(0, 50).map((t) => `- ${t.nama} (${t.jenis})`),
    ...(tokoTanpaKode.length > 50 ? [`- ...dan ${tokoTanpaKode.length - 50} lainnya.`] : []),
    '',
    `## 8. Toko Tanpa Alamat (${tokoTanpaAlamat.length})`,
    ...tokoTanpaAlamat.slice(0, 50).map((t) => `- ${t.nama}${t.kode ? ` (${t.kode})` : ''}`),
    ...(tokoTanpaAlamat.length > 50 ? [`- ...dan ${tokoTanpaAlamat.length - 50} lainnya.`] : []),
    '',
  ].join('\n');

  fs.mkdirSync(dataDir, { recursive: true });
  const reportPath = path.join(dataDir, 'import-report.md');
  fs.writeFileSync(reportPath, md, 'utf8');

  return { ringkasan, stokPerbandingan, report, reportPath };
}

if (require.main === module) {
  const argPath = process.argv[2] || process.env.EXCEL_SUMBER || './data-source/RINCIAN_STOCK_PENGIRIMAN___PROFIT.xlsx';
  const fullPath = path.resolve(argPath);
  importExcel(fullPath)
    .then((res) => {
      console.log('Impor selesai:', res.ringkasan);
      const semuaCocok = res.stokPerbandingan.every((s) => s.cocok);
      console.log('Stok acuan PRD 9.6:', semuaCocok ? 'SEMUA COCOK' : 'ADA PERBEDAAN (cek import-report.md)');
      console.log('Laporan:', res.reportPath);
    })
    .catch((err) => {
      console.error('Gagal impor Excel:', err);
      process.exit(1);
    });
}

module.exports = { importExcel, PRODUK_KANONIK, ACUAN_STOK_9_6 };
