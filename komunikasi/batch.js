// Bahan baku sampai produksi di mode komunikasi. Orang mengirim laporan PRODUKSI seperti biasa, dan datanya (dok.batch) mencatat
// pembelian -> diterima produksi -> mulai -> selesai. Nomor batch, lama produksi, hasil per kg, dan expired dihitung sistem.
// Harga beli dan foto nota tidak pernah masuk grup: hanya operator, keuangan, purchasing, dan pengirimnya sendiri yang melihat.

const lapLib = require('./laporan');
const T = require('./tugas');
const B = require('../erp/batch');
const { punyaPeran, nomorDenganPeran } = require('../erp/pengguna');
const { rapikanSatuan, qtySah, bulatQty, tampilQty, hitungTotal } = require('../erp/satuan');
const { rupiah: angkaRupiah, geserHari } = require('../utils');

const AKSI = {
  BELI: { peran: ['PURCHASING', 'PRODUKSI', 'OPERATOR', 'KEUANGAN'], label: 'pembelian' },
  TERIMA: { peran: ['PRODUKSI', 'OPERATOR'], label: 'penerimaan bahan' },
  MULAI: { peran: ['PRODUKSI', 'OPERATOR'], label: 'mulai produksi' },
  SELESAI: { peran: ['PRODUKSI', 'OPERATOR'], label: 'hasil produksi' },
};
const LIHAT_HARGA = ['OPERATOR', 'KEUANGAN', 'PURCHASING'];
const LIHAT_BATCH = ['OPERATOR', 'KEUANGAN', 'PURCHASING', 'PRODUKSI'];
const KEMASAN = /\b(?:botol|label|stiker|sticker|kardus|karton|dus|tutup|segel|plastik|kemasan|lakban|pouch|cup)\b/i;
const LONJAKAN = 5; // harga per satuan berubah sekian kali lipat: kemungkinan besar total tertukar dengan harga satuan
const HARGA_MIN = 100; // rupiah per satuan
const INGAT_HARI = 7; // expired diingatkan mulai seminggu sebelumnya

const rupiah = (n) => `Rp${angkaRupiah(n)}`;
const kode = (n) => `B-${String(n).padStart(3, '0')}`;
const bacaKode = (x) => { const m = String(x ?? '').match(/(\d+)\s*$/); return m ? Number(m[1]) : null; };
const qtySatuan = (n, satuan) => `${tampilQty(n)} ${satuan}`;
const tgl = (iso, tahun = false) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', ...(tahun ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const waktu = (w) => `${tgl(w)} jam ${w.slice(11)}`;
const sampai = (mulai, selesai) => (mulai.slice(0, 10) === selesai.slice(0, 10) ? `${waktu(mulai)} sampai ${selesai.slice(11)}` : `${waktu(mulai)} sampai ${waktu(selesai)}`);
const lama = (menit) => [menit >= 60 ? `${Math.floor(menit / 60)} jam` : null, menit % 60 || menit < 60 ? `${menit % 60} menit` : null].filter(Boolean).join(' ');
const rapi = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const angka = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const namaBahan = (p) => (p.items.filter((it) => !it.kemasan).length ? p.items.filter((it) => !it.kemasan) : p.items).map((it) => it.nama).join(', ');
const isiBeli = (p) => p.items.map((it) => `${it.nama} ${qtySatuan(it.qty, it.satuan)}`).join(', ');
const sebutBatch = (daftar) => daftar.slice(0, 8).map((p) => `${kode(p.batch)} (${isiBeli(p)}, ${tgl(p.tanggal)})`).join(' / ');

const DATA_BATCH = {
  type: 'object',
  description: 'Untuk jenis PRODUKSI: WAJIB kalau isinya pembelian barang, barang belian datang, mulai mengolah, atau selesai mengolah. Kosongkan untuk rencana, permintaan, dan kabar lain.',
  properties: {
    aksi: { type: 'string', enum: Object.keys(AKSI), description: 'BELI = barang sudah dibeli. TERIMA = barang belian sudah datang di produksi. MULAI = bahan mulai diolah. SELESAI = sudah jadi, ada hasilnya.' },
    batch: { type: 'string', description: 'Nomor batch, contoh "B-012", hanya kalau disebut pengirim. Pembelian baru tidak punya nomor: sistem yang membuatnya.' },
    waktu: { type: 'string', description: 'Kapan kejadiannya, YYYY-MM-DD HH:MM, hanya kalau disebut ("tadi jam 8"). BELI cukup tanggalnya. SELESAI: jam selesainya.' },
    mulai: { type: 'string', description: 'SELESAI saja: jam mulainya (YYYY-MM-DD HH:MM), kalau disebut di laporan ini.' },
    supplier: { type: 'string', description: 'BELI: beli dari siapa atau di mana.' },
    item: {
      type: 'array',
      description: 'BELI dan TERIMA: barangnya. TERIMA boleh dikosongkan kalau semuanya datang sesuai pembelian.',
      items: {
        type: 'object',
        properties: {
          nama: { type: 'string', description: 'Nama barang, contoh "Jeruk Medan".' },
          qty: { type: 'number', description: 'Jumlah yang dibeli, atau jumlah yang datang termasuk yang rusak.' },
          satuan: { type: 'string', description: 'kg, pcs, karung, dan seterusnya. Kosongkan kalau tidak disebut.' },
          harga: { type: 'number', description: 'BELI: harga PER SATUAN dalam rupiah, hanya kalau jelas per satuan ("@8000", "8rb sekilo").' },
          total: { type: 'number', description: 'BELI: total barang ini. "Belinya 750rb" atau "harganya ternyata 800rb" untuk 50 kg berarti total.' },
          rusak: { type: 'number', description: 'TERIMA: jumlah yang rusak atau busuk, satuannya sama.' },
          kemasan: { type: 'boolean', description: 'true untuk botol, tutup, label, kardus, dan barang lain yang bukan bahan olahan.' },
        },
        required: ['nama'],
      },
    },
    total: { type: 'number', description: 'BELI: total seluruh nota, kalau tertulis.' },
    kondisi: { type: 'string', description: 'TERIMA: kondisi barangnya, kalau disebut.' },
    bahan_kg: { type: 'number', description: 'SELESAI: berapa kg bahan yang diolah, hanya kalau disebut.' },
    hasil: {
      type: 'array',
      description: 'SELESAI: yang jadi.',
      items: { type: 'object', properties: { produk: { type: 'string', description: 'Nama produk jadinya.' }, qty: { type: 'number' }, satuan: { type: 'string', description: 'liter, botol, pack, kg. Kosongkan kalau tidak disebut.' } }, required: ['produk'] },
    },
  },
  required: ['aksi'],
};

