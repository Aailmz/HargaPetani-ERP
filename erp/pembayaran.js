// Tahap 4: pembayaran invoice. Satu pembayaran bisa melunasi beberapa invoice (transfer gabungan, cek/giro),
// satu invoice bisa dibayar beberapa kali, dan potongan (biaya admin, promo) ikut menutup tagihan.
// Dicatat keuangan/operator langsung resmi; dicatat sales (mis. terima tunai) menunggu konfirmasi keuangan.
// Cek/giro baru dihitung lunas setelah cair.

const { logPerubahan } = require('./master');
const { catatEvent, LABEL_TUKAR_FAKTUR } = require('./pesanan');
const { getInvoice } = require('./invoice');
const { normalNomor, punyaPeran } = require('./pengguna');
const { rupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

const STATUS_BAYAR = {
  MENUNGGU_KONFIRMASI: 'MENUNGGU_KONFIRMASI',
  MENUNGGU_CAIR: 'MENUNGGU_CAIR',
  DITERIMA: 'DITERIMA',
  DIBATALKAN: 'DIBATALKAN',
};
const LABEL_STATUS_BAYAR = {
  MENUNGGU_KONFIRMASI: 'menunggu konfirmasi keuangan',
  MENUNGGU_CAIR: 'giro belum cair',
  DITERIMA: 'diterima',
  DIBATALKAN: 'dibatalkan',
};
const METODE = ['TRANSFER', 'CEK_GIRO', 'TUNAI', 'SETORAN', 'LAINNYA'];
const LABEL_METODE = { TRANSFER: 'transfer', CEK_GIRO: 'cek/giro', TUNAI: 'tunai', SETORAN: 'setoran', LAINNYA: 'lainnya' };
const LABEL_INVOICE_BAYAR = { BELUM: 'belum dibayar', SEBAGIAN: 'dibayar sebagian', LUNAS: 'lunas' };

const PETUNJUK_KONFIRMASI = 'Balas pesan ini: *ok* kalau uangnya sudah diterima, atau *tolak* + alasannya.';

// ========== NOMOR ==========

function buatNomorBayar(db, tanggalIso) {
  const periode = tanggalIso.slice(2).replace(/-/g, '');
  db.prepare(`
    INSERT INTO nomor_urut (jenis, periode, terakhir) VALUES ('BYR', ?, 1)
    ON CONFLICT(jenis, periode) DO UPDATE SET terakhir = terakhir + 1
  `).run(periode);
  const n = db.prepare("SELECT terakhir FROM nomor_urut WHERE jenis = 'BYR' AND periode = ?").get(periode).terakhir;
  return `BYR/${periode}/${String(n).padStart(3, '0')}`;
}

function normalNoBayar(input) {
  return String(input || '').trim().toUpperCase().replace(/\s+/g, '').replace(/^BYR(?=\d)/, 'BYR/');
}

// ========== STATUS INVOICE ==========

/** Terbayar = pembayaran yang DITERIMA; menunggu = sudah dicatat tapi belum dikonfirmasi/cair. */
function infoBayar(db, invoiceId) {
  const row = db.prepare('SELECT id, subtotal, retur, status_bayar FROM invoice WHERE id = ?').get(invoiceId);
  // tagihan = nilai invoice dikurangi retur barang titipan (konsinyasi)
  const iv = { ...row, subtotal: row.subtotal - (row.retur || 0) };
  const r = db
    .prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN b.status = 'DITERIMA' THEN a.jumlah + a.potongan END), 0) AS terbayar,
        COALESCE(SUM(CASE WHEN b.status IN ('MENUNGGU_KONFIRMASI', 'MENUNGGU_CAIR') THEN a.jumlah + a.potongan END), 0) AS menunggu
      FROM pembayaran_alokasi a JOIN pembayaran b ON b.id = a.pembayaran_id
      WHERE a.invoice_id = ?
    `)
    .get(invoiceId);
  return {
    total: iv.subtotal,
    terbayar: r.terbayar,
    menunggu: r.menunggu,
    sisa: Math.max(0, iv.subtotal - r.terbayar),
    sisa_tagih: Math.max(0, iv.subtotal - r.terbayar - r.menunggu),
    status: r.terbayar >= iv.subtotal ? 'LUNAS' : r.terbayar > 0 ? 'SEBAGIAN' : 'BELUM',
  };
}

/** Simpan ulang terbayar & status_bayar invoice. Mengembalikan true kalau invoice baru saja jadi lunas. */
function hitungUlangInvoice(db, invoiceId) {
  const sebelum = db.prepare('SELECT status_bayar FROM invoice WHERE id = ?').get(invoiceId).status_bayar;
  const info = infoBayar(db, invoiceId);
  db.prepare(`
    UPDATE invoice SET terbayar = ?, status_bayar = ?,
      lunas_at = CASE WHEN ? = 'LUNAS' THEN COALESCE(lunas_at, CURRENT_TIMESTAMP) ELSE NULL END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(info.terbayar, info.status, info.status, invoiceId);
  return { baruLunas: sebelum !== 'LUNAS' && info.status === 'LUNAS', batalLunas: sebelum === 'LUNAS' && info.status !== 'LUNAS', info };
}

