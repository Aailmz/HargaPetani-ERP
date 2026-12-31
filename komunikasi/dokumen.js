// Surat jalan dan invoice di mode komunikasi, dan pintu masuk ke pembayaran (bayar.js) serta bahan dan produksi (batch.js). Orang tetap mengirim laporan seperti biasa, dan laporannya yang memicu dokumen:
// - laporan PO terkirim -> PO tercatat, operator cukup membalas "ok" (PO dari operator langsung jadi)
// - operator memilih driver -> surat jalan dibuat, hanya driver itu dan sales yang dikabari
// - laporan barang diterima terkirim -> invoice terbit dari jumlah yang diterima
// Harga selalu dari PO-nya sendiri, tidak pernah dari daftar harga atau PO lama. Matikan dengan DOKUMEN_ERP=off.

const path = require('path');
const lapLib = require('./laporan');
const PO = require('../erp/pesanan');
const kirimLib = require('../erp/pengiriman');
const { TOOLS_ERP, bolehPakai, buatEksekutorErp } = require('../erp/tools');
const { jidDariNomor } = require('../erp/notif');
const { punyaPeran, nomorDenganPeran, normalNomor, daftarPengguna } = require('../erp/pengguna');
const { cocokkanToko } = require('../erp/match');
const { normalTeks } = require('../erp/normal');
const { buatTokoBaru, lengkapiToko, getTokoById, logPerubahan } = require('../erp/master');
const { getGudangDefault } = require('../erp/stok');
const { NAMA_ONGKIR, rapikanSatuan, qtySah, bulatQty, tampilQty, tulisJumlah, adalahOngkir, hitungTotal } = require('../erp/satuan');
const { rapikanToko } = require('./urai');
const { buatBatch } = require('./batch');
const { buatBayar, KWITANSI } = require('./bayar');
const kartuLib = require('../erp/kartu');
const { rupiah: angkaRupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

const rupiah = (n) => `Rp${angkaRupiah(n)}`;
const { STATUS } = PO;
const HIDUP = [STATUS.MENUNGGU_APPROVAL, STATUS.DISETUJUI, STATUS.DIKIRIM, STATUS.SELESAI];
const NAMA_TOOL = [
  'setujui_pesanan', 'tolak_pesanan', 'status_pesanan', 'daftar_pesanan', 'buat_do', 'tutup_sisa_pesanan', 'daftar_pengiriman', 'batalkan_pengiriman',
  'kirim_ulang_dokumen', 'daftar_invoice', 'ajukan_tukar_faktur', 'konfirmasi_tukar_faktur', 'lengkapi_master_toko',
  'konfirmasi_pembayaran', 'daftar_tagihan', 'daftar_pembayaran', 'buat_kwitansi',
];
/** "surat jalan", "ok buatin surat jalannya", "bikin SJ dong". */
const SURAT_JALAN = /^(?:(?:ok|oke|okay|sip|gas|ya|iya|siap|lanjut)[\s,]+)*(?:(?:tolong|langsung|coba|sekalian)\s+)*(?:(?:buat|bikin|terbit)(?:in|kan)?\s+)?(?:surat\s*jalan|sj)(?:nya)?(?:[\s,]+(?:ya|aja|saja|dong|deh|sekarang|sekalian|pak|bu|mas|mbak|kak))*[\s.!🙏👍]*$/iu;
const JEDA_MS = Number(process.env.JEDA_KIRIM_MS ?? 400);

const DATA_PO = {
  type: 'object',
  description:
    'WAJIB untuk PO baru: isi PO untuk surat jalan dan invoice, sama persis dengan PO-nya. Jangan diisi untuk kabar yang bukan PO lengkap (cuma perubahan atau pembatalan). Yang tidak tertulis dikosongkan, sistem yang menanyakannya.',
  properties: {
    toko: { type: 'string', description: 'Nama toko lengkap dengan cabangnya. Pakai penulisan di daftar toko kalau pasti sama.' },
    toko_baru: { type: 'boolean', description: 'true HANYA kalau pengirim sudah menjawab bahwa ini toko baru, bukan toko mirip yang sudah tercatat.' },
    alamat: { type: 'string', description: 'Alamat toko, hanya kalau tertulis.' },
    no_po_toko: { type: 'string', description: 'Nomor PO dari tokonya, kalau ada.' },
    tanggal_kirim: { type: 'string', description: 'YYYY-MM-DD, hanya kalau disebut.' },
    driver: { type: 'string', description: 'Nama driver yang mengantar, hanya kalau disebut.' },
    catatan: { type: 'string', description: 'Catatan pengiriman singkat, kalau ada.' },
    item: {
      type: 'array',
      description: 'Satu entri per baris PO. Ongkir yang ditagihkan ke toko juga satu entri, produk "Ongkir".',
      items: {
        type: 'object',
        properties: {
          produk: { type: 'string', description: 'Nama barang lengkap dengan ukuran dan variannya, tanpa jumlah dan harga.' },
          qty: { type: 'number', description: 'Jumlah seperti tertulis, boleh pecahan untuk kg (0.5). 5 karton isi 24 = 5, jangan dikalikan.' },
          satuan: { type: 'string', description: 'Satuan dari qty: botol, karton, pack, kg, pcs, buah, dan seterusnya. Kosongkan kalau tidak disebut.' },
          isi_kemasan: { type: 'number', description: 'Isi per karton, dus, atau pack, HANYA kalau tertulis di PO, contoh "5 karton isi 24" atau kolom UOM 24 = 24.' },
          harga: { type: 'number', description: 'Harga jual PER SATUAN dalam rupiah. Kosongkan kalau tidak tertulis, yang tertulis cuma total, atau tidak jelas per satuan apa. Jangan membagi, menebak, atau memakai harga dari PO lain.' },
          harga_per: { type: 'string', enum: ['ISI', 'KEMASAN'], description: 'Hanya kalau isi_kemasan diisi: ISI = harganya per botol atau pcs, KEMASAN = harganya per karton. Kosongkan kalau tidak jelas.' },
          gratis: { type: 'boolean', description: 'true HANYA kalau tertulis sample, bonus, atau gratis dan memang tidak ditagih. Harganya dikosongkan.' },
          total: { type: 'number', description: 'Total baris ini, hanya kalau tertulis di PO.' },
        },
        required: ['produk'],
      },
    },
  },
  required: ['item'],
};

const DATA_TERIMA = {
  type: 'object',
  description: 'Untuk laporan PENGIRIMAN yang barangnya SUDAH diterima toko dan surat jalannya ada di daftar SURAT JALAN YANG MASIH DI JALAN. Invoice terbit dari sini setelah laporannya terkirim. Kosongkan untuk kiriman lain.',
  properties: {
    no_do: { type: 'string', description: 'Nomor surat jalan dari daftar itu, contoh DO/3012/TOKOMAJU/2026.' },
    item: {
      type: 'array',
      description: 'HANYA barang yang jumlah diterimanya berbeda dari surat jalan.',
      items: {
        type: 'object',
        properties: {
          produk: { type: 'string' },
          qty: { type: 'number', description: 'Jumlah yang akhirnya diterima toko: 0 kalau ditolak semua, boleh lebih dari surat jalan. "Dikirim 24, pecah 2" berarti 22. Satuannya sama dengan di surat jalan: 4 karton isi 24 yang tertulis 96 botol berarti 96.' },
          alasan: { type: 'string', enum: Object.keys(kirimLib.ALASAN_SELISIH), description: `Kenapa beda, HANYA kalau disebut. ${Object.entries(kirimLib.ALASAN_SELISIH).map(([k, v]) => `${k} = ${v}`).join('; ')}.` },
          ket: { type: 'string', description: 'Keterangan singkat tambahan kalau ada, contoh "tutupnya bocor".' },
        },
        required: ['produk', 'qty'],
      },
    },
    penerima: { type: 'string', description: 'Nama penerima di toko, kalau disebut.' },
  },
  required: ['no_do'],
};

// ========== TOKO DAN BARANG ==========

const rapat = (s) => normalTeks(s).replaceAll(' ', '');

/** "Lemon Madu 250ml" dan "lemon madu 250 ml botol" dianggap sama; ukuran atau varian lain tidak. */
function kunciProduk(nama) {
  const teks = String(nama || '').toLowerCase().replace(/(\d)([a-z])/g, '$1 $2').replace(/\b(?:gram|gr)\b/g, 'g').replace(/\b(?:kilogram|kilo)\b/g, 'kg');
  return normalTeks(teks).split(' ').filter((w) => w && !['ml', 'botol', 'btl'].includes(w)).sort().join(' ');
}

/** Hanya yang pasti sama. Barang yang cuma mirip tidak dipakai diam-diam, karena namanya tercetak di dokumen. */
function cariProduk(db, nama) {
  const norm = normalTeks(nama);
  const tepat = db.prepare('SELECT * FROM produk WHERE nama_norm = ?').get(norm) || db.prepare('SELECT p.* FROM produk_alias a JOIN produk p ON p.id = a.produk_id WHERE a.alias_norm = ?').get(norm);
  if (tepat) return tepat;
  const kunci = kunciProduk(nama);
  const sama = db.prepare('SELECT * FROM produk').all().filter((p) => kunciProduk(p.nama) === kunci);
  return kunci && sama.length === 1 ? sama[0] : null;
}

function buatProduk(db, nama, satuan, oleh) {
  const ml = /(\d+)\s*ml\b/i.exec(nama);
  const r = db.prepare('INSERT INTO produk (nama, nama_norm, ukuran_ml, satuan, aktif) VALUES (?, ?, ?, ?, 1)').run(nama, normalTeks(nama), ml ? Number(ml[1]) : null, satuan);
  const baru = db.prepare('SELECT * FROM produk WHERE id = ?').get(r.lastInsertRowid);
  logPerubahan(db, { oleh, aksi: 'BUAT_PRODUK', tabel: 'produk', rec_id: baru.id, sebelum: null, sesudah: baru });
  return baru;
}

/** { toko } kalau pasti, { mirip: [nama] } kalau perlu ditanyakan, {} kalau toko baru. */
function cariToko(db, nama) {
  const m = cocokkanToko(db, nama);
  if (m.status === 'COCOK' && ['kode', 'alias', 'exact'].includes(m.metode)) return { toko: m.hasil };
  const sama = db.prepare('SELECT * FROM toko WHERE aktif = 1').all().filter((t) => rapat(t.nama) === rapat(nama));
  if (sama.length === 1) return { toko: sama[0] };
  return m.kandidat.length ? { mirip: m.kandidat.map((t) => t.nama) } : {};
}

/** Barang di surat jalan yang dimaksud: sama persis, atau satu-satunya yang memuat semua katanya. */
function cariDiItem(items, nama) {
  const kunci = kunciProduk(nama);
  const tepat = items.filter((it) => kunciProduk(it.produk) === kunci);
  if (tepat.length) return tepat.length === 1 ? tepat[0] : null;
  const kata = kunci.split(' ').filter(Boolean);
  const memuat = items.filter((it) => { const ada = kunciProduk(it.produk).split(' '); return kata.every((k) => ada.includes(k)); });
  return kata.length && memuat.length === 1 ? memuat[0] : null;
}

// ========== DRIVER ==========

const namaDriver = (d) => d.nama || d.nomor;
const daftarDriver = (db) => daftarPengguna(db, { peran: 'DRIVER' }).sort((a, b) => namaDriver(a).localeCompare(namaDriver(b)));

/** "2", "Danu", "driver danu aja ya" -> driver yang dimaksud dari pilihan yang ditampilkan. null kalau tidak pasti. */
function pilihDriver(teks, pilihan) {
  const inti = String(teks || '').toLowerCase().replace(/[.!,]/g, ' ').replace(/\b(?:driver(?:nya)?|sopir(?:nya)?|nomor|no|sama|pakai|pake|oleh|si|aja|saja|ya|dong|deh|ok|oke)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^\d{1,2}$/.test(inti)) return pilihan[Number(inti) - 1] || null;
  const cocok = pilihan.filter((d) => { const nama = String(d.nama || '').toLowerCase(); return inti && (nama === inti || nama.split(' ')[0] === inti); });
  return cocok.length === 1 ? cocok[0] : null;
}

// ========== PERIKSA ==========

const angka = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const sebut = (daftar) => (daftar.length > 6 ? `${daftar.slice(0, 5).join(', ')}, dan ${daftar.length - 5} lainnya` : daftar.join(', '));

const GRATIS = /\b(?:sampel|sample|tester|bonus|gratis)\b/i;
const BUKAN_KEMASAN = ['Botol', 'Pcs', 'Buah', 'Kg', 'Gram', 'Liter', 'Ton', 'Ons'];

/**
 * Satu baris PO. "5 karton isi 24 @13.000 per botol" dicatat 120 botol @13.000, supaya barang yang kurang atau pecah
 * tetap terhitung per botol; kartonnya cuma ikut dicetak. hargaUntuk terisi kalau tidak jelas harganya per botol atau per karton.
 */
function bacaItem(db, raw) {
  const tertulis = String(raw.produk || '').replace(/\s+/g, ' ').trim();
  const ongkir = adalahOngkir(tertulis);
  const produk = ongkir ? NAMA_ONGKIR : tertulis;
  const ketemu = produk ? cariProduk(db, produk) : null;
  // minuman tanpa satuan selalu dihitung per botol
  const satuanIsi = /\d\s*ml\b/i.test(produk) ? 'Botol' : null;
  const total = angka(raw.total) > 0 ? Math.round(raw.total) : null;
  const harga = angka(raw.harga) > 0 ? Math.round(raw.harga) : ongkir && !(angka(raw.qty) > 1) ? total : null;
  const qty = angka(raw.qty) ?? (ongkir ? 1 : null);
  const it = {
    nama: ketemu?.nama || produk, produk: ketemu, qty: qty === null ? null : bulatQty(qty), satuan: rapikanSatuan(raw.satuan) || (ongkir ? 'Resi' : satuanIsi), harga, total,
    gratis: raw.gratis === true || (GRATIS.test(produk) && !harga && !total),
  };
  const isi = angka(raw.isi_kemasan);
  if (!(isi > 1 && Number.isInteger(isi)) || !it.satuan || BUKAN_KEMASAN.includes(it.satuan) || !Number.isInteger(it.qty)) return it;
  // kalau totalnya tertulis, itu yang menentukan; total yang tidak pas tetap ditanyakan cekPo
  const selisih = (n) => Math.abs(hitungTotal(n, harga) - total);
  const perIsi = it.gratis || (harga && (total ? selisih(it.qty * isi) < selisih(it.qty) : raw.harga_per === 'ISI'));
  if (perIsi) return { ...it, qty: it.qty * isi, satuan: satuanIsi || 'Pcs', kemasan: it.satuan, isi_kemasan: isi };
  if (harga && !total && raw.harga_per !== 'KEMASAN') it.hargaUntuk = `per ${(satuanIsi || 'pcs').toLowerCase()} atau per ${it.satuan.toLowerCase()} isi ${isi}`;
  return it;
}

/** Isi PO yang siap dicatat, dan `kurang`: hal yang harus dijawab dulu supaya dokumennya tidak salah. */
function cekPo(db, po) {
  const kurang = [];
  const nama = String(po.toko || '').replace(/\s+/g, ' ').trim();
  const namaToko = nama ? rapikanToko(nama) || nama : null;
  const { toko = null, mirip } = namaToko ? cariToko(db, namaToko) : {};
  if (!namaToko) kurang.push('Ini untuk toko mana?');
  else if (mirip && !po.toko_baru) kurang.push(`Toko "${namaToko}" ini sama dengan ${mirip.join(' / ')} yang sudah tercatat, atau toko baru?`);

  const items = (po.item || []).map((raw) => bacaItem(db, raw)).filter((it) => it.nama);
  // bonus dari barang yang juga dibeli dicatat dengan nama sendiri, supaya jumlah yang diterima tidak tertukar
  for (const it of items.filter((x) => x.gratis && items.some((y) => !y.gratis && y.nama === x.nama))) Object.assign(it, { nama: `${it.nama} (gratis)`, produk: cariProduk(db, `${it.nama} (gratis)`) });
  if (!items.length) kurang.push('Barang apa saja yang dipesan, dan berapa jumlahnya?');

  const tanpaQty = items.filter((it) => !qtySah(it.qty, it.satuan || 'Kg'));
  const tanpaSatuan = items.filter((it) => !it.satuan);
  const tanpaHarga = items.filter((it) => !it.harga && !it.total && !it.gratis);
  if (tanpaQty.length) kurang.push(`Jumlah ${sebut(tanpaQty.map((it) => it.nama))} berapa?`);
  if (tanpaSatuan.length) kurang.push(`Satuan ${sebut(tanpaSatuan.map((it) => it.nama))} apa? (botol, karton, pack, kg, ...)`);
  if (tanpaHarga.length) kurang.push(`Harga satuan ${sebut(tanpaHarga.map((it) => it.nama))} berapa?`);
  for (const it of items) {
    if (it.gratis && (it.harga || it.total)) kurang.push(`${it.nama} tertulis gratis, tapi ada harganya ${rupiah(it.harga || it.total)}. Ditagih atau gratis?`);
    if (it.hargaUntuk) kurang.push(`Harga ${it.nama} ${rupiah(it.harga)} itu ${it.hargaUntuk}?`);
    if (it.gratis || !it.total || !(it.qty > 0)) continue;
    const per = it.satuan ? ` per ${it.satuan.toLowerCase()}` : '';
    if (!it.harga) kurang.push(`${it.nama}: di PO cuma ada total ${rupiah(it.total)}. Harga satuannya berapa? Kalau dibagi rata ${rupiah(it.total / it.qty)}${per}.`);
    // harga yang dibulatkan ke rupiah boleh selisih paling banyak 1 rupiah per satuan
    else if (Math.abs(hitungTotal(it.qty, it.harga) - it.total) > Math.max(1, it.qty)) kurang.push(`${it.nama}: ${tampilQty(it.qty)} × ${rupiah(it.harga)} = ${rupiah(hitungTotal(it.qty, it.harga))}, tapi totalnya tertulis ${rupiah(it.total)}. Harga satuan yang benar berapa?`);
  }

  const tanggal = po.tanggal_kirim ? parseTanggalIndo(po.tanggal_kirim) : null;
  if (po.tanggal_kirim && !tanggal) kurang.push(`Tanggal kirim "${po.tanggal_kirim}" tidak terbaca, maksudnya tanggal berapa?`);
  return { toko, namaToko: toko?.nama || namaToko, items, tanggal, kurang };
}

/** Yang tercatat di database: barang gratis berharga 0. */
const hargaCatat = (it) => (it.gratis ? 0 : it.harga);
const inti = (items) => items.map((it) => `${it.produk_id ?? it.produk?.id}|${it.qty}|${it.satuan}|${hargaCatat(it)}`).sort().join(';');

/** PO lain yang masih berjalan dan sepertinya sama dengan ini. */
function poKembar(db, lap, cek) {
  if (!cek.toko) return null;
  const lain = PO.daftarPesanan(db, { toko_id: cek.toko.id, status: HIDUP, limit: 20 }).filter((p) => p.id !== lap.pesanan_id);
  const noToko = String(lap.dok.po.no_po_toko || '').trim();
  const batas = Date.now() - 2 * 86400000;
  return lain.find((p) => (noToko && p.no_po_toko === noToko) || (Date.parse(`${p.created_at.replace(' ', 'T')}Z`) > batas && inti(p.items) === inti(cek.items))) || null;
}

/** { pg, item } atau { error } untuk model. */
function cekTerima(db, terima) {
  const pg = kirimLib.getPengiriman(db, terima.no_do, { statusKirim: 'DIKIRIM' });
  if (!pg) return { error: `Surat jalan "${terima.no_do}" tidak ada di sistem. Kalau kirimannya memang tanpa surat jalan dari bot (misalnya nota tulis tangan), kosongkan terima.` };
  if (pg.ambigu) return { error: `PO itu punya beberapa surat jalan: ${pg.kandidat.join(', ')}. Tanya yang mana.` };
  if (pg.status !== 'AKTIF') return { error: `${pg.no_sj} sudah dibatalkan.` };
  const item = [];
  for (const raw of terima.item || []) {
    const it = cariDiItem(pg.items, raw.produk);
    if (!it) return { error: `"${raw.produk}" tidak ada di ${pg.no_sj}. Isinya: ${pg.items.map((x) => x.produk).join(', ')}.` };
    const qty = angka(raw.qty);
    if (qty !== 0 && !qtySah(qty, it.satuan)) return { error: `Jumlah diterima ${it.produk} tidak masuk akal: ${raw.qty}.` };
    const kirim = it.qty_kirim ?? it.qty;
    item.push({ id: it.id, produk: it.produk, qty, kirim, alasan: qty > kirim ? 'LEBIH' : kirimLib.ALASAN_SELISIH[raw.alasan] ? raw.alasan : null, ket: String(raw.ket || '').trim() || null });
  }
  return { pg, item };
}

/** Yang perlu dijelaskan pengirim kalau jumlahnya beda. Tidak menahan laporan. */
function tanyaSelisih(item) {
  const sebutSelisih = (x) => `${x.produk} ${tampilQty(Math.abs(x.kirim - x.qty))}`;
  const tanpaAlasan = item.filter((x) => x.qty < x.kirim && !x.alasan && !x.ket);
  const lebih = item.filter((x) => x.qty > x.kirim);
  return [
    tanpaAlasan.length ? `Kenapa kurang ${sebut(tanpaAlasan.map(sebutSelisih))}? (pecah, ditolak toko, atau jumlahnya memang kurang)` : null,
    lebih.length ? `Yang diterima lebih dari surat jalan: ${sebut(lebih.map(sebutSelisih))}. Invoicenya ikut jumlah yang diterima, jadi pastikan benar.` : null,
  ].filter(Boolean);
}

const fotoLaporan = (lap) => lap.files.filter((f) => /^image\//.test(f.mimetype || ''));
const lihatHarga = (peran) => punyaPeran(peran, 'OPERATOR', 'KEUANGAN', 'SALES');
const HANYA_LIHAT_HARGA = ['daftar_tagihan', 'daftar_pembayaran'];
const bolehTool = (nama, peran) => bolehPakai(nama, peran) && (!HANYA_LIHAT_HARGA.includes(nama) || lihatHarga(peran));
const filePdf = (f) => ({ path: f, tipe: 'pdf', mimetype: 'application/pdf', nama_asli: path.basename(f) });

/** Bagian pratinjau yang dihitung sistem, supaya yang disetujui pengirim sama persis dengan yang dicatat. */
function bagianPratinjau(db, lap, peran = []) {
  if (lap.jenis === 'PO' && lap.dok?.po) {
    const cek = cekPo(db, lap.dok.po);
    const baris = cek.items.map((it, i) => {
      const jumlah = it.qty > 0 && it.satuan ? tulisJumlah(it) : `${it.qty > 0 ? tampilQty(it.qty) : '?'} ${it.satuan || '(satuan?)'}`;
      if (it.gratis) return `${i + 1}. ${it.nama}: ${jumlah}, gratis`;
      return `${i + 1}. ${it.nama}: ${jumlah} × ${it.harga ? rupiah(it.harga) : '?'}${it.harga && it.qty > 0 ? ` = ${rupiah(hitungTotal(it.qty, it.harga))}` : ''}`;
    });
    const lengkap = cek.items.length && cek.items.every((it) => (it.harga || it.gratis) && it.qty > 0);
    const driver = kirimLib.cariDriver(db, lap.dok.po.driver);
    const rincian = [
      '*Untuk surat jalan & invoice*',
      cek.namaToko ? `Toko: ${cek.namaToko}${cek.toko ? '' : ' (baru)'}` : null,
      lap.dok.po.driver ? `Driver: ${driver.ok ? namaDriver(driver.driver) : lap.dok.po.driver}` : null,
      ...baris,
      lengkap ? `*Total: ${rupiah(cek.items.reduce((a, it) => a + hitungTotal(it.qty, hargaCatat(it)), 0))}*` : null,
      cek.kurang.length ? '_Baru bisa dicatat setelah yang di bawah ini dijawab._' : null,
    ].filter(Boolean).join('\n');
    const kembar = poKembar(db, lap, cek);
    return { rincian, peringatan: [...cek.kurang, ...(kembar ? [`Mirip PO ${kembar.no_po} (${kembar.toko_nama}) yang sudah tercatat. Pastikan ini bukan PO yang sama.`] : []), ...(driver.ok ? [] : [`Driver "${lap.dok.po.driver}" belum bisa kupastikan. Nanti kutanya lagi saat membuat surat jalannya.`])], menahan: cek.kurang.length > 0 };
  }
  if (lap.jenis === 'PENGIRIMAN' && lap.dok?.terima) {
    const { pg, item, error } = cekTerima(db, lap.dok.terima);
    if (error || pg.status_kirim === 'DITERIMA') return null;
    const beda = new Map(item.map((x) => [x.id, x]));
    const baris = pg.items.map((it, i) => {
      const kirim = it.qty_kirim ?? it.qty;
      const x = beda.get(it.id);
      const alasan = x?.qty < kirim ? [x.alasan && !(x.alasan === 'LAINNYA' && x.ket) ? kirimLib.ALASAN_SELISIH[x.alasan] : null, x.ket] : [];
      return `${i + 1}. ${it.produk}: ${tampilQty(x?.qty ?? kirim)} ${it.satuan}${!x || x.qty === kirim ? '' : ` (${[`dikirim ${tampilQty(kirim)}`, ...alasan].filter(Boolean).join(', ')})`}`;
    });
    const tanpaFoto = !fotoLaporan(lap).length && !punyaPeran(peran, 'OPERATOR');
    return {
      rincian: [`*Diterima toko, untuk invoice*`, `${pg.no_sj} · ${pg.toko_nama}`, ...baris].join('\n'),
      peringatan: [...tanyaSelisih(item), ...(tanpaFoto ? ['Foto surat jalan yang sudah ditandatangani belum ada, jadi invoicenya belum bisa terbit. Kirim fotonya sekalian ya.'] : [])],
      menahan: false,
    };
  }
  return null;
}

// ========== PENCATAT ==========

function buatDokumen({ db, wa, riwayat }) {
  /** Kabar dari bot ke orang lain, diingat di riwayatnya supaya jawabannya nyambung. */
  async function kirimKeNomor(nomor, isi, catatan) {
    const n = normalNomor(nomor);
    if (!n) return null;
    try {
      const r = await wa.kirimPribadi(n, isi);
      riwayat?.simpan(`lap:${n}`, 'assistant', catatan || isi);
      await new Promise((ok) => setTimeout(ok, JEDA_MS));
      return { nomor: n, jid: jidDariNomor(n), pesanId: r?.key?.id || null };
    } catch (err) {
      console.error(`❌ Kabar dokumen ke ${n} gagal:`, err.message);
      return null;
    }
  }
  const notif = {
    kirimKeNomor: (nomor, teks) => kirimKeNomor(nomor, teks),
    async kirimKePeran(_db, peran, teks, { kecuali = [] } = {}) {
      const lewati = new Set(kecuali.map(normalNomor));
      const tujuan = new Set([].concat(peran).flatMap((p) => nomorDenganPeran(db, p)).filter((n) => !lewati.has(n)));
      const hasil = [];
      for (const n of tujuan) hasil.push(await kirimKeNomor(n, teks));
      return hasil.filter(Boolean);
    },
    kirimFileKeNomor: (nomor, f) => (f ? kirimKeNomor(nomor, wa.muatanFile(filePdf(f)), `[File ${path.basename(f)} terkirim]`) : null),
  };
  const batch = buatBatch({ db, wa, kirimKeNomor });
  /** pelaku: { nomor, nama, peran } */
  const ctxErp = (pelaku, tambahan = {}) => ({ peran: pelaku.peran, pengirimJid: jidDariNomor(pelaku.nomor), pengirimNama: pelaku.nama, semuaInvoice: true, ...tambahan });
  const bayar = buatBayar({ db, kirimKeNomor, cariToko: (nama) => cariToko(db, rapikanToko(nama) || nama), ctxErp });
  // Sheet data bot diisi dari laporannya (catat-sheets.js), jadi pencatatan sheet ERP lama dan hitungan stok tidak dipakai
  const diam = () => {};
  const eks = buatEksekutorErp({ db, notif, tanpaStok: true, onErpWrite: diam, onPesananBerubah: diam, onTagihanBerubah: diam, onKonsinyasiBerubah: diam });

  const sebagaiOperator = (pelaku) => ({ ...pelaku, peran: [...new Set([...pelaku.peran, 'OPERATOR'])] });
  const pilihan = new Map(); // id pesan yang menampilkan pilihan driver -> { args, drivers }; hilang saat restart, model yang meneruskan
  /** kartu: [{ jenis, id }] invoice atau pembayaran yang dibahas pesan itu, supaya "kwitansi" sesudahnya jelas untuk yang mana. */
  const ingat = (jid, pesanId, { pesananIds = [], tanya, kartu = [] }) => {
    for (const id of new Set(pesananIds)) PO.catatPesanPesanan(db, id, jid, [pesanId]);
    kartuLib.catatKartu(db, jid, pesanId, kartu);
    if (tanya && pesanId) pilihan.set(pesanId, tanya);
  };

  /** Driver yang sudah pasti: disebut di PO-nya, atau memang cuma ada satu. */
  function driverPasti(p, drivers) {
    const disebut = laporanPo(p.id)?.dok?.po?.driver;
    const r = disebut ? kirimLib.cariDriver(db, disebut) : null;
    return (r?.ok && r.driver) || (drivers.length === 1 ? drivers[0] : null);
  }

  /** Langkah sesudah PO dikonfirmasi: surat jalan baru dibuat kalau drivernya jelas. args: isi buat_do yang sudah diketahui. */
  function ajakanSj(p, args = {}) {
    const drivers = daftarDriver(db);
    if (!drivers.length) return { teks: '🚚 Belum ada driver terdaftar, jadi surat jalannya belum bisa dibuat. Daftarkan dulu, contoh: "daftarkan 0812xxxxxxx Budi sebagai driver".' };
    const pasti = driverPasti(p, drivers);
    if (pasti) return { teks: `Driver: *${namaDriver(pasti)}*. Balas *surat jalan* kalau mau langsung dibuatkan.` };
    return { teks: `🚚 *Siapa yang antar?* Balas angka atau namanya, surat jalannya langsung kubuatkan.\n${drivers.map((d, i) => `${i + 1}. ${namaDriver(d)}`).join('\n')}`, tanya: { args: { ...args, no_po: p.no_po }, drivers } };
  }

  async function kabariPo(tujuan, teks, p, kecuali = []) {
    const hasil = tujuan === 'OPERATOR' ? await notif.kirimKePeran(db, 'OPERATOR', teks, { kecuali }) : [await notif.kirimKeNomor(tujuan, teks)].filter(Boolean);
    for (const r of hasil) ingat(r.jid, r.pesanId, { pesananIds: [p.id] });
    return hasil;
  }

  /** Toko dan barang yang belum ada dibuatkan. Dipanggil di dalam transaksi. */
  function siapkanMaster(cek, po, oleh) {
    const baru = [];
    let { toko } = cek;
    if (!toko) {
      const lama = db.prepare('SELECT id FROM toko WHERE nama_norm = ?').get(normalTeks(cek.namaToko)); // pernah dinonaktifkan
      if (lama) db.prepare('UPDATE toko SET aktif = 1 WHERE id = ?').run(lama.id);
      toko = lama ? getTokoById(db, lama.id) : buatTokoBaru(db, { nama: cek.namaToko, alamat: po.alamat || null }, { oleh });
      baru.push(`toko ${toko.nama}`);
    }
    if (!toko.kode || (po.alamat && !toko.alamat)) toko = lengkapiToko(db, toko.id, { ...(toko.kode ? {} : { kode: require('../erp/master').usulKodeToko(db, toko.nama) }), ...(po.alamat && !toko.alamat ? { alamat: po.alamat } : {}) }, { oleh }).toko;
    const items = cek.items.map((it) => {
      let produk = it.produk || cariProduk(db, it.nama); // barang baru yang ditulis dua kali cukup dibuat sekali
      if (!produk) {
        produk = buatProduk(db, it.nama, it.satuan, oleh);
        baru.push(produk.nama);
      } else if (!produk.aktif) db.prepare('UPDATE produk SET aktif = 1 WHERE id = ?').run(produk.id);
      return { produk_id: produk.id, produk: produk.nama, qty: it.qty, satuan: it.satuan, harga: hargaCatat(it), gratis: it.gratis, kemasan: it.kemasan, isi_kemasan: it.isi_kemasan };
    });
    return { toko, items, baru };
  }

  const kartuUntukOperator = (p, judul, lap, { baru = [], perubahan } = {}) =>
    PO.formatKartuPesanan(p, { judul, perubahan, petunjuk: [baru.length ? `🆕 Baru di daftar: ${sebut(baru)}` : null, `Laporan: ${lapLib.formatId(lap.id)}`, PO.PETUNJUK_APPROVAL].filter(Boolean).join('\n') });

  async function catatPo(lap, pelaku, hasil) {
    const { po } = lap.dok;
    const cek = cekPo(db, po);
    const ada = lap.pesanan_id ? PO.getPesanan(db, lap.pesanan_id) : null;
    const hidup = ada && HIDUP.includes(ada.status) ? ada : null;
    if (cek.kurang.length) {
      hasil.kabar.push(`⚠️ ${hidup ? `PO ${hidup.no_po} belum ikut berubah` : 'PO ini belum bisa dibuatkan surat jalan dan invoice'}, masih ada yang perlu dijawab:\n${cek.kurang.map((x) => `• ${x}`).join('\n')}\nBalas di sini ya, nanti kubetulkan.`);
      return;
    }
    if (hidup) return ubahPo(lap, hidup, cek, pelaku, hasil);

    let baru;
    const { pesanan: p, otomatis } = db.transaction(() => {
      const m = siapkanMaster(cek, po, pelaku.nama);
      baru = m.baru;
      return PO.simpanPesanan(
        db,
        { toko_id: m.toko.id, tanggal: cek.tanggal || hariIniWIB(), gudang: getGudangDefault(), items: m.items, no_po_toko: String(po.no_po_toko || '').trim() || null, catatan: po.catatan || null, sales_nomor: lap.pengirim_nomor, sales_nama: lapLib.namaPengirim(db, lap) },
        ctxErp(pelaku),
        { sesudah: (id) => db.prepare('UPDATE laporan SET pesanan_id = ? WHERE id = ?').run(id, lap.id) },
      );
    })();
    hasil.pesananIds.push(p.id);
    if (otomatis) {
      const a = ajakanSj(p);
      hasil.kabar.push(`📋 PO *${p.no_po}* tercatat, total ${rupiah(p.subtotal)}.\n${a.teks}`);
      hasil.tanya = a.tanya;
      return;
    }
    const sampai = await kabariPo('OPERATOR', kartuUntukOperator(p, `🆕 *PO dari ${pelaku.nama}*`, lap, { baru }), p, [pelaku.nomor]);
    hasil.kabar.push(sampai.length ? `📋 PO *${p.no_po}* tercatat dan operator sudah kukabari.` : `📋 PO *${p.no_po}* tercatat, tapi belum ada operator yang bisa kukabari.`);
  }

  /** Koreksi laporan PO diterapkan ke PO-nya. */
  async function ubahPo(lap, lama, cek, pelaku, hasil) {
    const { po } = lap.dok;
    const operator = punyaPeran(pelaku.peran, 'OPERATOR');
    if ([STATUS.DIKIRIM, STATUS.SELESAI].includes(lama.status)) {
      if (cek.toko?.id !== lama.toko_id || inti(cek.items) !== inti(lama.items)) hasil.kabar.push(`⚠️ PO ${lama.no_po} sudah punya surat jalan, jadi isinya di sistem tidak ikut berubah. ${operator ? 'Batalkan surat jalannya dulu kalau memang harus diubah.' : 'Minta operator membatalkan surat jalannya dulu kalau memang harus diubah.'}`);
      return;
    }
    const r = db.transaction(() => {
      const { toko, items } = siapkanMaster(cek, po, pelaku.nama);
      const h = PO.ubahPesanan(db, lama.id, { item: items, toko_id: toko.id, ...(cek.tanggal ? { tanggal_kirim: cek.tanggal } : {}), no_po_toko: String(po.no_po_toko || '').trim() || null, catatan: po.catatan || null }, ctxErp(sebagaiOperator(pelaku)));
      if (h.ok && !operator && lama.status === STATUS.DISETUJUI) h.pesanan = PO.mintaKonfirmasiUlang(db, lama.id, ctxErp(pelaku));
      if ((h.ok || h.sama) && operator && lama.status === STATUS.MENUNGGU_APPROVAL) h.pesanan = PO.setujuiPesanan(db, lama.id, ctxErp(pelaku)).pesanan;
      return h;
    })();
    if (!r.ok && !r.sama) {
      hasil.kabar.push(`⚠️ PO ${lama.no_po} belum ikut berubah: ${r.pesan}`);
      return;
    }
    if (r.sama && r.pesanan.status === lama.status) return;
    const p = r.pesanan;
    hasil.pesananIds.push(p.id);
    if (operator) {
      const a = ajakanSj(p);
      hasil.kabar.push(`📋 PO *${p.no_po}* sudah ikut berubah, total ${rupiah(p.subtotal)}.\n${a.teks}`);
      hasil.tanya = a.tanya;
      if (p.sales_nomor && p.sales_nomor !== pelaku.nomor) await kabariPo(p.sales_nomor, PO.formatKartuPesanan(p, { judul: `✅ *PO kamu dibetulkan dan dikonfirmasi* ${pelaku.nama}`, perubahan: r.perubahan }), p);
      return;
    }
    await kabariPo('OPERATOR', kartuUntukOperator(p, `✏️ *PO diubah ${pelaku.nama}*`, lap, { perubahan: r.perubahan }), p, [pelaku.nomor]);
    hasil.kabar.push(`📋 PO *${p.no_po}* sudah ikut berubah dan operator sudah kukabari.`);
  }

  async function catatTerima(lap, pelaku, hasil) {
    const { pg, item, error } = cekTerima(db, lap.dok.terima);
    if (error) {
      hasil.kabar.push(`⚠️ Invoice belum terbit: ${error}`);
      return;
    }
    if (pg.status_kirim === 'DITERIMA') {
      const beda = new Map(item.map((x) => [x.id, x]));
      const sama = pg.items.every((it) => (beda.get(it.id)?.qty ?? it.qty_kirim ?? it.qty) === it.qty);
      // alasannya boleh menyusul, jumlahnya tidak
      const baru = sama ? item.filter((x) => { const it = pg.items.find((y) => y.id === x.id); return x.qty < x.kirim && (x.alasan || x.ket) && (x.alasan !== it.alasan_selisih || x.ket !== it.ket_selisih); }) : [];
      for (const x of baru) db.prepare('UPDATE pengiriman_item SET alasan_selisih = ?, ket_selisih = ? WHERE id = ?').run(x.alasan, x.ket, x.id);
      if (baru.length) hasil.kabar.push(`📦 Alasan selisih ${pg.no_sj} sudah dicatat.`);
      if (!sama) hasil.kabar.push(`⚠️ ${pg.no_sj} sudah dilaporkan diterima${pg.invoice ? ` dan invoice ${pg.invoice.no_inv} sudah terbit` : ''} dengan jumlah sebelumnya, jadi tidak ikut berubah. Kalau jumlahnya salah, minta operator membatalkan surat jalannya lalu dibuat ulang.`);
      return;
    }
    const bolehHarga = lihatHarga(pelaku.peran);
    // PO sering dikirim operator, jadi sales mana pun boleh melaporkan penerimaannya; buktinya foto surat jalan
    const pelapor = punyaPeran(pelaku.peran, 'SALES') ? { ...pelaku, peran: [...pelaku.peran, 'DRIVER'] } : pelaku;
    const r = await eks.lapor_terima(
      { no_do: pg.no_sj, item: item.map(({ produk, qty, alasan, ket }) => ({ produk, qty, alasan, ket })), penerima: lap.dok.terima.penerima },
      ctxErp(pelapor, { lampiran: fotoLaporan(lap).map((f) => ({ path: f.path, mimetype: f.mimetype, tipe: 'gambar' })), kirimFile: async (f) => { if (bolehHarga) hasil.files.push(filePdf(f)); } }),
    );
    if (!r.ok) {
      hasil.kabar.push(`⚠️ Invoice belum terbit: ${r.pesan}`);
      return;
    }
    if (r.pesanan) hasil.pesananIds.push(r.pesanan.id);
    const keuangan = nomorDenganPeran(db, 'KEUANGAN').filter((n) => n !== pelaku.nomor);
    if (r.pdf_inv && !keuangan.length) for (const n of nomorDenganPeran(db, 'OPERATOR').filter((x) => x !== pelaku.nomor)) await notif.kirimFileKeNomor(n, r.pdf_inv);
    const baris = [r.invoice ? `🧾 Invoice *${r.invoice.no_inv}* terbit${bolehHarga ? `, total ${rupiah(r.invoice.subtotal)}, jatuh tempo ${tglDMY(r.invoice.jatuh_tempo)}` : ''}${keuangan.length ? ', keuangan sudah kukabari' : ''}.` : `📦 ${pg.no_sj} dicatat, tapi ${r.gratis ? 'semua barangnya gratis' : 'tidak ada barang yang diterima'}, jadi tidak ada invoice.`];
    if (r.selisih.length) baris.push(`${kirimLib.kalimatSelisih(r.selisih)}.`);
    if (r.invoice) hasil.kartu = [{ jenis: kartuLib.JENIS.INVOICE, id: r.invoice.id }];
    if (r.invoice && bolehHarga) baris.push('Balas *kwitansi* kalau perlu kwitansinya.');
    if (r.invoice && !r.pdf_inv) baris.push(`⚠️ PDF-nya gagal dibuat, coba minta "kirim ulang ${r.invoice.no_inv}" sebentar lagi.`);
    hasil.kabar.push(baris.join('\n'));
  }

  /** Dipanggil setelah laporan terkirim. Laporannya sudah sampai di grup, jadi masalah di sini cukup dikabarkan ke pengirim. */
  async function setelahKirim(lap, pelaku) {
    const hasil = { kabar: [], files: [], pesananIds: [] };
    try {
      if (lap.jenis === 'PO' && lap.dok?.po) await catatPo(lap, pelaku, hasil);
      else if (lap.jenis === 'PENGIRIMAN' && lap.dok?.terima) await catatTerima(lap, pelaku, hasil);
      else if (lap.dok?.batch) await batch.setelahKirim(lap, pelaku, hasil);
      else if (lap.dok?.bayar) await bayar.setelahKirim(lap, pelaku, hasil);
    } catch (err) {
      console.error(`❌ Catat dokumen dari ${lapLib.formatId(lap.id)} gagal:`, err);
      hasil.kabar.push(`⚠️ Laporannya sudah sampai, tapi ${lap.jenis === 'PO' ? 'PO-nya gagal dicatat untuk surat jalan' : lap.dok?.batch ? 'datanya gagal dicatat' : lap.dok?.bayar ? 'pembayarannya gagal dicatat' : 'invoicenya gagal dibuat'} karena kendala teknis. Kabari operator ya.`);
    }
    return hasil;
  }

  /** Laporan ditarik dari grup: PO-nya ikut batal selama belum ada surat jalan. Mengembalikan kabar atau null. */
  async function setelahTarik(lap, pelaku) {
    if (lap.dok?.batch) return batch.setelahTarik(lap);
    if (lap.dok?.bayar) return bayar.setelahTarik(lap, pelaku);
    if (lap.jenis === 'PENGIRIMAN' && lap.dok?.terima) {
      const { pg } = cekTerima(db, lap.dok.terima);
      return pg?.invoice ? `⚠️ Invoice ${pg.invoice.no_inv} tetap ada. Kalau memang salah, operator bisa membatalkan surat jalan ${pg.no_sj}.` : null;
    }
    const p = lap.pesanan_id ? PO.getPesanan(db, lap.pesanan_id) : null;
    if (!p || !HIDUP.includes(p.status)) return null;
    if ([STATUS.DIKIRIM, STATUS.SELESAI].includes(p.status)) return `⚠️ PO ${p.no_po} sudah punya surat jalan, jadi belum dibatalkan. Operator perlu membatalkan surat jalannya dulu.`;
    const r = await eks.batalkan_pesanan({ no_po: p.no_po, alasan: 'laporannya ditarik' }, ctxErp(sebagaiOperator(pelaku)));
    return r.ok ? `🚫 PO ${p.no_po} ikut dibatalkan.` : `⚠️ PO ${p.no_po} belum dibatalkan: ${r.pesan}`;
  }

  // ========== AKSI ==========

  /** Surat jalan tidak dibuat tanpa driver. Mengembalikan hasil berisi pilihan driver, atau { args } yang sudah lengkap. */
  async function pastikanDriver(args, pelaku) {
    const p = PO.getPesanan(db, args.no_po);
    const menunggu = p?.status === STATUS.MENUNGGU_APPROVAL && punyaPeran(pelaku.peran, 'OPERATOR');
    if (!p || !(menunggu || p.status === STATUS.DISETUJUI || (p.status === STATUS.DIKIRIM && p.ada_sisa && !p.sisa_ditutup))) return { args }; // alasannya dari buat_do
    const cari = kirimLib.cariDriver(db, args.driver);
    if (cari.ok && cari.driver) return { args };
    const { driver, ...lain } = args;
    const pasti = driver ? null : driverPasti(p, daftarDriver(db));
    if (pasti) return { args: { ...lain, driver: pasti.nomor } };
    const h = menunggu ? await jalankanAksi('setujui_pesanan', { no_po: p.no_po }, pelaku) : { r: { ok: true, pesanan: p }, kabar: [ajakanSj(p).teks], files: [], pesananIds: [p.id], tanya: ajakanSj(p).tanya };
    if (h.tanya) h.tanya.args = { ...lain, no_po: p.no_po };
    if (driver) h.kabar.unshift(cari.pesan.split(' Driver terdaftar:')[0]);
    return { hasil: h };
  }

  async function jalankanAksi(nama, args, pelaku, lampiran = []) {
    if (nama === 'konfirmasi_pembayaran') return bayar.proses(args, pelaku);
    if (HANYA_LIHAT_HARGA.includes(nama) && !bolehTool(nama, pelaku.peran)) return { r: { ok: false, pesan: 'Tagihan dan pembayaran cuma untuk sales, keuangan, dan operator.' }, kabar: [], files: [], pesananIds: [] };
    if (nama === 'buat_do') {
      const d = await pastikanDriver(args, pelaku);
      if (d.hasil) return d.hasil;
      args = d.args;
    }
    const files = [];
    const r = await eks[nama](args, ctxErp(pelaku, { lampiran, kirimFile: async (f) => files.push(f) }));
    const hasil = { r, kabar: [], pesananIds: [r.pesanan?.id].filter(Boolean), files: files.filter((f) => f !== r.pdf_inv || lihatHarga(pelaku.peran)).map(filePdf) };
    if (r.ok === false) return hasil;
    const catatan = [];
    let utama = r.kartu || (r.hasil ? null : r.pesan);
    if (nama === 'setujui_pesanan') {
      utama = `✅ PO *${r.pesanan.no_po}* (${r.pesanan.toko_nama}) dikonfirmasi, total ${rupiah(r.pesanan.subtotal)}.`; // isinya baru saja dia baca di kartunya
      const a = ajakanSj(r.pesanan);
      hasil.tanya = a.tanya;
      catatan.push(a.teks);
      const lain = PO.daftarPesanan(db, { status: STATUS.MENUNGGU_APPROVAL });
      if (lain.length) catatan.push(`Masih menunggu konfirmasi: ${sebut(lain.map((p) => `${p.no_po} (${p.toko_nama})`))}.`);
    }
    if (nama === 'tolak_pesanan') {
      const lap = laporanPo(r.pesanan.id);
      if (lap?.dikirim_at) catatan.push(`Laporannya masih ada di grup. Bilang "tarik ${lapLib.formatId(lap.id)}" kalau mau dihapus.`);
    }
    if (nama === 'buat_do' && !r.alamat) catatan.push(`Alamat ${r.pesanan.toko_nama} belum ada, jadi kosong di surat jalannya. Kirim alamatnya kalau mau dicantumkan.`);
    if (r.peringatan) catatan.push(`⚠️ ${r.peringatan}`);
    if (nama === 'lengkapi_master_toko' && r.toko) {
      // PDF yang sudah jadi memuat data lama; dibuat ulang saat diminta lagi
      db.prepare("UPDATE pengiriman SET pdf_sj = NULL, pdf_inv = NULL WHERE toko_id = ? AND status = 'AKTIF'").run(r.toko.id);
      db.prepare("UPDATE invoice SET pdf = NULL WHERE toko_id = ? AND status = 'TERBIT'").run(r.toko.id);
    }
    if (nama === 'lengkapi_master_toko' && r.toko && !utama) {
      const isi = [args.alamat ? `alamat ${r.toko.alamat}` : null, args.kode ? `kode ${r.toko.kode}` : null, args.jenis ? `jenis ${r.toko.jenis}` : null].filter(Boolean).join(', ');
      utama = `🏪 *${r.toko.nama}*: ${isi || 'data toko'} sudah dicatat.`;
      const jalan = kirimLib.daftarPengiriman(db, { status_kirim: 'DIKIRIM', limit: 50 }).filter((pg) => pg.toko_id === r.toko.id);
      if (jalan.length) catatan.push(`Mau surat jalannya ikut diperbarui? Bilang "kirim ulang ${jalan.map((pg) => pg.no_sj).join(', ')}".`);
    }
    if (utama) hasil.kabar.push([utama, ...catatan].join('\n'));
    return hasil;
  }

  /** "ok", "surat jalan", "kwitansi", atau pilihan driver yang jelas menunjuk satu kartu PO, invoice, atau pembayaran. null kalau bukan itu maksudnya. */
  async function cepat({ teks, setuju, pesanId, pelaku }) {
    const tanya = pilihan.get(pesanId);
    const dipilih = tanya && bolehPakai('buat_do', pelaku.peran) ? pilihDriver(teks, tanya.drivers) : null;
    if (dipilih) return jalankanAksi('buat_do', { ...tanya.args, driver: dipilih.nomor }, pelaku);
    if (KWITANSI.test(teks) && bolehPakai('buat_kwitansi', pelaku.peran)) {
      const no = bayar.invoiceDariPesan(pesanId);
      return no.length ? jalankanAksi('buat_kwitansi', { no_inv: no }, pelaku) : null;
    }
    const terima = setuju ? await bayar.terimaCepat(pesanId, pelaku) : null;
    if (terima) return terima;
    const [p, lain] = PO.cariPesananByPesan(db, [pesanId]);
    if (!p || lain) return null;
    const menunggu = p.status === STATUS.MENUNGGU_APPROVAL;
    const operator = punyaPeran(pelaku.peran, 'OPERATOR');
    if (SURAT_JALAN.test(teks) && bolehPakai('buat_do', pelaku.peran) && ((menunggu && operator) || p.status === STATUS.DISETUJUI)) return jalankanAksi('buat_do', { no_po: p.no_po }, pelaku);
    return setuju && menunggu && operator ? jalankanAksi('setujui_pesanan', { no_po: p.no_po }, pelaku) : null;
  }

  /** "ok" di grup di bawah laporan PO (dari operator) atau pembayaran (dari keuangan). true kalau tertangani. */
  async function setujuiDariGrup(lap, pelaku) {
    if (lap.dok?.bayar) return bayar.terimaDariGrup(lap, pelaku);
    const p = lap.pesanan_id ? PO.getPesanan(db, lap.pesanan_id) : null;
    if (p?.status !== STATUS.MENUNGGU_APPROVAL || !punyaPeran(pelaku.peran, 'OPERATOR')) return false;
    return (await jalankanAksi('setujui_pesanan', { no_po: p.no_po }, pelaku)).r.ok;
  }

  const tools = (peran) => [...batch.tools(peran), ...TOOLS_ERP.filter((t) => NAMA_TOOL.includes(t.function.name) && bolehTool(t.function.name, peran)).map((t) => {
    if (t.function.name !== 'buat_do') return t;
    const salin = structuredClone(t);
    salin.function.parameters.properties.driver.description = 'Nama driver. Kosongkan kalau tidak disebut: sistem yang menampilkan pilihannya, dan surat jalan baru dibuat setelah dipilih.';
    return salin;
  })];

  /** Eksekutor tool untuk satu giliran agent; kabar dan filenya ditampilkan otomatis. */
  function eksekutor(ctx) {
    return { info_batch: (args) => batch.info(args, ctx.peran), ...Object.fromEntries(NAMA_TOOL.map((nama) => [nama, async (args) => {
      const salinan = ctx.konten.lampiran.map((l) => ({ ...l }));
      const h = await jalankanAksi(nama, args, { ...ctx.pengirim, peran: ctx.peran }, salinan);
      salinan.forEach((l, i) => { if (l.dipakai) ctx.konten.lampiran[i].ikut = true; }); // sudah disalin sebagai bukti, tidak perlu ditawarkan jadi laporan
      ctx.kabar.push(...h.kabar);
      ctx.fileDiminta.push(...h.files);
      ctx.pesananTerkait.push(...h.pesananIds);
      ctx.kartuTerkait.push(...(h.kartu || []));
      if (h.tanya) {
        ctx.tanyaDriver = h.tanya;
        if (nama === 'buat_do') return { ok: true, pesan: 'Surat jalan BELUM dibuat. Pilihan drivernya sudah ditampilkan otomatis, jangan ditulis ulang.' };
      }
      if (h.kabar.length) return { ok: true, pesan: 'Kabarnya sudah ditampilkan otomatis, jangan ditulis ulang.' };
      if (nama === 'kirim_ulang_dokumen' && h.r.ok) return { ok: true, pesan: h.files.length ? 'File dikirim otomatis setelah balasanmu.' : 'Tidak ada file yang bisa dikirim ke orang ini.' };
      return h.r;
    }])) };
  }

  // ========== KONTEKS UNTUK MODEL ==========

  const laporanPo = (pesananId) => {
    const row = db.prepare('SELECT id FROM laporan WHERE pesanan_id = ? ORDER BY id DESC LIMIT 1').get(pesananId);
    return row ? lapLib.getLaporan(db, row.id) : null;
  };

  function blokKonteks(ctx) {
    const bagian = [];
    const dibalas = PO.cariPesananByPesan(db, [ctx.pesanDikutip]);
    for (const p of dibalas) {
      const lap = laporanPo(p.id);
      bagian.push(`PESAN INI MEMBALAS KARTU PO:\n${PO.formatKartuPesanan(p)}${lap ? `\nLaporannya ${lapLib.formatId(lap.id)}. Isi:\n${lap.isi}\npo: ${JSON.stringify(lap.dok?.po || null)}` : ''}`);
    }
    if (punyaPeran(ctx.peran, 'OPERATOR')) {
      const tunggu = PO.daftarPesanan(db, { status: STATUS.MENUNGGU_APPROVAL, limit: 10 });
      if (tunggu.length) bagian.push(`PO YANG MENUNGGU KONFIRMASI OPERATOR:\n${tunggu.map((p) => { const lap = laporanPo(p.id); return `${PO.barisPesanan(p)}${lap ? ` · ${lapLib.formatId(lap.id)}` : ''}`; }).join('\n')}`);
    }
    if (punyaPeran(ctx.peran, 'OPERATOR', 'DRIVER', 'SALES')) {
      const jalan = kirimLib.daftarPengiriman(db, { status_kirim: 'DIKIRIM', limit: 20 });
      if (jalan.length) bagian.push(`SURAT JALAN YANG MASIH DI JALAN:\n${jalan.map((pg) => `${pg.no_sj} · ${pg.toko_nama} · ${tglDMY(pg.tanggal)} · ${pg.items.map((it) => `${it.produk} ${tulisJumlah(it)}`).join(', ')}`).join('\n')}`);
    }
    bagian.push(...[batch.konteks(ctx.peran), bayar.konteks(ctx.peran, ctx.pesanDikutip)].filter(Boolean));
    return bagian.length ? `\n\n${bagian.join('\n\n')}` : '';
  }

  const daftarToko = () => db.prepare('SELECT nama FROM toko WHERE aktif = 1 ORDER BY id DESC LIMIT 80').all().map((t) => t.nama);

  return { setelahKirim, setelahTarik, cepat, bisaDriver: (pesanId, teks) => pilihan.has(pesanId) && !!pilihDriver(teks, pilihan.get(pesanId).drivers), setujuiDariGrup, tools, eksekutor, blokKonteks, daftarToko, ingat, batch, bayar, untukGrup: batch.untukGrup, bagianPratinjau: (lap, peran) => (lap.dok?.batch ? batch.bagianPratinjau(lap) : lap.dok?.bayar ? bayar.bagianPratinjau(lap, peran) : bagianPratinjau(db, lap, peran)), cekTerima: (t) => cekTerima(db, t) };
}

module.exports = { pilihDriver, buatDokumen, DATA_PO, DATA_TERIMA, SURAT_JALAN, cekPo, kunciProduk };