// ========== BATCH YANG MANA ==========

/** { p } batch yang pasti, { baru: true } kalau memang belum ada, atau { tanya } kalau harus dijawab orangnya. */
function cariBatch(db, b, lapId) {
  const n = bacaKode(b.batch);
  if (n) return { p: B.getBatch(db, n), nomor: n };
  const milik = lapId && (B.dariLaporan(db, lapId) || B.dariLaporan(db, lapId, 'terima_laporan_id'));
  if (milik) return { p: milik, nomor: milik.batch };
  if (b.aksi === 'BELI') return { baru: true };

  const jalan = B.batchBerjalan(db);
  let calon;
  if (b.aksi === 'TERIMA') {
    const nama = (b.item || []).map((it) => it.nama).filter(Boolean);
    calon = jalan.filter((p) => !p.diterima_at && p.beli_laporan_id && (!nama.length || nama.some((x) => p.items.some((it) => B.miripNama(it.nama, x)))));
    if (!calon.length) return { baru: true };
  } else if (b.aksi === 'MULAI') {
    calon = jalan.filter((p) => !p.sesi.length);
    if (calon.filter((p) => p.diterima_at).length === 1) calon = calon.filter((p) => p.diterima_at);
  } else {
    calon = jalan.filter((p) => p.terbuka);
    if (!calon.length) calon = jalan.filter((p) => !p.sesi.length);
  }
  if (calon.length === 1) return { p: calon[0], nomor: calon[0].batch };
  return { tanya: calon.length ? `Ini batch yang mana? ${sebutBatch(calon)}` : 'Ini batch nomor berapa? Belum ada batch yang cocok di catatanku.' };
}

// ========== PERIKSA ==========

function rapikanItem(raw) {
  const nama = rapi(raw.nama);
  const qty = angka(raw.qty);
  return { nama, qty: qty === null ? null : bulatQty(qty), satuan: rapikanSatuan(raw.satuan), rusak: bulatQty(angka(raw.rusak) || 0), kemasan: typeof raw.kemasan === 'boolean' ? raw.kemasan : KEMASAN.test(nama) };
}

function kurangJumlah(items, kurang) {
  const sebut = (saring) => items.filter(saring).map((it) => it.nama || it.produk).join(', ');
  const tanpaQty = sebut((it) => !qtySah(it.qty, it.satuan || 'Kg'));
  const tanpaSatuan = sebut((it) => !it.satuan);
  if (tanpaQty) kurang.push(`Jumlah ${tanpaQty} berapa?`);
  if (tanpaSatuan) kurang.push(`Satuan ${tanpaSatuan} apa? (kg, liter, botol, pcs, ...)`);
}

function cekBeli(db, b, lapId, c) {
  c.items = (b.item || []).map((raw) => {
    const it = rapikanItem(raw);
    it.harga = angka(raw.harga) > 0 ? Number(raw.harga) : null;
    it.total = angka(raw.total) > 0 ? Math.round(raw.total) : null;
    return it;
  }).filter((it) => it.nama);
  if (!c.items.length) c.kurang.push('Yang dibeli barang apa, dan berapa banyak?');
  kurangJumlah(c.items, c.kurang);
  const nota = angka(b.total) > 0 ? Math.round(b.total) : null;
  if (c.items.length === 1 && nota && !c.items[0].total) c.items[0].total = nota;
  for (const it of c.items) {
    if (!(it.qty > 0)) continue;
    if (it.harga && it.total && Math.abs(hitungTotal(it.qty, it.harga) - it.total) > Math.max(1, it.qty)) c.ingat.push(`${it.nama}: ${tampilQty(it.qty)} × ${rupiah(it.harga)} = ${rupiah(hitungTotal(it.qty, it.harga))}, tapi totalnya tertulis ${rupiah(it.total)}. Yang kucatat totalnya.`);
    it.total ??= it.harga ? hitungTotal(it.qty, it.harga) : null;
    it.harga ??= it.total ? Math.round(it.total / it.qty) : null;
  }
  const jumlah = c.items.every((it) => it.total) ? c.items.reduce((a, it) => a + it.total, 0) : null;
  c.total = nota || jumlah;
  if (!c.total) c.ingat.push('Harga belinya belum ada, padahal nanti dipakai menghitung modal.');
  else if (nota && jumlah && Math.abs(nota - jumlah) > 1) c.ingat.push(`Jumlah per barang ${rupiah(jumlah)}, tapi total notanya ${rupiah(nota)}. Selisihnya ongkir atau potongan?`);
  c.supplier = rapi(b.supplier) || null;
  if (!c.supplier) c.ingat.push('Belinya dari siapa?');
  c.tanggal = String(b.waktu).slice(0, 10);
  c.pakaiNomor = !!c.nomor || c.items.some((it) => !it.kemasan);
  if (c.p?.beli_laporan_id && c.p.beli_laporan_id !== lapId) c.kurang.push(`${kode(c.nomor)} sudah ada laporan pembeliannya (${lapLib.formatId(c.p.beli_laporan_id)}). Ini pembelian baru, atau mau membetulkan yang itu?`);
  if (!c.nomor) {
    const yatim = B.daftarPembelian(db, { hanyaBatch: true, limit: 20 }).filter((p) => !p.beli_laporan_id && c.items.some((it) => p.items.some((x) => B.miripNama(x.nama, it.nama))));
    if (yatim.length) c.ingat.push(`Produksi sudah menerima ${sebutBatch(yatim)} tanpa laporan pembelian. Kalau ini pembeliannya, balas "untuk ${kode(yatim[0].batch)}".`);
  }
}