// ========== AMBIL ==========

function getPembayaran(db, input) {
  if (input == null || input === '') return null;
  const row =
    typeof input === 'number'
      ? db.prepare('SELECT * FROM pembayaran WHERE id = ?').get(input)
      : db.prepare('SELECT * FROM pembayaran WHERE no_bayar = ?').get(normalNoBayar(input));
  if (!row) return null;
  const alokasi = db
    .prepare(`
      SELECT a.*, iv.no_inv, iv.subtotal AS invoice_total, iv.status_bayar, iv.pesanan_id, iv.toko_id, t.nama AS toko_nama,
             p.no_po, COALESCE(iv.sales_nomor, p.sales_nomor) AS sales_nomor, COALESCE(iv.sales_nama, p.sales_nama) AS sales_nama
      FROM pembayaran_alokasi a
      JOIN invoice iv ON iv.id = a.invoice_id
      JOIN toko t ON t.id = iv.toko_id
      LEFT JOIN pesanan p ON p.id = iv.pesanan_id
      WHERE a.pembayaran_id = ? ORDER BY a.id
    `)
    .all(row.id);
  return { ...row, alokasi };
}

function formatKartuPembayaran(b, opts = {}) {
  const lines = [];
  if (opts.judul) lines.push(opts.judul);
  lines.push(`💰 *${b.no_bayar}* · ${LABEL_STATUS_BAYAR[b.status]}`);
  const meta = [`${tglDMY(b.tanggal)}`, LABEL_METODE[b.metode] || b.metode, `*${rupiah(b.jumlah)}*`];
  if (b.bank) meta.push(b.bank);
  if (b.referensi) meta.push(`ref ${b.referensi}`);
  lines.push(meta.join(' · '));
  if (b.metode === 'CEK_GIRO' && b.giro_jatuh_tempo) lines.push(`Jatuh tempo giro: ${tglDMY(b.giro_jatuh_tempo)}`);
  b.alokasi.forEach((a, i) => {
    const pot = a.potongan ? ` + potongan ${rupiah(a.potongan)}` : '';
    lines.push(`${i + 1}. ${a.no_inv} · ${a.toko_nama} · ${rupiah(a.jumlah)}${pot} → ${LABEL_INVOICE_BAYAR[a.status_bayar] || a.status_bayar}`);
  });
  if (b.potongan) lines.push(`Potongan: ${rupiah(b.potongan)}${b.ket_potongan ? ` (${b.ket_potongan})` : ''}`);
  if (b.lebih) lines.push(`⚠️ Lebih bayar ${rupiah(b.lebih)} belum dialokasikan ke invoice mana pun.`);
  if (b.dicatat_nama) lines.push(`Dicatat: ${b.dicatat_nama}${b.diproses_nama ? ` · diproses: ${b.diproses_nama}` : ''}`);
  if (b.alasan_batal) lines.push(`Alasan: ${b.alasan_batal}`);
  if (b.catatan) lines.push(`Catatan: ${b.catatan}`);
  if (opts.petunjuk) lines.push(opts.petunjuk);
  return lines.join('\n');
}

// ========== CATAT ==========