function cekTerima(b, lapId, c) {
  c.waktu = b.waktu;
  c.kondisi = rapi(b.kondisi) || null;
  c.siapKg = null;
  if (c.p?.diterima_at && c.p.terima_laporan_id !== lapId) c.kurang.push(`${kode(c.nomor)} sudah dilaporkan diterima ${waktu(c.p.diterima_at)}. Kalau jumlahnya mau dibetulkan, koreksi ${lapLib.formatId(c.p.terima_laporan_id)}.`);
  const datang = (b.item || []).map(rapikanItem).filter((it) => it.nama);
  if (c.tanya) return void (c.items = datang);
  if (c.p?.beli_laporan_id) {
    const dipakai = new Map();
    for (const it of datang) {
      const beli = B.cariBahan(c.p.items, it.nama);
      if (!beli || dipakai.has(beli.id)) c.kurang.push(`${it.nama} tidak ada di pembelian ${kode(c.nomor)}. Isinya: ${isiBeli(c.p)}.`);
      else dipakai.set(beli.id, it);
    }
    c.items = c.p.items.map((beli) => {
      const it = dipakai.get(beli.id);
      const belum = datang.length > 0 && !it; // cuma sebagian yang disebut: sisanya jangan dianggap sudah datang
      return { id: beli.id, nama: beli.nama, kemasan: beli.kemasan, beli: beli.qty, satuan_beli: beli.satuan, belum, qty: belum ? null : it?.qty ?? beli.qty, satuan: (it?.qty != null && it.satuan) || beli.satuan, rusak: it?.rusak || 0 };
    });
    const belum = c.items.filter((it) => it.belum).map((it) => it.nama);
    if (belum.length) c.ingat.push(`${belum.join(', ')} belum disebut. Sudah datang juga?`);
  } else {
    c.items = datang;
    if (!datang.length) c.kurang.push('Yang datang barang apa, dan berapa banyak?');
    if (!c.kurang.length) c.ingat.push('Belum ada laporan pembeliannya, jadi kubuatkan batch baru. Harganya menyusul dari yang membeli.');
  }
  // barang yang tidak datang sama sekali ditulis 0
  kurangJumlah(c.items.filter((it) => !it.belum && !(it.beli && it.qty === 0)), c.kurang);
  for (const it of c.items) if (it.rusak < 0 || it.rusak > it.qty) c.kurang.push(`${it.nama}: yang rusak ${tampilQty(it.rusak)}, padahal yang datang ${tampilQty(it.qty ?? 0)}. Yang benar berapa?`);
  if (!c.kondisi && !c.items.some((it) => it.rusak)) c.ingat.push('Kondisi barangnya gimana?');
  c.siapKg = B.kgBahan(c.items.map((it) => ({ ...it, qty_terima: it.qty, satuan_terima: it.satuan })));
}

function cekMulai(b, lapId, c) {
  c.waktu = b.waktu;
  if (!c.p) return;
  const { terbuka } = c.p;
  if (terbuka && terbuka.mulai_laporan_id !== lapId) c.kurang.push(`${kode(c.nomor)} masih tercatat sedang diolah sejak ${waktu(terbuka.mulai_at)}. Laporkan selesainya dulu.`);
  if (!c.p.diterima_at) c.ingat.push(`${kode(c.nomor)} belum dilaporkan diterima. Jumlah yang datang dan kondisinya gimana?`);
  c.bahanKg = B.sisaKg(c.p) || null;
  if (c.p.sesi.some((s) => s.selesai_at) && !c.bahanKg) c.ingat.push(habis(c));
}

const habis = (c) => { const s = c.p.sesi.filter((x) => x.selesai_at && x.id !== c.sesi?.id).at(-1); return `Bahan ${kode(c.nomor)} tercatat sudah habis di produksi ${tgl(s.selesai_at)}. Kalau waktu itu cuma sebagian yang diolah, koreksi ${lapLib.formatId(s.selesai_laporan_id)} dan sebut berapa kg.`; };

function cekSelesai(db, b, lapId, c) {
  c.hasil = (b.hasil || []).map((h) => ({ produk: rapi(h.produk), qty: angka(h.qty) === null ? null : bulatQty(h.qty), satuan: rapikanSatuan(h.satuan) })).filter((h) => h.produk);
  if (!c.hasil.length) c.kurang.push('Jadinya apa, dan berapa liter atau botol?');
  kurangJumlah(c.hasil, c.kurang);
  c.selesai = b.waktu;
  c.expired = B.adaExpired(c.hasil) ? B.tanggalExpired(c.selesai) : null;
  if (!c.p) return;
  c.sesi = c.p.sesi.find((s) => s.selesai_laporan_id === lapId) || c.p.terbuka;
  c.mulai = b.mulai || c.sesi?.mulai_at || null;
  if (!c.mulai) c.ingat.push('Mulainya jam berapa? Tanpa itu lamanya tidak bisa kuhitung.');
  else if (c.mulai > c.selesai) c.kurang.push(`Mulai ${waktu(c.mulai)}, tapi selesainya ${waktu(c.selesai)}. Jam yang benar berapa?`);
  else c.menit = B.durasiMenit(c.mulai, c.selesai);
  if (c.menit === 0) c.ingat.push('Mulai dan selesainya tercatat di menit yang sama. Jam sebenarnya berapa?');
  const sisa = B.sisaKg(c.p, c.sesi?.id);
  c.bahanKg = angka(b.bahan_kg) > 0 ? bulatQty(b.bahan_kg) : sisa || null;
  c.bahanDitebak = !(angka(b.bahan_kg) > 0) && !!c.bahanKg;
  if (sisa === 0 && c.p.sesi.some((s) => s.selesai_at && s.id !== c.sesi?.id)) c.ingat.push(habis(c));
  else if (sisa !== null && c.bahanKg > sisa) c.ingat.push(`Bahan yang diolah ${tampilQty(c.bahanKg)} kg, padahal sisa di catatan ${tampilQty(sisa)} kg.`);
  c.perKg = B.perKg(c.hasil, c.bahanKg);
  c.rata = c.perKg && B.rataPerKg(db, c.p, c.perKg.satuan, c.sesi?.id);
}

/**
 * Isi dok.batch yang siap dicatat. kurang: harus dijawab dulu supaya tercatat; ingat: cukup diperingatkan.
 * b.waktu selalu sudah terisi (lihat susun).
 */
function cek(db, b, lapId = null) {
  const c = { aksi: b.aksi, kurang: [], ingat: [], items: [], ...cariBatch(db, b, lapId) };
  if (c.tanya) c.kurang.push(c.tanya);
  else if (!c.p && ['MULAI', 'SELESAI'].includes(b.aksi)) c.kurang.push(`${kode(c.nomor)} sudah tidak ada di catatanku. Ini batch yang mana?`);
  if (b.aksi === 'BELI') cekBeli(db, b, lapId, c);
  else if (b.aksi === 'TERIMA') cekTerima(b, lapId, c);
  else if (b.aksi === 'MULAI') cekMulai(b, lapId, c);
  else cekSelesai(db, b, lapId, c);
  return c;
}

// ========== TAMPILAN ==========

const barisDatang = (it, i) => {
  if (it.belum) return `${i + 1}. ${it.nama}: belum datang`;
  const beda = it.beli === undefined ? null : it.satuan !== it.satuan_beli ? `dibeli ${qtySatuan(it.beli, it.satuan_beli)}` : it.qty === it.beli ? null : `dibeli ${tampilQty(it.beli)}, ${it.qty < it.beli ? 'kurang' : 'lebih'} ${tampilQty(Math.abs(it.beli - it.qty))}`;
  return `${i + 1}. ${it.nama}: datang ${it.qty >= 0 && it.qty !== null ? tampilQty(it.qty) : '?'} ${it.satuan || '(satuan?)'}${beda ? ` (${beda})` : ''}${it.rusak ? `, rusak ${tampilQty(it.rusak)}` : ''}`;
};
const barisPerKg = (c) => (c.perKg ? `Hasil per kg: ${tampilQty(c.perKg.nilai)} ${c.perKg.satuan.toLowerCase()}${c.rata ? ` (rata-rata ${c.rata.jumlah} produksi sebelumnya ${tampilQty(c.rata.nilai)})` : ''}` : null);

/** Yang dihitung sistem, tanpa harga, jadi aman untuk grup. */
function rincian(c) {
  const nama = c.nomor ? kode(c.nomor) : null;
  if (c.aksi === 'BELI') return nama ? `🧺 *Batch ${nama}*${c.p?.diterima_at ? '' : '\n_Produksi: kalau barangnya datang, chat aku jumlah dan kondisinya ya._'}` : '';
  if (c.aksi === 'TERIMA') return [`🧺 *Batch ${nama || 'baru'}*`, ...c.items.map(barisDatang), c.siapKg !== null ? `Bisa diolah: ${tampilQty(c.siapKg)} kg` : null].filter(Boolean).join('\n');
  if (c.aksi === 'MULAI') return [`🧺 *Batch ${nama}*${c.p ? ` · ${namaBahan(c.p)}` : ''}`, `Mulai: ${waktu(c.waktu)}`, c.bahanKg ? `Bahan: ${tampilQty(c.bahanKg)} kg` : null].filter(Boolean).join('\n');
  return [
    `🧺 *Batch ${nama || '?'}*${c.p ? ` · ${namaBahan(c.p)}` : ''}`,
    c.menit ? `Waktu: ${sampai(c.mulai, c.selesai)} (${lama(c.menit)})` : `Selesai: ${waktu(c.selesai)}`,
    c.bahanKg ? `Bahan: ${tampilQty(c.bahanKg)} kg` : null,
    ...c.hasil.map((h, i) => `${i + 1}. ${h.produk}: ${h.qty > 0 ? tampilQty(h.qty) : '?'} ${h.satuan || '(satuan?)'}`),
    barisPerKg(c),
    c.expired ? `*Expired: ${tgl(c.expired, true)}*` : null,
  ].filter(Boolean).join('\n');
}

const barisHarga = (items) => items.map((it, i) => `${i + 1}. ${it.nama}: ${it.qty > 0 ? tampilQty(it.qty) : '?'} ${it.satuan || '(satuan?)'}${it.harga ? ` × ${rupiah(it.harga)} = ${rupiah(it.total)}` : ''}`);

function rincianPratinjau(c) {
  if (c.aksi === 'BELI') {
    return [
      '*Catatan pembelian* (harga cuma ke operator dan keuangan)',
      c.supplier ? `Dari: ${c.supplier}` : null,
      ...barisHarga(c.items),
      c.total ? `*Total: ${rupiah(c.total)}*` : null,
      c.nomor ? `Batch: ${kode(c.nomor)}` : c.pakaiNomor ? 'Nomor batch dibuat otomatis saat dikirim.' : 'Tanpa nomor batch, karena bukan bahan yang diolah.',
    ].filter(Boolean).join('\n');
  }
  const teks = rincian(c);
  return c.bahanDitebak ? teks.replace(/^Bahan: .*$/m, '$& (kuanggap diolah semua)') : teks;
}

/** Satu batch lengkap, untuk pertanyaan dan perbandingan. */
function kartuBatch(p, { harga = false } = {}) {
  const baris = [`*${p.batch ? kode(p.batch) : 'Tanpa batch'}* · ${isiBeli(p)}`, p.beli_laporan_id ? `Dibeli ${tgl(p.tanggal)} oleh ${p.dibeli_nama}${p.supplier ? ` dari ${p.supplier}` : ''}` : 'Belum ada laporan pembeliannya'];
  if (harga && p.total) {
    const per = (it) => `${rupiah(it.harga)} per ${it.satuan.toLowerCase()}`;
    const rinci = p.items.filter((it) => it.harga).map((it) => (p.items.length === 1 ? per(it) : `${it.nama}${it.kemasan ? ' (kemasan)' : ''} ${rupiah(it.total)}, ${per(it)}`));
    baris.push(`Harga beli ${rupiah(p.total)}${rinci.length ? ` (${rinci.join('; ')})` : ''}`);
  }
  if (p.diterima_at) baris.push(`Diterima ${waktu(p.diterima_at)}: ${p.items.map((it) => `${it.nama} ${it.qty_terima == null ? 'belum datang' : qtySatuan(it.qty_terima, it.satuan_terima || it.satuan)}${it.rusak ? ` (rusak ${tampilQty(it.rusak)})` : ''}`).join(', ')}${p.kondisi ? `. Kondisi: ${p.kondisi}` : ''}`);
  else if (p.batch) baris.push('Belum dilaporkan diterima');
  p.sesi.forEach((s, i) => {
    const ke = p.sesi.length > 1 ? `Produksi ${i + 1}: ` : 'Produksi: ';
    if (!s.selesai_at) return baris.push(`${ke}sedang diolah sejak ${waktu(s.mulai_at)}`);
    const r = B.perKg(s.hasil, s.bahan_kg);
    const menit = B.durasiMenit(s.mulai_at, s.selesai_at);
    return baris.push(`${ke}${s.mulai_at ? `${sampai(s.mulai_at, s.selesai_at)} (${lama(menit)})` : `selesai ${waktu(s.selesai_at)}`}${s.bahan_kg ? `, bahan ${tampilQty(s.bahan_kg)} kg` : ''}, jadi ${s.hasil.map((h) => `${h.produk} ${qtySatuan(h.qty, h.satuan)}`).join(', ')}${r ? `, ${tampilQty(r.nilai)} ${r.satuan.toLowerCase()} per kg` : ''}${s.expired ? `, expired ${tgl(s.expired, true)}` : ''}`);
  });
  const sisa = p.sesi.length && !p.terbuka ? B.sisaKg(p) : null;
  if (sisa) baris.push(`Sisa bahan ${tampilQty(sisa)} kg`);
  return baris.join('\n');
}