function invoiceTerbuka(db, filter = {}) {
  const where = ["iv.status = 'TERBIT'", "iv.status_bayar <> 'LUNAS'"];
  const val = [];
  if (filter.toko_id) {
    where.push('iv.toko_id = ?');
    val.push(filter.toko_id);
  }
  if (filter.sales_nomor) {
    where.push('COALESCE(iv.sales_nomor, p.sales_nomor) = ?');
    val.push(filter.sales_nomor);
  }
  return db
    .prepare(`SELECT iv.id FROM invoice iv LEFT JOIN pesanan p ON p.id = iv.pesanan_id WHERE ${where.join(' AND ')} ORDER BY iv.tanggal, iv.id`)
    .all(...val)
    .map((r) => r.id);
}

function angka(v, label) {
  if (v === undefined || v === null || v === '') return { ok: true, nilai: null };
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return { ok: false, pesan: `${label} tidak valid.` };
  return { ok: true, nilai: n };
}

/**
 * Catat pembayaran dan alokasinya ke invoice.
 * args.invoice: [{ no_inv, jumlah?, potongan? }]; tanpa jumlah = diisi otomatis berurutan sampai sisa invoice tertutup.
 * Tanpa args.invoice: dialokasikan ke invoice terbuka toko (args.toko_id) dari yang paling lama.
 * Potongan (args.potongan) ikut menutup tagihan: dibebankan ke invoice pertama yang teralokasi.
 */