const hargaTertulis = (teks, nilai) => {
  if (/\brp\.?\s*\d|\brupiah\b|\d\s*(?:rb|ribu|jt|juta)\b|\d\s*k\b/i.test(teks)) return true;
  const ada = new Set((teks.match(/\d[\d.,]*/g) || []).map((x) => Number(x.replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.'))));
  return nilai.some((n) => n >= 500 && ada.has(n));
};

/** Baris untuk sheet data tanpa lewat AI. null kalau laporannya belum tercatat sebagai batch. */
function uraiBatch(db, lap) {
  const b = lap.dok?.batch;
  if (!b) return null;
  const hasil = { po: [], kiriman: [], pembayaran: [], produksi: [], rusak: [], catatan: [], cek: [] };
  const baris = (tanggal, jenis, produk, bahan_kg, jumlah, satuan, catatan) => ({ tanggal: tanggal.slice(0, 10), jenis, produk, bahan_kg, jumlah, satuan: satuan.toLowerCase(), catatan });
  if (b.aksi === 'BELI') {
    const p = B.dariLaporan(db, lap.id);
    if (!p) return null;
    hasil.catatan.push({ pihak: p.dibeli_nama, isi: `Pembelian${p.batch ? ` ${kode(p.batch)}` : ''}: ${isiBeli(p)}${p.supplier ? ` dari ${p.supplier}` : ''}.`, tindak_lanjut: null });
  } else if (b.aksi === 'TERIMA') {
    const p = B.dariLaporan(db, lap.id, 'terima_laporan_id');
    if (!p) return null;
    for (const it of p.items.filter((x) => x.qty_terima != null)) hasil.produksi.push(baris(p.diterima_at, 'Bahan masuk', it.nama, null, it.qty_terima, it.satuan_terima || it.satuan, [kode(p.batch), it.rusak ? `rusak ${tampilQty(it.rusak)}` : null, p.kondisi].filter(Boolean).join(', ')));
  } else {
    const s = B.sesiLaporan(db, lap.id, b.aksi === 'MULAI' ? 'mulai_laporan_id' : 'selesai_laporan_id');
    if (!s) return null;
    const p = B.getPembelian(db, s.pembelian_id);
    if (b.aksi === 'MULAI') hasil.catatan.push({ pihak: s.mulai_nama, isi: `${kode(p.batch)} (${namaBahan(p)}) mulai diolah ${waktu(s.mulai_at)}.`, tindak_lanjut: null });
    // rendemen di sheet dihitung per baris, jadi bahannya cukup ditulis di baris pertama
    else p.sesi.find((x) => x.id === s.id).hasil.forEach((h, i) => hasil.produksi.push(baris(s.selesai_at, 'Hasil produksi', h.produk, i ? null : s.bahan_kg, h.qty, h.satuan, [kode(p.batch), s.mulai_at ? `lama ${lama(B.durasiMenit(s.mulai_at, s.selesai_at))}` : null, s.expired ? `expired ${tgl(s.expired, true)}` : null].filter(Boolean).join(', '))));
  }
  return hasil;
}

// ========== EXPIRED ==========

/** Kabar pribadi ke produksi dan operator. Akhir pekan tidak ada pesan otomatis, jadi yang jatuh di Sabtu dan Minggu ikut hari Jumat. */
async function kirimExpired(db, wa, tanggal, hariBerikut) {
  const batas = geserHari(hariBerikut, -1);
  const habisKini = B.akanExpired(db, batas, { kolom: 'ingat_habis_at' });
  const sudahDisebut = new Set(habisKini.map((x) => x.sesi.id));
  const dekat = B.akanExpired(db, geserHari(batas, INGAT_HARI), { kolom: 'ingat_dekat_at' }).filter((x) => !sudahDisebut.has(x.sesi.id));
  if (!habisKini.length && !dekat.length) return;
  const baris = ({ batch, sesi }) => `• ${kode(batch.batch)} · ${sesi.hasil.map((h) => `${h.produk} ${qtySatuan(h.qty, h.satuan)}`).join(', ')}: ${sesi.expired < tanggal ? 'sudah expired sejak' : sesi.expired === tanggal ? 'expired hari ini,' : 'expired'} ${T.tampilWaktu(sesi.expired)}`;
  const teks = [
    '⏳ *Pengingat expired*',
    habisKini.length ? `*Sudah waktunya, tarik kalau masih ada sisanya:*\n${habisKini.map(baris).join('\n')}` : null,
    dekat.length ? `*Seminggu ke depan, dahulukan yang ini:*\n${dekat.map(baris).join('\n')}` : null,
  ].filter(Boolean).join('\n\n');
  let sampaiKe = 0;
  for (const n of new Set([...nomorDenganPeran(db, 'PRODUKSI'), ...nomorDenganPeran(db, 'OPERATOR')])) {
    try {
      await wa.kirimPribadi(n, teks);
      sampaiKe++;
    } catch (err) {
      console.error(`❌ Pengingat expired ke ${n} gagal:`, err.message);
    }
  }
  if (!sampaiKe) throw new Error('pengingat expired tidak sampai ke siapa pun');
  const kini = T.sekarang();
  for (const x of habisKini) for (const k of ['ingat_habis_at', 'ingat_dekat_at']) B.tandaiDiingatkan(db, x.sesi.id, k, kini);
  for (const x of dekat) B.tandaiDiingatkan(db, x.sesi.id, 'ingat_dekat_at', kini);
}

// ========== ALUR ==========

const TOOL_INFO = {
  type: 'function',
  function: {
    name: 'info_batch',
    description: 'Data batch: pembelian, penerimaan, waktu mulai dan selesai, hasil per kg, expired. Pakai untuk menjawab atau membandingkan ("batch 12 gimana?", "produksi minggu ini berapa liter?", "batch mana yang hasilnya paling bagus?").',
    parameters: {
      type: 'object',
      properties: {
        batch: { type: 'string', description: 'Nomor batch, kalau yang ditanya satu batch.' },
        dari: { type: 'string', description: 'Tanggal beli paling awal, YYYY-MM-DD.' },
        sampai: { type: 'string', description: 'Tanggal beli paling akhir, YYYY-MM-DD.' },
        belum_selesai: { type: 'boolean', description: 'true untuk yang belum diterima, belum diolah, atau sedang diolah saja.' },
        akan_expired: { type: 'boolean', description: 'true untuk hasil yang expired dalam 14 hari ke depan.' },
      },
    },
  },
};

/** kirimKeNomor(nomor, teks atau muatan, catatan riwayat): lihat dokumen.js. */
function buatBatch({ db, wa, kirimKeNomor }) {
  const lihatHarga = (peran) => punyaPeran(peran, ...LIHAT_HARGA);
  const bolehAksi = (peran) => Object.keys(AKSI).filter((a) => punyaPeran(peran, ...AKSI[a].peran));

  /** Data dari model -> isi dok.batch, atau { error } untuk model. lamaDok: isi sebelumnya kalau ini koreksi. */
  function susun(raw, { peran, terkirim = false, lapId = null, lamaDok = null }) {
    const aksi = String(raw?.aksi || '').toUpperCase();
    if (!AKSI[aksi]) return { error: `batch.aksi harus salah satu dari ${Object.keys(AKSI).join(', ')}.` };
    if (!punyaPeran(peran, ...AKSI[aksi].peran)) return { error: `Pengirim ini tidak mencatat ${AKSI[aksi].label}. Kirim sebagai laporan biasa tanpa batch.` };
    const dulu = lamaDok?.aksi === aksi ? lamaDok : null;
    if (terkirim && lamaDok && !dulu) return { error: 'Laporan yang sudah terkirim tidak bisa diganti jadi kejadian lain. Buat laporan baru untuk itu.' };
    const b = { ...raw, aksi };
    const n = bacaKode(b.batch);
    const nDulu = bacaKode(dulu?.batch);
    if (terkirim && n && nDulu && n !== nDulu) return { error: `Laporan ini sudah tercatat untuk ${dulu.batch}. Kalau batchnya salah, tarik dulu dengan tarik_laporan lalu buat laporan baru.` };
    if (n && n !== nDulu && !B.getBatch(db, n)) return { error: aksi === 'BELI' ? 'Nomor batch pembelian baru dibuat otomatis oleh sistem, jadi kosongkan batch.' : `Batch ${kode(n)} tidak ada. Yang masih berjalan: ${sebutBatch(B.batchBerjalan(db)) || 'belum ada'}.` };

    const kini = T.sekarang();
    const batas = T.sekarang(new Date(Date.now() + 10 * 60000)); // jam di HP orang bisa beda beberapa menit
    const w = b.waktu ? T.bacaWaktu(b.waktu) : null;
    if (b.mulai) b.mulai = T.bacaWaktu(b.mulai) || '?';
    if ((b.waktu && !w) || (b.mulai && b.mulai.length !== 16)) return { error: 'Waktu tidak terbaca, pakai YYYY-MM-DD HH:MM.' };
    if (w && w > batas.slice(0, w.length)) return { error: `Waktu ${w} belum lewat (sekarang ${kini}). Kalau ini baru rencana, kirim sebagai laporan biasa tanpa batch.` };
    // tanggal tanpa jam: untuk hari ini dipakai jam sekarang, untuk hari lain jamnya harus ditanya
    if (w?.length === 10 && aksi !== 'BELI' && w !== kini.slice(0, 10)) return { error: 'Jamnya belum disebut. Tanya jam berapa, lalu isi waktu lengkap.' };
    b.waktu = w?.length === 16 ? w : aksi === 'BELI' ? w || dulu?.waktu || kini.slice(0, 10) : dulu?.waktu || kini;
    if (!b.mulai && dulu?.mulai) b.mulai = dulu.mulai;
    if (!n && nDulu) b.batch = dulu.batch;
    const janggal = aksi === 'BELI' && Array.isArray(b.item) ? hargaJanggal(b, dulu, lapId) : null;
    if (janggal) return { error: janggal };
    const c = cek(db, b, lapId);
    if (c.nomor) b.batch = kode(c.nomor);
    else delete b.batch;
    return { batch: b };
  }

  /** Total yang tertukar dengan harga satuan membuat modalnya salah puluhan kali lipat. Mengembalikan pesan untuk model, atau null. */
  function hargaJanggal(b, dulu, lapId) {
    const c = cek(db, b, lapId);
    const lamaItem = dulu ? cek(db, dulu, lapId).items : [];
    for (const [i, it] of c.items.entries()) {
      if (!it.harga || !it.satuan) continue;
      const raw = b.item.filter((x) => rapi(x.nama))[i];
      if (angka(raw.harga) > 0 && angka(raw.total) > 0) continue; // dua-duanya sudah dipastikan
      const biasa = lamaItem.find((x) => x.satuan === it.satuan && B.miripNama(x.nama, it.nama))?.harga || B.hargaTerakhir(db, it.nama, it.satuan, c.p?.id);
      const per = it.satuan.toLowerCase();
      if (angka(raw.harga) > 0 && biasa && it.harga >= biasa * LONJAKAN) return `Belum disimpan: harga ${it.nama} jadi ${rupiah(it.harga)} per ${per}, jauh di atas sebelumnya. Kalau ${rupiah(raw.harga)} itu total, isi di total dan kosongkan harga. Kalau memang per ${per}, isi harga dan total (${it.total}) sekaligus. Kalau tidak yakin, tanya pengirimnya.`;
      if (!(angka(raw.harga) > 0) && (it.harga < HARGA_MIN || (biasa && it.harga * LONJAKAN <= biasa))) return `Belum disimpan: total ${rupiah(it.total)} untuk ${qtySatuan(it.qty, it.satuan)} berarti cuma ${rupiah(it.harga)} per ${per}. Kalau ${rupiah(it.total)} itu harga per ${per}, isi di harga dan kosongkan total. Kalau memang total, isi harga (${it.harga}) dan total sekaligus. Kalau tidak yakin, tanya pengirimnya.`;
    }
    return null;
  }

  /** Harga beli tidak boleh tertulis di teks yang masuk grup. Mengembalikan pesan untuk model, atau null. */
  function hargaBocor(b, { judul, isi, pertanyaan }) {
    if (b?.aksi !== 'BELI') return null;
    const c = cek(db, b); // termasuk total yang dihitung sendiri dari jumlah x harga
    const nilai = [c.total, angka(b.total), ...c.items.flatMap((it) => [it.harga, it.total])];
    const teks = [judul, isi, ...(Array.isArray(pertanyaan) ? pertanyaan : [])].filter(Boolean).join('\n');
    return hargaTertulis(teks, nilai) ? 'Belum disimpan: laporan ini masuk grup, dan harga beli tidak boleh terlihat di sana. Hapus semua harga dan total dari judul, isi, dan pertanyaan. Harganya cukup di batch.' : null;
  }

  function bagianPratinjau(lap) {
    const c = cek(db, lap.dok.batch, lap.id);
    return { rincian: `${rincianPratinjau(c)}${c.kurang.length ? '\n_Baru bisa dicatat setelah yang di bawah ini dijawab._' : ''}`, peringatan: [...c.kurang, ...c.ingat], menahan: c.kurang.length > 0 };
  }

  /** Dipanggil saat laporannya sudah pasti dikirim: nomor batch dibuat di sini supaya ikut tertulis di grup. */
  function untukGrup(lap) {
    const b = lap.dok?.batch;
    if (!b) return '';
    const c = cek(db, b, lap.id);
    if (c.kurang.length) return '';
    if (!c.nomor && (b.aksi === 'TERIMA' || c.pakaiNomor)) c.nomor = B.nomorBatchBaru(db);
    if (c.nomor && b.batch !== kode(c.nomor)) db.prepare('UPDATE laporan SET dok_json = ? WHERE id = ?').run(JSON.stringify({ ...lap.dok, batch: { ...b, batch: kode(c.nomor) } }), lap.id);
    return rincian(c);
  }

  async function kabariBeli(lap, p, pelaku, koreksi) {
    const tujuan = new Set([...nomorDenganPeran(db, 'OPERATOR'), ...nomorDenganPeran(db, 'KEUANGAN')].filter((n) => n !== pelaku.nomor));
    const files = lap.files.filter((f) => f.versi_kirim === lap.versi);
    const kartu = [
      `💵 *${koreksi ? 'Pembelian dibetulkan' : 'Pembelian'}${p.batch ? ` · ${kode(p.batch)}` : ''}*\nOleh ${p.dibeli_nama}, ${tgl(p.tanggal)}${p.supplier ? `, dari ${p.supplier}` : ''}`,
      `${barisHarga(p.items).join('\n')}\n${p.total ? `*Total: ${rupiah(p.total)}*` : '⚠️ Harganya belum ada.'}`,
      `Laporan: ${lapLib.formatId(lap.id)}${files.length ? '. Notanya di bawah ini.' : lap.files.length ? '' : '. Belum ada foto nota.'}`,
    ].join('\n\n');
    let sampaiKe = 0;
    for (const n of tujuan) {
      if (!(await kirimKeNomor(n, kartu))) continue;
      sampaiKe++;
      for (const f of files) await kirimKeNomor(n, wa.muatanFile(f), `[File nota ${lapLib.formatId(lap.id)} terkirim]`);
    }
    if (koreksi || !p.batch || p.diterima_at) return sampaiKe;
    // yang sudah dapat kartu harga tidak perlu dikabari dua kali
    for (const n of nomorDenganPeran(db, 'PRODUKSI').filter((x) => x !== pelaku.nomor && !tujuan.has(x))) {
      await kirimKeNomor(n, `🧺 *${kode(p.batch)}* · ${isiBeli(p)}\nDibeli ${p.dibeli_nama}, ${tgl(p.tanggal)}${p.supplier ? `, dari ${p.supplier}` : ''}.\n\nKalau barangnya sudah datang, chat aku jumlah dan kondisinya. Contoh: "batch ${p.batch} sudah datang, ${qtySatuan(p.items[0].qty, p.items[0].satuan.toLowerCase())}, bagus semua".`);
    }
    return sampaiKe;
  }

  /** Pembeli dan operator cukup dikabari kalau ada yang beda; selebihnya sudah terbaca di grup. */
  async function kabariSelisih(p, c, pelaku) {
    const beda = c.items.filter((it) => it.rusak || (!it.belum && it.beli !== undefined && it.satuan === it.satuan_beli && it.qty !== it.beli));
    if (!beda.length && p.beli_laporan_id) return;
    const teks = [`⚠️ *${kode(p.batch)}* diterima ${pelaku.nama}${beda.length ? ', ada yang beda' : ', tapi belum ada laporan pembeliannya'}:`, ...(beda.length ? beda : c.items).map(barisDatang), p.kondisi ? `Kondisi: ${p.kondisi}` : null, p.beli_laporan_id ? null : `Yang membeli, kirim laporannya ya: barang, harga, supplier, dan foto notanya. Sebut "untuk ${kode(p.batch)}".`].filter(Boolean).join('\n');
    const pembeli = p.dibeli_nomor ? [p.dibeli_nomor] : nomorDenganPeran(db, 'PURCHASING');
    for (const n of new Set([...pembeli, ...nomorDenganPeran(db, 'OPERATOR')])) if (n !== pelaku.nomor) await kirimKeNomor(n, teks);
  }

  async function setelahKirim(lap, pelaku, hasil) {
    const b = lap.dok.batch;
    const c = cek(db, b, lap.id);
    if (c.kurang.length) {
      hasil.kabar.push(`⚠️ Laporannya sudah di grup, tapi ${AKSI[b.aksi].label}nya belum tercatat. Masih ada yang perlu dijawab:\n${c.kurang.map((x) => `• ${x}`).join('\n')}\nBalas di sini ya, nanti kubetulkan.`);
      return;
    }
    const siapa = { laporanId: lap.id, nomor: lap.pengirim_nomor, nama: lapLib.namaPengirim(db, lap) };
    const nama = c.nomor ? `*${kode(c.nomor)}*` : null;
    if (b.aksi === 'BELI') {
      const koreksi = !!B.dariLaporan(db, lap.id);
      const p = B.simpanBeli(db, { batch: c.nomor, tanggal: c.tanggal, supplier: c.supplier, total: c.total, items: c.items, catatan: null }, siapa);
      const n = await kabariBeli(lap, p, pelaku, koreksi);
      hasil.kabar.push(`🧺 Pembelian${koreksi ? `${nama ? ` ${nama}` : ''} sudah dibetulkan` : ` tercatat${nama ? ` sebagai ${nama}` : ''}`}. Harga${lap.files.length ? ' dan notanya' : 'nya'} ${n ? 'cuma kukirim ke operator dan keuangan' : 'kusimpan, belum ada operator atau keuangan lain yang bisa kukabari'}.`);
    } else if (b.aksi === 'TERIMA') {
      const p = B.simpanTerima(db, { batch: c.nomor, items: c.items.map((it) => ({ ...it, qty_terima: it.qty, satuan_terima: it.satuan })), kondisi: c.kondisi, waktu: c.waktu }, siapa);
      await kabariSelisih(p, c, pelaku);
      hasil.kabar.push(`🧺 ${nama} tercatat diterima${c.siapKg ? `, bisa diolah ${tampilQty(c.siapKg)} kg` : ''}. Kalau mulai diolah, bilang *mulai batch ${c.nomor}*.`);
    } else if (b.aksi === 'MULAI') {
      B.simpanMulai(db, { batch: c.nomor, waktu: c.waktu }, siapa);
      hasil.kabar.push(`▶️ ${nama} mulai ${waktu(c.waktu)}. Kalau sudah jadi, bilang *selesai batch ${c.nomor}* dan jadi berapa liter.`);
    } else {
      B.simpanSelesai(db, { batch: c.nomor, sesiId: c.sesi?.id, mulai: c.mulai, selesai: c.selesai, bahanKg: c.bahanKg, hasil: c.hasil, expired: c.expired, catatan: null }, siapa);
      hasil.kabar.push(`✅ ${nama} selesai${c.menit ? ` dalam ${lama(c.menit)}` : ''}${c.expired ? `. Expired ${tgl(c.expired, true)}, nanti kuingatkan seminggu sebelumnya` : ''}.`);
    }
  }

  function setelahTarik(lap) {
    const r = B.batalkan(db, lap.dok.batch.aksi, lap.id);
    if (!r) return null;
    const nama = r.pembelian.batch ? kode(r.pembelian.batch) : 'Pembeliannya';
    return r.tetap ? `⚠️ Catatan ${AKSI[lap.dok.batch.aksi].label} ${nama} tetap ada, karena ${r.tetap}.` : `🧺 Catatan ${AKSI[lap.dok.batch.aksi].label} ${nama} ikut dihapus.`;
  }

  async function info({ batch, dari, sampai: akhir, belum_selesai, akan_expired }, peran) {
    if (!punyaPeran(peran, ...LIHAT_BATCH)) return { error: 'Data batch cuma untuk purchasing, produksi, keuangan, dan operator.' };
    const harga = lihatHarga(peran);
    const catatan = harga ? undefined : 'Harga beli tidak boleh dilihat peran ini. Kalau dia tanya, bilang harganya ada di operator dan keuangan.';
    if (batch) {
      const p = B.getBatch(db, bacaKode(batch));
      return p ? { ok: true, batch: kartuBatch(p, { harga }), catatan } : { error: `Batch ${batch} tidak ada.` };
    }
    const hariIni = T.sekarang().slice(0, 10);
    if (akan_expired) return { ok: true, hari_ini: hariIni, hasil: B.akanExpired(db, geserHari(hariIni, 14), { dari: hariIni }).map((x) => `${kode(x.batch.batch)}: ${x.sesi.hasil.map((h) => `${h.produk} ${qtySatuan(h.qty, h.satuan)}`).join(', ')}, expired ${tgl(x.sesi.expired, true)}`) };
    const [a, z] = [dari, akhir].map((x) => (x ? T.bacaWaktu(x)?.slice(0, 10) : null));
    if ((dari && !a) || (akhir && !z)) return { error: 'Tanggal tidak terbaca, pakai YYYY-MM-DD.' };
    const rows = belum_selesai ? B.batchBerjalan(db) : B.daftarPembelian(db, { dari: a, sampai: z });
    return { ok: true, hari_ini: hariIni, jumlah: rows.length, hasil: rows.map((p) => kartuBatch(p, { harga })), catatan };
  }

  /** Yang masih berjalan, supaya "sudah datang" atau "selesai, jadi 40 liter" jelas untuk batch yang mana. */
  function konteks(peran) {
    if (!bolehAksi(peran).length) return '';
    const rows = B.batchBerjalan(db, 15);
    if (!rows.length) return '';
    return `BATCH YANG MASIH BERJALAN:\n${rows.map((p) => `${kode(p.batch)} · ${isiBeli(p)} · ${p.beli_laporan_id ? `dibeli ${tgl(p.tanggal)}` : 'belum ada laporan pembelian'} · ${p.terbuka ? `SEDANG DIOLAH sejak ${waktu(p.terbuka.mulai_at)}` : p.diterima_at ? 'sudah diterima, BELUM DIOLAH' : 'BELUM DITERIMA'}`).join('\n')}`;
  }

  function aturan(peran) {
    const boleh = bolehAksi(peran);
    if (!boleh.length) return '';
    return `
BAHAN BAKU DAN PRODUKSI:
- Alurnya: pembelian dilaporkan (BELI) → barang datang di produksi (TERIMA) → mulai diolah (MULAI) → jadi (SELESAI). Semuanya siapkan_laporan jenis PRODUKSI dengan batch terisi. Satu kejadian satu laporan. Pengirim ini boleh: ${boleh.join(', ')}.
- Nomor batch, lama produksi, hasil per kg, dan expired dihitung dan ditulis sistem. Jangan menghitung atau menuliskannya di isi. Isi cukup hal yang disebut pengirim, singkat.
- Harga beli HANYA ditulis di batch (harga per satuan, total barang, atau total nota, sesuai yang disebut). JANGAN menulis harga atau total beli di judul, isi, atau pertanyaan, karena laporannya masuk grup. Foto nota otomatis cuma ke operator dan keuangan.
- Jumlah, satuan, supplier, kondisi, jam, dan batch yang belum jelas ditanyakan otomatis oleh sistem, jangan ditulis di pertanyaan. Waktu diisi hanya kalau dia menyebutnya.
- "Mulai batch 12", "batch 12 jalan": MULAI. "Selesai", "udah jadi 40 liter": SELESAI dengan hasil. Jam mulai dan selesai disebut sekaligus: cukup satu laporan SELESAI dengan mulai terisi. Nama produk jadinya tidak disebut: pakai nama yang jelas dari obrolan atau bahannya, dan kalau tetap tidak jelas tanyakan di pertanyaan. Rencana atau permintaan produksi: laporan biasa tanpa batch.
- Salah isi atau batal: ubah_laporan (isi dan batch selengkapnya) atau tarik_laporan pada LAP kejadian itu.
- Pertanyaan soal batch, hasil, lama produksi, atau expired: info_batch, jangan mengarang.`;
  }

  return {
    susun, hargaBocor, bagianPratinjau, untukGrup, setelahKirim, setelahTarik, konteks, aturan, info,
    boleh: (peran) => bolehAksi(peran).length > 0,
    tools: (peran) => (punyaPeran(peran, ...LIHAT_BATCH) ? [TOOL_INFO] : []),
    /** Data batch tanpa harga untuk orang yang tidak boleh melihatnya. */
    tampil: (b, peran, milik) => (b.aksi !== 'BELI' || milik || lihatHarga(peran) ? b : { ...b, total: undefined, item: (b.item || []).map(({ harga, total, ...x }) => x) }),
    /** Angka di data batch, untuk dicocokkan dengan pesan pengirimnya. */
    angka: (b) => JSON.stringify([b.item, b.total, b.hasil, b.bahan_kg]),
    /** Catatan batch yang dimaksud, supaya jumlah yang diambil dari sana tidak dianggap karangan. */
    catatan: (b) => { const n = bacaKode(b.batch); const p = n && B.getBatch(db, n); return p ? `${n}\n${kartuBatch(p)}` : ''; },
    lihatHarga,
  };
}

module.exports = { buatBatch, DATA_BATCH, cek, kartuBatch, uraiBatch, kirimExpired, kode };