function catatPembayaran(db, args = {}, ctx = {}) {
  const peran = ctx.peran || [];
  const resmi = punyaPeran(peran, 'KEUANGAN', 'OPERATOR');
  const semua = resmi || !!ctx.semuaInvoice; // mode komunikasi: PO sering dikirim operator, jadi sales boleh melaporkan invoice siapa pun
  const nomorPengirim = normalNomor(ctx.pengirimJid);
  if (!resmi && !punyaPeran(peran, 'SALES')) return { ok: false, ditolak: true, pesan: 'Pembayaran dicatat oleh keuangan, operator, atau sales.' };

  const jml = angka(args.jumlah, 'Jumlah pembayaran');
  if (!jml.ok) return jml;
  if (!jml.nilai) return { ok: false, pesan: 'Sebutkan jumlah uang yang diterima.' };
  const pot = angka(args.potongan, 'Potongan');
  if (!pot.ok) return pot;
  const jumlah = jml.nilai;
  const potongan = pot.nilai || 0;

  const metode = String(args.metode || 'TRANSFER').toUpperCase().replace(/[\s/-]+/g, '_');
  const metodeFinal = metode === 'GIRO' || metode === 'CEK' ? 'CEK_GIRO' : metode;
  if (!METODE.includes(metodeFinal)) return { ok: false, pesan: `Metode "${args.metode}" tidak dikenal. Pilih transfer, cek/giro, tunai, atau setoran.` };

  const ref = ctx.refDate || new Date();
  const tanggal = args.tanggal ? parseTanggalIndo(args.tanggal, ref) : hariIniWIB(ref);
  if (!tanggal) return { ok: false, pesan: `Tanggal "${args.tanggal}" tidak terbaca.` };
  let jatuhTempo = null;
  if (args.giro_jatuh_tempo) {
    jatuhTempo = parseTanggalIndo(args.giro_jatuh_tempo, ref);
    if (!jatuhTempo) return { ok: false, pesan: `Tanggal jatuh tempo giro "${args.giro_jatuh_tempo}" tidak terbaca.` };
  }

  // Invoice tujuan
  let target = [];
  const gagal = [];
  if (Array.isArray(args.invoice) && args.invoice.length) {
    for (const raw of args.invoice) {
      const no = typeof raw === 'string' ? raw : raw.no_inv;
      const iv = getInvoice(db, no);
      if (!iv) return { ok: false, pesan: `Invoice "${no}" tidak ditemukan.` };
      if (iv.ambigu) return { ok: false, pesan: `PO ${iv.no_po} punya beberapa invoice: ${iv.kandidat.join(', ')}. Sebutkan nomor invoicenya.` };
      if (iv.status !== 'TERBIT') return { ok: false, pesan: `Invoice ${iv.no_inv} sudah dibatalkan.` };
      if (!semua && iv.sales_nomor !== nomorPengirim) return { ok: false, ditolak: true, pesan: `Invoice ${iv.no_inv} bukan dari PO milikmu.` };
      if (target.some((t) => t.iv.id === iv.id)) continue;
      const a = angka(raw.jumlah, `Jumlah untuk ${iv.no_inv}`);
      const b = angka(raw.potongan, `Potongan untuk ${iv.no_inv}`);
      if (!a.ok) return a;
      if (!b.ok) return b;
      target.push({ iv, info: infoBayar(db, iv.id), jumlah: a.nilai, potongan: b.nilai });
    }
  } else if (args.toko_id) {
    target = invoiceTerbuka(db, { toko_id: args.toko_id, sales_nomor: semua ? null : nomorPengirim }).map((id) => ({ iv: getInvoice(db, id), info: infoBayar(db, id), jumlah: null, potongan: null }));
    if (!target.length) return { ok: false, pesan: 'Toko ini tidak punya invoice yang belum lunas.' };
  } else {
    return { ok: false, pesan: 'Sebutkan nomor invoice yang dibayar, atau nama tokonya.' };
  }

  for (const t of target) {
    if (t.info.sisa_tagih <= 0) {
      const sebab = t.info.status === 'LUNAS' ? 'sudah lunas' : `sudah ada pembayaran ${rupiah(t.info.menunggu)} yang menunggu konfirmasi/cair`;
      if (t.jumlah != null || (Array.isArray(args.invoice) && args.invoice.length)) return { ok: false, pesan: `Invoice ${t.iv.no_inv} ${sebab}.` };
    }
  }
  target = target.filter((t) => t.info.sisa_tagih > 0);

  // Alokasi: yang disebut jumlahnya dulu, sisanya berurutan
  const tutup = jumlah + potongan;
  let sisaTutup = tutup;
  for (const t of target) {
    if (t.jumlah == null && t.potongan == null) continue;
    const isi = (t.jumlah || 0) + (t.potongan || 0);
    if (isi > t.info.sisa_tagih) return { ok: false, pesan: `Alokasi ${rupiah(isi)} untuk ${t.iv.no_inv} melebihi sisa tagihannya ${rupiah(t.info.sisa_tagih)}.` };
    t.alok = isi;
    t.alokPotongan = t.potongan || 0;
    sisaTutup -= isi;
  }
  if (sisaTutup < 0) return { ok: false, pesan: `Total alokasi melebihi pembayaran + potongan (${rupiah(tutup)}).` };
  for (const t of target) {
    if (t.alok != null) continue;
    t.alok = Math.min(t.info.sisa_tagih, sisaTutup);
    t.alokPotongan = 0;
    sisaTutup -= t.alok;
  }
  let sisaPotongan = potongan - target.reduce((a, t) => a + t.alokPotongan, 0);
  if (sisaPotongan < 0) return { ok: false, pesan: 'Potongan per invoice melebihi total potongan.' };
  for (const t of target) {
    if (sisaPotongan <= 0) break;
    const ruang = t.alok - t.alokPotongan;
    const ambil = Math.min(ruang, sisaPotongan);
    t.alokPotongan += ambil;
    sisaPotongan -= ambil;
  }
  if (sisaPotongan > 0) return { ok: false, pesan: 'Potongan lebih besar dari tagihan yang dibayar.' };
  const terpakai = target.filter((t) => t.alok > 0);
  if (!terpakai.length) return { ok: false, pesan: 'Pembayaran ini tidak teralokasi ke invoice mana pun.' };
  const lebih = sisaTutup;

  const status = !resmi ? STATUS_BAYAR.MENUNGGU_KONFIRMASI : metodeFinal === 'CEK_GIRO' ? STATUS_BAYAR.MENUNGGU_CAIR : STATUS_BAYAR.DITERIMA;
  const nama = ctx.pengirimNama || nomorPengirim || 'user';
  let hasil;
  const tx = db.transaction(() => {
    const noBayar = buatNomorBayar(db, tanggal);
    const r = db
      .prepare(`
        INSERT INTO pembayaran (no_bayar, tanggal, metode, jumlah, potongan, ket_potongan, lebih, referensi, bank, giro_jatuh_tempo,
          status, catatan, bukti, mutasi_id, dicatat_nomor, dicatat_nama, diproses_nama, diproses_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        noBayar, tanggal, metodeFinal, jumlah, potongan, args.ket_potongan || null, lebih, args.referensi || null, args.bank || null, jatuhTempo,
        status, args.catatan || null, (args.foto || []).join('\n') || null, args.mutasi_id || null, nomorPengirim, nama,
        resmi ? nama : null, resmi ? new Date().toISOString() : null
      );
    const id = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO pembayaran_alokasi (pembayaran_id, invoice_id, jumlah, potongan) VALUES (?, ?, ?, ?)');
    const lunas = [];
    for (const t of terpakai) {
      ins.run(id, t.iv.id, t.alok - t.alokPotongan, t.alokPotongan);
      const h = hitungUlangInvoice(db, t.iv.id);
      if (t.iv.pesanan_id) {
        catatEvent(db, t.iv.pesanan_id, { aksi: 'PEMBAYARAN_DICATAT', ctx, catatan: `${noBayar}: ${rupiah(t.alok)} untuk ${t.iv.no_inv} (${LABEL_STATUS_BAYAR[status]})` });
        if (h.baruLunas) catatEvent(db, t.iv.pesanan_id, { aksi: 'LUNAS', ctx, catatan: t.iv.no_inv });
      }
      if (h.baruLunas) lunas.push(t.iv.id);
    }
    if (args.mutasi_id) {
      const m = db.prepare("UPDATE bank_mutasi SET status = 'COCOK', pembayaran_id = ? WHERE id = ? AND status = 'BARU'").run(id, args.mutasi_id);
      if (!m.changes) throw new Error('MUTASI_TIDAK_ADA');
    }
    const b = getPembayaran(db, id);
    logPerubahan(db, { oleh: nama, aksi: 'CATAT_PEMBAYARAN', tabel: 'pembayaran', rec_id: id, sesudah: b });
    hasil = { pembayaran: b, lunas: lunas.map((x) => getInvoice(db, x)) };
  });
  try {
    tx();
  } catch (err) {
    if (err.message === 'MUTASI_TIDAK_ADA') return { ok: false, pesan: 'Mutasi bank itu tidak ada atau sudah dicocokkan ke pembayaran lain.' };
    throw err;
  }

  const judul = status === STATUS_BAYAR.MENUNGGU_KONFIRMASI ? '📨 *PEMBAYARAN DICATAT*, menunggu konfirmasi keuangan' : status === STATUS_BAYAR.MENUNGGU_CAIR ? '🧾 *GIRO DICATAT*, lunas setelah cair' : '💰 *PEMBAYARAN DITERIMA*';
  return { ok: true, ...hasil, gagal, kartu: formatKartuPembayaran(hasil.pembayaran, { judul }) };
}

// ========== PROSES (konfirmasi, giro cair, tolak, batal) ==========

const AKSI = ['TERIMA', 'CAIR', 'TOLAK'];

function prosesPembayaran(db, input, aksiInput, args = {}, ctx = {}) {
  const aksi = String(aksiInput || '').toUpperCase();
  if (!AKSI.includes(aksi)) return { ok: false, pesan: 'Aksi harus terima, cair, atau tolak.' };
  if (!punyaPeran(ctx.peran || [], 'KEUANGAN', 'OPERATOR')) return { ok: false, ditolak: true, pesan: 'Yang memproses pembayaran hanya keuangan atau operator.' };
  const b = getPembayaran(db, input);
  if (!b) return { ok: false, pesan: `Pembayaran "${input}" tidak ditemukan.` };

  let ke;
  if (aksi === 'TERIMA') {
    if (b.status !== STATUS_BAYAR.MENUNGGU_KONFIRMASI) return { ok: false, pembayaran: b, pesan: `${b.no_bayar} statusnya ${LABEL_STATUS_BAYAR[b.status]}, bukan menunggu konfirmasi.` };
    ke = b.metode === 'CEK_GIRO' ? STATUS_BAYAR.MENUNGGU_CAIR : STATUS_BAYAR.DITERIMA;
  } else if (aksi === 'CAIR') {
    if (b.status !== STATUS_BAYAR.MENUNGGU_CAIR) return { ok: false, pembayaran: b, pesan: `${b.no_bayar} bukan giro yang menunggu cair (status ${LABEL_STATUS_BAYAR[b.status]}).` };
    ke = STATUS_BAYAR.DITERIMA;
  } else {
    if (b.status === STATUS_BAYAR.DIBATALKAN) return { ok: false, pembayaran: b, pesan: `${b.no_bayar} memang sudah dibatalkan.` };
    ke = STATUS_BAYAR.DIBATALKAN;
  }

  const nama = ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'user';
  const lunas = [];
  const batalLunas = [];
  const tx = db.transaction(() => {
    const r = db
      .prepare(`
        UPDATE pembayaran SET status = ?, diproses_nama = ?, diproses_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
          alasan_batal = CASE WHEN ? = 'DIBATALKAN' THEN ? ELSE alasan_batal END
        WHERE id = ? AND status = ?
      `)
      .run(ke, nama, ke, args.alasan || null, b.id, b.status);
    if (!r.changes) throw new Error('SUDAH_DIPROSES');
    if (ke === STATUS_BAYAR.DIBATALKAN && b.mutasi_id) db.prepare("UPDATE bank_mutasi SET status = 'BARU', pembayaran_id = NULL WHERE id = ?").run(b.mutasi_id);
    for (const a of b.alokasi) {
      const h = hitungUlangInvoice(db, a.invoice_id);
      if (a.pesanan_id) {
        const aksiEvent = ke === STATUS_BAYAR.DIBATALKAN ? 'PEMBAYARAN_DIBATALKAN' : 'PEMBAYARAN_DITERIMA';
        catatEvent(db, a.pesanan_id, { aksi: aksiEvent, ctx, catatan: [`${b.no_bayar} ${a.no_inv}`, args.alasan].filter(Boolean).join(': ') });
        if (h.baruLunas) catatEvent(db, a.pesanan_id, { aksi: 'LUNAS', ctx, catatan: a.no_inv });
      }
      if (h.baruLunas) lunas.push(a.invoice_id);
      if (h.batalLunas) batalLunas.push(a.invoice_id);
    }
    logPerubahan(db, { oleh: nama, aksi: `PEMBAYARAN_${aksi}`, tabel: 'pembayaran', rec_id: b.id, sebelum: { status: b.status }, sesudah: { status: ke, alasan: args.alasan || null } });
  });
  try {
    tx();
  } catch (err) {
    if (err.message === 'SUDAH_DIPROSES') return { ok: false, pesan: `${b.no_bayar} barusan sudah diproses orang lain.` };
    throw err;
  }
  const sesudah = getPembayaran(db, b.id);
  const judul = { TERIMA: '✅ *PEMBAYARAN DIKONFIRMASI*', CAIR: '✅ *GIRO CAIR*', TOLAK: `🚫 *PEMBAYARAN DIBATALKAN*${args.alasan ? `: ${args.alasan}` : ''}` }[aksi];
  return {
    ok: true,
    aksi,
    pembayaran: sesudah,
    lunas: lunas.map((x) => getInvoice(db, x)),
    batal_lunas: batalLunas.map((x) => getInvoice(db, x)),
    kartu: formatKartuPembayaran(sesudah, { judul }),
  };
}

// ========== TAGIHAN ==========

function umurHari(tanggalIso, refDate) {
  const [y, m, d] = tanggalIso.split('-').map(Number);
  const [y2, m2, d2] = hariIniWIB(refDate).split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y, m - 1, d)) / 86400000);
}

/** Invoice yang belum lunas beserta sisa dan umurnya. */
function daftarTagihan(db, filter = {}, refDate = new Date()) {
  return invoiceTerbuka(db, filter).map((id) => {
    const iv = getInvoice(db, id);
    const info = infoBayar(db, id);
    return { ...iv, ...info, umur: umurHari(iv.tanggal, refDate) };
  });
}

/** Kelompokkan tagihan per toko untuk pesan WA. */
function formatTagihan(rows, opts = {}) {
  if (!rows.length) return opts.kosong || '✅ Tidak ada invoice yang belum lunas.';
  const perToko = new Map();
  for (const r of rows) {
    const g = perToko.get(r.toko_nama) || [];
    g.push(r);
    perToko.set(r.toko_nama, g);
  }
  const total = rows.reduce((a, r) => a + r.sisa, 0);
  const lines = [opts.judul || '🧾 *TAGIHAN BELUM LUNAS*', `${rows.length} invoice · ${perToko.size} toko · sisa *${rupiah(total)}*`];
  const maks = opts.maksToko || 30;
  let i = 0;
  for (const [toko, list] of perToko) {
    if (++i > maks) {
      lines.push(`… dan ${perToko.size - maks} toko lain. Tanya "tagihan toko X" untuk rinciannya.`);
      break;
    }
    lines.push('', `*${toko}* · ${rupiah(list.reduce((a, r) => a + r.sisa, 0))}`);
    for (const r of list) {
      const extra = [];
      if (r.terbayar) extra.push(`terbayar ${rupiah(r.terbayar)}`);
      if (r.menunggu) extra.push(`${rupiah(r.menunggu)} menunggu konfirmasi/cair`);
      if (r.retur) extra.push(`dipotong retur ${rupiah(r.retur)}`);
      if (r.jenis === 'KONSINYASI' && r.tukar_faktur === 'BELUM' && r.titipan_sisa != null) extra.push(r.titipan_sisa > 0 ? `konsinyasi, titipan sisa ${r.titipan_sisa}` : 'konsinyasi, titipan habis: siap tukar faktur');
      lines.push(`• ${r.no_inv} · ${tglDMY(r.tanggal)} (${r.umur} hari) · sisa ${rupiah(r.sisa)} · ${LABEL_TUKAR_FAKTUR[r.tukar_faktur]}${extra.length ? ` · ${extra.join(', ')}` : ''}${opts.tampilSales && r.sales_nama ? ` · ${r.sales_nama}` : ''}`);
    }
  }
  return lines.join('\n');
}

function daftarPembayaran(db, filter = {}) {
  const where = [];
  const val = [];
  if (filter.status) {
    const st = Array.isArray(filter.status) ? filter.status : [filter.status];
    where.push(`b.status IN (${st.map(() => '?').join(',')})`);
    val.push(...st);
  }
  if (filter.toko_id) {
    where.push('EXISTS (SELECT 1 FROM pembayaran_alokasi a JOIN invoice iv ON iv.id = a.invoice_id WHERE a.pembayaran_id = b.id AND iv.toko_id = ?)');
    val.push(filter.toko_id);
  }
  if (filter.sales_nomor) {
    where.push('(b.dicatat_nomor = ? OR EXISTS (SELECT 1 FROM pembayaran_alokasi a JOIN invoice iv ON iv.id = a.invoice_id LEFT JOIN pesanan p ON p.id = iv.pesanan_id WHERE a.pembayaran_id = b.id AND COALESCE(iv.sales_nomor, p.sales_nomor) = ?))');
    val.push(filter.sales_nomor, filter.sales_nomor);
  }
  if (filter.jatuh_tempo_sampai) {
    where.push('b.giro_jatuh_tempo IS NOT NULL AND b.giro_jatuh_tempo <= ?');
    val.push(filter.jatuh_tempo_sampai);
  }
  const limit = Math.min(Number(filter.limit) || 30, 100);
  return db
    .prepare(`SELECT b.id FROM pembayaran b ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY b.id DESC LIMIT ?`)
    .all(...val, limit)
    .map((r) => getPembayaran(db, r.id));
}

function barisPembayaran(b) {
  const inv = b.alokasi.map((a) => a.no_inv).join(', ');
  const asal = [b.bank, b.referensi].filter(Boolean).join(' ');
  return `${b.no_bayar} · ${tglDMY(b.tanggal)} · ${LABEL_METODE[b.metode]} ${rupiah(b.jumlah)}${asal ? ` (${asal})` : ''} · ${LABEL_STATUS_BAYAR[b.status]} · ${inv}${b.giro_jatuh_tempo ? ` · giro jatuh tempo ${tglDMY(b.giro_jatuh_tempo)}` : ''}`;
}

/** Ringkasan satu baris untuk blok kartu yang dibalas di prompt agent. */
function ringkasPembayaran(db, id) {
  const b = getPembayaran(db, id);
  return b ? `${b.no_bayar} · ${LABEL_METODE[b.metode]} ${rupiah(b.jumlah)} · ${LABEL_STATUS_BAYAR[b.status]} · invoice ${b.alokasi.map((a) => a.no_inv).join(', ')}` : null;
}

module.exports = {
  STATUS_BAYAR,
  LABEL_STATUS_BAYAR,
  LABEL_INVOICE_BAYAR,
  METODE,
  PETUNJUK_KONFIRMASI,
  normalNoBayar,
  infoBayar,
  hitungUlangInvoice,
  getPembayaran,
  formatKartuPembayaran,
  catatPembayaran,
  prosesPembayaran,
  daftarTagihan,
  formatTagihan,
  daftarPembayaran,
  barisPembayaran,
  ringkasPembayaran,
  umurHari,
};
