// Mencatat laporan yang sudah terkirim dan tugas ke Google Sheets, dicek tiap menit dari database.
// Terpisah dari alur kirim laporan: Sheets atau AI yang bermasalah cuma menunda pencatatan, bukan laporannya.
// Baris satu laporan dikenali dari kolom Sumber (LAP-0012), jadi menulis ulang tidak pernah dobel.

const crypto = require('crypto');
const lapLib = require('./laporan');
const T = require('./tugas');
const { Lembar, buatApi, KOLOM, RINGKASAN, serial, rumus } = require('./lembar');
const { tautanPerSumber } = require('./unggah-drive');
const { uraiLaporan, kunciNama, TOKO_KOSONG } = require('./urai');
const { uraiBatch } = require('./batch');
const { uraiBayar } = require('./bayar');
const { potong, rupiah } = require('../utils');

const JEDA_CEK_MS = 60 * 1000;
const MAKS_SEKALI = 10; // laporan per putaran
const MAKS_GAGAL_URAI = 5; // setelah ini laporannya masuk Catatan Lain apa adanya
const JEDA_GAGAL_MENIT = [1, 5, 15, 30];
const JEDA_FOTO_GAGAL_MENIT = 15;
const MAKS_JEDA_LAPORAN = 6; // 2^6 = 64 menit
const COCOK_ULANG_HARI = 14; // kiriman setua ini masih dicocokkan lagi kalau PO-nya baru masuk
const UMUR_PO_HARI = 60;
// Laporan sampai waktu ini (UTC) sudah ditulis manual ke sheet saat ekspor pertama, 28 Des 2026
const EKSPOR_AWAL = '2026-12-28 03:03:30';

const STATUS_PO_TERBUKA = ['Menunggu kirim', 'Tidak ada catatan kirim'];
const SATUAN_SETARA = ['pcs', 'pack', 'sachet', 'paket', 'bungkus'];
const LABEL_CATATAN = { PO: 'Info PO', STOK: 'Tanya stok', PRODUKSI: 'Info produksi', PENGIRIMAN: 'Info pengiriman', PEMBAYARAN: 'Info pembayaran', CANVASSING: 'Canvassing', GROWTH: 'Growth', KENDALA: 'Kendala' };
const STATUS_TUGAS = { BELUM: 'Belum', KENDALA: 'Kendala', SELESAI: 'Selesai', BATAL: 'Batal' };

const F = {
  bulan: (r) => rumus(`=IF(C${r}<>"";DATE(YEAR(C${r});MONTH(C${r});1);IF(M${r}<>"";DATE(YEAR(M${r});MONTH(M${r});1);""))`),
  nilai: (r) => rumus(`=IF(OR(I${r}="";K${r}="");"";I${r}*K${r})`),
  statusKirim: (r) => rumus(`=IF(M${r}="";"Menunggu kirim";IF(M${r}<Ringkasan!$B$3;"Tidak ada catatan kirim";"Menunggu kirim"))`, 'Menunggu kirim'),
  hitungPo: (r) => rumus(`=IF(COUNTIFS(A$2:A${r};A${r};E$2:E${r};E${r})=1;1;0)`),
  selisih: (r) => rumus(`=IF(OR(I${r}="";N${r}="");"";I${r}-N${r})`),
  hitungSj: (r) => rumus(`=IF(COUNTIFS(A$2:A${r};A${r};B$2:B${r};B${r})=1;1;0)`),
  statusBayar: (r) => rumus(`=IF(G${r}="";"Perlu dicek";IF(G${r}<Ringkasan!$B$3;"Belum ada bukti masuk";"Belum jatuh tempo"))`, 'Belum jatuh tempo'),
  rendemen: (r) => rumus(`=IF(OR(E${r}="";G${r}<>"liter");"";F${r}/E${r})`),
  posisi: (r) => rumus(`=IF(OR(G${r}="Selesai";G${r}="Batal";F${r}="");"";IF(F${r}<Ringkasan!$B$3;"Lewat";IF(F${r}=Ringkasan!$B$3;"Hari ini";"Belum jatuh tempo")))`),
  toko: (r) => [`=SUMIFS(PO!$P:$P;PO!$E:$E;$A${r})`, `=SUMIFS(PO!$L:$L;PO!$E:$E;$A${r})`, `=SUMIFS(Pengiriman!$P:$P;Pengiriman!$D:$D;$A${r})`, `=SUMIFS(Pengiriman!$L:$L;Pengiriman!$D:$D;$A${r})`].map((x) => rumus(x)),
};

const wib = (utc) => new Date(Date.parse(`${utc.replace(' ', 'T')}Z`) + 7 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
const penanda = (lap) => `${lap.status}|${lap.versi}|${lap.updated_at}`;
const sama = (a, b) => kunciNama(a) === kunciNama(b);
const tanpaNomor = 'Tanpa nomor';
const tanpaPo = 'Tidak ada PO';
const denganPo = (no) => (/^PO\b/i.test(no) ? no : `PO ${no}`); // sebagian nomor sudah diawali PO
const HAL = { poMana: (toko) => `Kiriman ${toko} untuk PO yang mana?`, bedaPo: (toko) => `Kiriman ${toko} beda dengan PO` };
const buktiKirim = (sumber, noSj) => (noSj && noSj !== tanpaNomor ? `SJ ${noSj}` : sumber);
const sudahTercatat = (asal) => `sudah tercatat di ${asal}, tidak ditulis dobel.`;
/** Sebutan PO di kolom PO terkait: nomornya, atau sumbernya kalau tanpa nomor. */
const sebutanPo = (lembar, i) => (lembar.isi('PO', i, 1) !== tanpaNomor && lembar.isi('PO', i, 1)) || lembar.isi('PO', i, 0);

/** ID dari SHEET_DATA_ID; boleh diisi link lengkapnya. */
function idSheet() {
  const s = String(process.env.SHEET_DATA_ID || '').trim();
  return s.match(/\/d\/([\w-]+)/)?.[1] || s || null;
}

/** "Mang Kabayan" dan "Mang Kabayan Pusat" dianggap pihak yang sama. */
function pihakMirip(a, b) {
  const [x, y] = [kunciNama(a), kunciNama(b)];
  return x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x));
}

// ========== MENYUSUN BARIS ==========

/** Menulis hasil urai satu laporan ke lembar (masih di memori). Mengembalikan { cek }: hal untuk tab Perlu Dicek. */
function tulisLaporan(lembar, { sumber, lap, tanggal, waktu, pengirim, urai }) {
  const cek = [];
  const keterangan = [];
  const tabTerisi = new Set();
  const tandai = (prioritas, hal, temuan, tindakan) => cek.push({ prioritas, hal, temuan, tindakan });
  const catatan = urai.catatan.map((c) => ({ ...c, jenis: LABEL_CATATAN[lap.jenis] || 'Lainnya' }));
  const milikLain = (tab, cocok) => lembar.cari(tab, (b) => b[0] !== sumber && cocok(b));
  const daftarBarang = (tab, baris) => baris.map((i) => `${lembar.isi(tab, i, 7)} ${lembar.isi(tab, i, 8)}`).sort().join('; ');
  const daftarBaru = (barang) => barang.map((b) => `${b.produk} ${b.qty ?? ''}`).sort().join('; ');

  for (const q of lap.pertanyaan) tandai('Sedang', `Belum dipastikan: ${potong(lap.judul, 70)}`, q, `Tanya ${pengirim}.`);
  for (const c of urai.cek) tandai('Sedang', c.hal, c.temuan, c.tindakan);

  // --- Toko ---
  for (const x of [...urai.po, ...urai.kiriman]) {
    if (x.toko === TOKO_KOSONG) {
      tandai('Sedang', 'Toko tidak disebut', `Laporan "${lap.judul}" tidak menyebut tokonya.`, `Tanya ${pengirim}.`);
      continue;
    }
    const [i] = lembar.cari('Toko', (b) => sama(b[0], x.toko));
    const kontak = [x.pic, x.no_wa, x.alamat];
    if (i === undefined) lembar.tambah('Toko', (r) => [x.toko, ...kontak, ...F.toko(r)]);
    else kontak.forEach((v, k) => { if (v && !lembar.isi('Toko', i, k + 1)) lembar.tulis('Toko', i, [v], k + 1); });
  }

  // --- PO ---
  const statusLama = new Map();
  for (const i of lembar.cari('PO', (b) => b[0] === sumber)) {
    const toko = kunciNama(lembar.isi('PO', i, 4));
    for (const k of [toko, `${kunciNama(lembar.isi('PO', i, 1))}|${toko}`]) statusLama.set(k, [lembar.isi('PO', i, 13), lembar.isi('PO', i, 14)]);
  }
  const barisPo = [];
  for (const p of urai.po) {
    const barang = p.barang.length ? p.barang : [{ produk: 'Produk tidak disebut', kategori: 'Belum jelas' }];
    if (p.no_po) {
      const kembar = milikLain('PO', (b) => sama(b[1], p.no_po));
      const satuToko = kembar.filter((i) => sama(lembar.isi('PO', i, 4), p.toko));
      if (satuToko.length) {
        const asal = lembar.isi('PO', satuToko[0], 0);
        keterangan.push(`${denganPo(p.no_po)} ${sudahTercatat(asal)}`);
        if (daftarBarang('PO', satuToko) !== daftarBaru(barang)) tandai('Tinggi', `${denganPo(p.no_po)} dikirim ulang dengan isi berbeda`, `Di ${asal}: ${daftarBarang('PO', satuToko)}. Di laporan ini: ${daftarBaru(barang)}.`, `Tanya ${pengirim} yang mana yang berlaku, lalu betulkan baris ${asal}.`);
        continue;
      }
      if (kembar.length) tandai('Sedang', 'Nomor PO dipakai dua kali', `${p.no_po} juga dipakai untuk ${lembar.isi('PO', kembar[0], 4)}.`, 'Ganti salah satu nomornya.');
    }
    const [status, bukti] = statusLama.get(`${kunciNama(p.no_po || tanpaNomor)}|${kunciNama(p.toko)}`) || statusLama.get(kunciNama(p.toko)) || [];
    const statusTetap = status && status !== 'Draf' && !STATUS_PO_TERBUKA.includes(status);
    barang.forEach((b, k) => barisPo.push((r) => [
      sumber, p.no_po || tanpaNomor, serial(p.tanggal_po || tanggal), F.bulan(r), p.toko, p.sales || pengirim, b.kategori, b.produk, b.qty, b.satuan, b.harga, F.nilai(r), serial(p.tanggal_kirim),
      statusTetap ? status : F.statusKirim(r), statusTetap ? bukti : null, F.hitungPo(r), k === 0 ? p.catatan : null,
    ]));
  }
  if (barisPo.length) tabTerisi.add('PO');
  lembar.timpa('PO', sumber, barisPo);

  // --- Pengiriman ---
  const kirimanLama = lembar.cari('Pengiriman', (b) => b[0] === sumber);
  // tautan lama (dari bot atau diisi orang di sheet) dipakai lagi kalau laporannya sendiri tidak menyebut PO
  const poLama = new Map(kirimanLama.filter((i) => lembar.isi('Pengiriman', i, 12) !== tanpaPo).map((i) => [kunciNama(lembar.isi('Pengiriman', i, 3)), lembar.isi('Pengiriman', i, 12)]));
  lepasTautanPo(lembar, kirimanLama);
  const barisSj = [];
  for (const k of urai.kiriman) {
    const barang = k.barang.length ? k.barang : [{ produk: 'Produk tidak disebut', kategori: 'Belum jelas' }];
    if (k.no_sj) {
      const kembar = milikLain('Pengiriman', (b) => sama(b[1], k.no_sj));
      const satuToko = kembar.filter((i) => sama(lembar.isi('Pengiriman', i, 3), k.toko));
      if (satuToko.length) {
        const asal = lembar.isi('Pengiriman', satuToko[0], 0);
        keterangan.push(`SJ ${k.no_sj} ${sudahTercatat(asal)}`);
        if (daftarBarang('Pengiriman', satuToko) !== daftarBaru(barang)) tandai('Sedang', `SJ ${k.no_sj} dilaporkan dua kali dengan isi berbeda`, `Di ${asal}: ${daftarBarang('Pengiriman', satuToko)}. Di laporan ini: ${daftarBaru(barang)}.`, 'Cek surat jalannya, lalu betulkan di sheet.');
        continue;
      }
      if (kembar.length) tandai('Sedang', 'Nomor surat jalan dipakai dua kali', `SJ ${k.no_sj} juga dipakai untuk ${lembar.isi('Pengiriman', kembar[0], 3)}.`, 'Cek surat jalannya.');
    }
    const po = tautkanPo(lembar, { toko: k.toko, barang, noPo: k.no_po || poLama.get(kunciNama(k.toko)), hari: serial(k.tanggal || tanggal), bukti: buktiKirim(sumber, k.no_sj) }, tandai);
    barang.forEach((b, n) => barisSj.push((r) => [
      sumber, k.no_sj || tanpaNomor, serial(k.tanggal || tanggal), k.toko, k.pengirim || pengirim, k.penerima, b.kategori, b.produk, b.qty, b.satuan, b.harga, F.nilai(r),
      po?.nama || k.no_po || tanpaPo, po?.qty.get(kunciNama(b.produk)) ?? null, F.selisih(r), F.hitungSj(r), n === 0 ? k.catatan : null,
    ]));
  }
  if (barisSj.length) tabTerisi.add('Pengiriman');
  lembar.timpa('Pengiriman', sumber, barisSj);

  // --- Pembayaran ---
  lepasPelunasan(lembar, sumber);
  const barisBayar = [];
  for (const b of urai.pembayaran) {
    if (b.arah === 'KELUAR') {
      catatan.push({ jenis: 'Pengeluaran', pihak: b.dari, isi: [`Pembayaran keluar${b.nominal ? ` Rp${rupiah(b.nominal)}` : ''}`, b.untuk, b.catatan].filter(Boolean).join('. '), tindak_lanjut: null });
      continue;
    }
    const uangMasuk = ['Transfer', 'Setoran tunai'].includes(b.jenis);
    if (uangMasuk && b.nominal) {
      const tgl = serial(b.tanggal || tanggal);
      const serupa = milikLain('Pembayaran', (x) => x[5] === b.nominal && pihakMirip(x[2], b.dari));
      const kembar = serupa.find((i) => lembar.isi('Pembayaran', i, 7) === 'Masuk' && lembar.isi('Pembayaran', i, 1) === tgl);
      if (kembar !== undefined) tandai('Tinggi', `Pembayaran ${b.dari} mungkin tercatat dobel`, `Rp${rupiah(b.nominal)} di tanggal yang sama sudah ada di ${lembar.isi('Pembayaran', kembar, 0)}.`, 'Cek mutasi rekening. Kalau cuma satu transfer, hapus salah satu barisnya.');
      const tagihan = serupa.filter((i) => ['Belum ada bukti masuk', 'Belum jatuh tempo', 'Perlu dicek'].includes(lembar.isi('Pembayaran', i, 7)));
      if (tagihan.length === 1) lembar.tulis('Pembayaran', tagihan[0], [`Lunas lewat ${sumber}`], 7);
    }
    barisBayar.push((r) => [sumber, serial(b.tanggal || tanggal), b.dari, b.jenis, b.bank, b.nominal, serial(b.jatuh_tempo), b.status || (uangMasuk ? 'Masuk' : F.statusBayar(r)), b.untuk, b.catatan]);
  }
  if (barisBayar.length) tabTerisi.add('Pembayaran');
  lembar.timpa('Pembayaran', sumber, barisBayar);

  // --- Produksi, rusak, catatan ---
  if (urai.produksi.length) tabTerisi.add('Produksi & Stok');
  lembar.timpa('Produksi & Stok', sumber, urai.produksi.map((p) => (r) => [sumber, serial(p.tanggal || tanggal), p.jenis, p.produk, p.bahan_kg, p.jumlah, p.satuan, F.rendemen(r), p.catatan]));
  if (urai.rusak.length) tabTerisi.add('Rusak & RB');
  lembar.timpa('Rusak & RB', sumber, urai.rusak.map((x) => () => [sumber, serial(tanggal), x.toko, x.produk, x.kondisi, x.botol, x.catatan]));
  if (!tabTerisi.size && !catatan.length && !keterangan.length) catatan.push({ jenis: LABEL_CATATAN[lap.jenis] || 'Lainnya', pihak: null, isi: potong(`${lap.judul}. ${lap.isi.replace(/[*_]/g, '')}`, 600), tindak_lanjut: null });
  if (catatan.length) tabTerisi.add('Catatan Lain');
  lembar.timpa('Catatan Lain', sumber, catatan.map((c) => () => [sumber, serial(tanggal), c.jenis, c.pihak || pengirim, c.isi, c.tindak_lanjut, 'Lewat bot']));

  if (lap.versi > 1) keterangan.push(`Sudah dikoreksi, versi ${lap.versi}.`);
  lembar.timpa('Log Sumber', sumber, [() => [sumber, serial(waktu), 'Lewat bot', pengirim, lap.jenis.toLowerCase().replace(/_/g, ' '), lap.judul, [...tabTerisi].join(', ') || 'Tidak ditulis ulang', keterangan.join(' ')]]);
  return { cek };
}

/** Lepas PO yang ditautkan ke baris-baris kiriman ini, supaya dicocokkan ulang dari awal. */
function lepasTautanPo(lembar, baris) {
  const tautan = new Set(baris.map((i) => `${buktiKirim(lembar.isi('Pengiriman', i, 0), lembar.isi('Pengiriman', i, 1))}|${lembar.isi('Pengiriman', i, 12)}`));
  for (const i of lembar.cari('PO', (b, n) => b[14] && tautan.has(`${b[14]}|${sebutanPo(lembar, n)}`))) lembar.tulis('PO', i, [F.statusKirim(i + 1), null], 13);
}

/**
 * PO baru, berubah, atau ditarik: kiriman yang tertaut ke PO itu atau belum ketemu PO-nya dicocokkan ulang.
 * Cuma kolom PO-nya yang ditulis, supaya angka yang sudah dibetulkan orang di sheet tidak tertimpa.
 */
function cocokkanKiriman(lembar, { tokoPo, namaPo, sejak }) {
  const grup = new Map();
  for (const i of lembar.cari('Pengiriman', (b) => b[2] >= sejak && (namaPo.has(b[12]) || (b[12] === tanpaPo && tokoPo.some((t) => sama(t, b[3])))))) {
    const [sumber, noSj, hari, toko] = lembar.tab.get('Pengiriman')[i];
    const kunci = `${sumber}|${noSj}|${toko}`;
    if (!grup.has(kunci)) grup.set(kunci, { sumber, noSj, hari, toko, baris: [] });
    grup.get(kunci).baris.push(i);
  }
  const hasil = [];
  for (const { sumber, noSj, hari, toko, baris } of grup.values()) {
    const cek = [];
    const kolom = (i, k) => lembar.isi('Pengiriman', i, k);
    const noPo = baris.map((i) => kolom(i, 12)).find((x) => x !== tanpaPo);
    lepasTautanPo(lembar, baris);
    const barang = baris.map((i) => ({ produk: kolom(i, 7), qty: kolom(i, 8) === '' ? null : kolom(i, 8), satuan: kolom(i, 9) }));
    const po = tautkanPo(lembar, { toko, barang, noPo, hari, bukti: buktiKirim(sumber, noSj) }, (prioritas, hal, temuan, tindakan) => cek.push({ prioritas, hal, temuan, tindakan }));
    for (const i of baris) lembar.tulis('Pengiriman', i, [po?.nama || tanpaPo, po?.qty.get(kunciNama(kolom(i, 7))) ?? null], 12);
    hasil.push({ sumber, hal: [HAL.poMana(toko), HAL.bedaPo(toko)], cek });
  }
  return hasil;
}

function lepasPelunasan(lembar, sumber) {
  for (const i of lembar.cari('Pembayaran', (b) => b[7] === `Lunas lewat ${sumber}`)) lembar.tulis('Pembayaran', i, [F.statusBayar(i + 1)], 7);
}

/** Cari PO terbuka untuk kiriman ini dan tandai terkirim. Hanya kalau pasti satu; selain itu ditulis di Perlu Dicek. */
function tautkanPo(lembar, k, tandai) {
  const grup = new Map();
  for (const i of lembar.cari('PO', () => true)) {
    const [sumber, no, tgl, , toko, , , produk, qty, satuan, , , tglKirim, status, bukti] = lembar.tab.get('PO')[i];
    const kunci = `${sumber}|${no}|${toko}`;
    const g = grup.get(kunci) || { nama: sebutanPo(lembar, i), toko, tgl: tgl || tglKirim, status, bukti, baris: [] };
    g.baris.push({ i, produk, qty: Number(qty) || 0, satuan });
    grup.set(kunci, g);
  }
  const produkKirim = new Map();
  for (const b of k.barang) produkKirim.set(kunciNama(b.produk), { qty: (produkKirim.get(kunciNama(b.produk))?.qty || 0) + (b.qty || 0), satuan: b.satuan, jelas: b.qty != null });
  const terbuka = [...grup.values()].filter((g) => STATUS_PO_TERBUKA.includes(g.status) && !g.bukti);
  let calon = k.noPo ? terbuka.filter((g) => sama(g.nama, k.noPo)) : [];
  if (!calon.length && k.toko !== TOKO_KOSONG) calon = terbuka.filter((g) => sama(g.toko, k.toko) && (!g.tgl || (g.tgl <= k.hari + 1 && k.hari - g.tgl <= UMUR_PO_HARI)) && g.baris.some((b) => produkKirim.has(kunciNama(b.produk))));
  const pas = (g) => g.baris.every((b) => produkKirim.get(kunciNama(b.produk))?.qty === b.qty);
  for (const saring of [(g) => sama(g.toko, k.toko), pas]) if (calon.length > 1 && calon.filter(saring).length === 1) calon = calon.filter(saring);
  if (calon.length > 1) {
    tandai('Sedang', HAL.poMana(k.toko), `Ada ${calon.length} PO yang belum terkirim: ${calon.map((g) => g.nama).join(', ')}.`, 'Isi kolom PO terkait di tab Pengiriman, dan Status kirim di tab PO.');
    return null;
  }
  // tidak ada yang terbuka: mungkin kiriman susulan, atau statusnya sudah diisi orang. Cukup ditulis PO-nya.
  const g = calon[0] || [...grup.values()].find((x) => sama(x.nama, k.noPo));
  if (!g) return null;
  const qty = new Map();
  for (const b of g.baris) qty.set(kunciNama(b.produk), (qty.get(kunciNama(b.produk)) || 0) + b.qty);
  if (!calon.length) return { nama: g.nama, qty };

  const beda = [];
  for (const b of new Map(g.baris.map((x) => [kunciNama(x.produk), x])).values()) {
    const kirim = produkKirim.get(kunciNama(b.produk));
    const setara = !kirim || kirim.satuan === b.satuan || (SATUAN_SETARA.includes(kirim.satuan) && SATUAN_SETARA.includes(b.satuan));
    if (!kirim) beda.push(`${b.produk} tidak ikut dikirim`);
    else if (kirim.jelas && (kirim.qty !== qty.get(kunciNama(b.produk)) || !setara)) beda.push(`${b.produk}: PO ${qty.get(kunciNama(b.produk))} ${b.satuan || ''}, dikirim ${kirim.qty} ${kirim.satuan || ''}`.replace(/\s+(?=,|$)/g, ''));
  }
  for (const b of g.baris) lembar.tulis('PO', b.i, [beda.length ? 'Terkirim, jumlah beda' : 'Terkirim', k.bukti], 13);
  if (beda.length) tandai('Tinggi', HAL.bedaPo(k.toko), `${denganPo(g.nama)}. ${beda.join('. ')}.`, 'Pastikan memang sengaja, atau susulkan kekurangannya.');
  return { nama: g.nama, qty };
}

/** Yang sudah ada dibiarkan (Status-nya mungkin sudah diisi orang). Yang tidak berlaku lagi ditandai Selesai. */
function tulisCek(lembar, sumber, cek, cekLama) {
  const kunci = (hal, temuan) => `${hal}|${temuan}`;
  const ada = new Map(lembar.cari('Perlu Dicek', (b) => b[4] === sumber).map((i) => [kunci(lembar.isi('Perlu Dicek', i, 2), lembar.isi('Perlu Dicek', i, 3)), i]));
  const baru = new Set(cek.map((c) => kunci(c.hal, c.temuan)));
  for (const c of cek) {
    const lama = ada.get(kunci(c.hal, c.temuan));
    if (lama !== undefined) {
      // tadinya ditutup bot karena sudah beres, sekarang muncul lagi
      if (!cekLama.includes(kunci(c.hal, c.temuan)) && lembar.isi('Perlu Dicek', lama, 6) === 'Selesai') lembar.tulis('Perlu Dicek', lama, ['Belum'], 6);
      continue;
    }
    const no = Math.max(0, ...lembar.cari('Perlu Dicek', () => true).map((i) => Number(lembar.isi('Perlu Dicek', i, 0)) || 0)) + 1;
    ada.set(kunci(c.hal, c.temuan), lembar.tambah('Perlu Dicek', () => [no, c.prioritas, c.hal, c.temuan, sumber, c.tindakan, 'Belum']));
  }
  for (const k of cekLama) if (!baru.has(k) && ada.has(k) && lembar.isi('Perlu Dicek', ada.get(k), 6) !== 'Selesai') lembar.tulis('Perlu Dicek', ada.get(k), ['Selesai'], 6);
  return [...baru];
}

/** Laporan ditarik atau dibatalkan: barisnya dihapus dari semua tab, jejaknya tetap di Log Sumber. */
function hapusLaporan(lembar, sumber, status) {
  lepasTautanPo(lembar, lembar.cari('Pengiriman', (b) => b[0] === sumber));
  lepasPelunasan(lembar, sumber);
  for (const tab of ['PO', 'Pengiriman', 'Pembayaran', 'Produksi & Stok', 'Rusak & RB', 'Catatan Lain']) lembar.timpa(tab, sumber, []);
  for (const i of lembar.cari('Log Sumber', (b) => b[0] === sumber)) lembar.tulis('Log Sumber', i, ['Tidak dihitung', status === 'DITARIK' ? 'Laporan ditarik pengirimnya.' : 'Draf dibatalkan.'], 6);
}

function barisTugas(db, t, jenisLama) {
  const info = [t.kendala, t.catatan?.replace(/\n/g, ' '), t.tenggat?.length > 10 ? `Tenggat jam ${t.tenggat.slice(11).replace(':', '.')}` : null];
  return (r) => [T.formatId(t), serial(t.created_at.slice(0, 10)), t.isi, t.untuk_nama || T.namaDari(db, t.untuk_nomor), t.dari_nama || T.namaDari(db, t.dari_nomor), serial(t.tenggat?.slice(0, 10)), STATUS_TUGAS[t.status], serial(t.selesai_at?.slice(0, 10)), F.posisi(r), jenisLama || 'Kerja', info.filter(Boolean).join('. ')];
}

// ========== PUTARAN ==========

function buatPencatat({ db, api = null, urai = uraiLaporan, refDate = () => new Date() }) {
  let timer = null;
  let sibuk = false;
  let siap = false;
  let mati = null; // alasan berhenti sampai bot dinyalakan ulang
  let gagalBeruntun = 0;
  let jedaSampai = 0;
  let jedaFotoSampai = 0;
  const sheet = () => (api = api || buatApi(idSheet()));
  const keadaan = (kunci) => db.prepare('SELECT * FROM catat_sheets WHERE kunci = ?').get(kunci) || {};
  function simpanKeadaan(kunci, kolom) {
    const k = Object.keys(kolom);
    db.prepare(`INSERT INTO catat_sheets (kunci, ${k.join(', ')}) VALUES (?, ${k.map(() => '?').join(', ')}) ON CONFLICT(kunci) DO UPDATE SET ${k.map((x) => `${x} = excluded.${x}`).join(', ')}`).run(kunci, ...k.map((x) => kolom[x]));
  }

  const namaSheet = () => idSheet() || 'tanpa ID';

  /** Sheet-nya diganti: laporan yang tercatat di sheet lama tapi belum ada di sheet ini ditulis lagi, dari hasil urai yang tersimpan. */
  function susulkan(ada) {
    db.transaction(() => {
      const kurang = db.prepare("SELECT kunci FROM catat_sheets WHERE kunci LIKE 'LAP-%' AND penanda LIKE 'TERKIRIM|%'").all().filter((x) => !ada.has(x.kunci));
      for (const { kunci } of kurang) simpanKeadaan(kunci, { penanda: null });
      simpanKeadaan('TUGAS', { penanda: null });
      simpanKeadaan('SHEET', { penanda: namaSheet() });
      console.log(`📊 Sheet data diganti, ${kurang.length} laporan yang belum ada di sana akan ditulis.`);
    })();
  }

  /** Pertama kali: laporan yang sudah ada di sheet ditandai beres, setelah dipastikan sheet dan database ini memang sepasang. */
  async function siapkan() {
    const lembar = await Lembar.baca(sheet());
    const diSheet = lembar.cari('Log Sumber', (b) => /^LAP-\d+$/.test(b[0])).map((i) => ({ sumber: lembar.isi('Log Sumber', i, 0), judul: lembar.isi('Log Sumber', i, 5) }));
    if (db.prepare('SELECT 1 FROM catat_sheets LIMIT 1').get()) {
      if (keadaan('SHEET').penanda !== namaSheet()) susulkan(new Set(diSheet.map((x) => x.sumber)));
      return;
    }
    const pasangan = diSheet.map((x) => ({ ...x, lap: lapLib.getLaporan(db, lapLib.parseId(x.sumber)) }));
    if (pasangan.filter((x) => x.lap?.judul === x.judul).length < diSheet.length * 0.8) {
      mati = 'isi database bot ini beda dengan yang tercatat di sheet (SHEET_DATA_ID cuma boleh diisi di satu bot)';
      return;
    }
    db.transaction(() => {
      simpanKeadaan('SHEET', { penanda: namaSheet() });
      simpanKeadaan('MULAI', { penanda: wib(refDate().toISOString().slice(0, 19).replace('T', ' ')) });
      for (const { sumber, lap } of pasangan) if (lap) simpanKeadaan(sumber, { penanda: lap.updated_at <= EKSPOR_AWAL ? penanda(lap) : null });
    })();
  }

  function antrian() {
    return db.prepare(`
      SELECT l.id FROM laporan l LEFT JOIN catat_sheets c ON c.kunci = printf('LAP-%04d', l.id)
      WHERE (l.status = 'TERKIRIM' OR (l.status IN ('DITARIK', 'BATAL') AND c.kunci IS NOT NULL))
        AND (c.penanda IS NULL OR c.penanda <> l.status || '|' || l.versi || '|' || l.updated_at)
        AND (c.coba_lagi_at IS NULL OR c.coba_lagi_at <= datetime('now'))
      ORDER BY l.id LIMIT ?
    `).all(MAKS_SEKALI).map((r) => lapLib.getLaporan(db, r.id));
  }

  /** Error yang cuma menyangkut satu laporan: laporannya ditunda, yang lain jalan terus. */
  const soalLaporan = (err) => Object.assign(err, { soalLaporan: true });

  function tunda(lap, err) {
    const sumber = lapLib.formatId(lap.id);
    const lama = keadaan(sumber);
    const versiSama = lama.urai_penanda === penanda(lap);
    const gagal = (versiSama ? lama.gagal : 0) + 1;
    const menit = 2 ** Math.min(gagal, MAKS_JEDA_LAPORAN);
    simpanKeadaan(sumber, { urai_penanda: penanda(lap), urai_json: versiSama ? lama.urai_json : null, gagal, coba_lagi_at: new Date(Date.now() + menit * 60000).toISOString().slice(0, 19).replace('T', ' ') });
    console.error(`❌ ${sumber} gagal dicatat ke Sheets (${gagal}x), dicoba lagi ${menit} menit lagi: ${err.message}`);
  }

  /** Hasil urai laporan ini, dari simpanan kalau isinya belum berubah. */
  async function ambilUrai(lap, sumber, lembar, info) {
    const tercatat = uraiBatch(db, lap) || uraiBayar(db, lap); // sudah tercatat rapi, tidak perlu dibaca AI
    if (tercatat) return tercatat;
    const lama = keadaan(sumber);
    if (lama.urai_penanda === penanda(lap)) {
      if (lama.urai_json) return JSON.parse(lama.urai_json);
      if (lama.gagal >= MAKS_GAGAL_URAI) {
        return { po: [], kiriman: [], pembayaran: [], produksi: [], rusak: [], catatan: [], cek: [{ hal: `Belum terurai: ${potong(lap.judul, 70)}`, temuan: 'Laporan ini gagal dibaca otomatis, jadi cuma ditulis di Catatan Lain.', tindakan: 'Pindahkan isinya ke tab yang sesuai.' }] };
      }
    }
    const unik = (tab, kolom) => [...new Set(lembar.cari(tab, (b) => b[kolom]).map((i) => lembar.isi(tab, i, kolom)))];
    const produk = new Map(['PO', 'Pengiriman'].flatMap((tab) => lembar.cari(tab, (b) => b[7] && b[6] !== 'Belum jelas').map((i) => [kunciNama(lembar.isi(tab, i, 7)), { kategori: lembar.isi(tab, i, 6), produk: lembar.isi(tab, i, 7) }])));
    let hasil;
    try {
      hasil = await urai(lap, { tanggalLaporan: info.tanggal, pengirim: info.pengirim, referensi: { toko: unik('Toko', 0), produk: [...produk.values()], sales: unik('PO', 5).filter((s) => !s.includes('(')) } });
    } catch (err) {
      // layanan AI mati atau kuotanya habis bukan salah laporannya: semuanya menunggu, tidak dihitung gagal
      if (!('status' in err) || [400, 413].includes(err.status)) throw soalLaporan(err);
      throw new Error(`AI belum bisa dipakai: ${err.message}`);
    }
    simpanKeadaan(sumber, { urai_penanda: penanda(lap), urai_json: JSON.stringify(hasil), gagal: 0, coba_lagi_at: null });
    return hasil;
  }

  /** Laporan kembar yang tadi tidak ditulis karena sudah ada di laporan ini, dilihat lagi di putaran berikutnya. */
  function antrekanKembar(lembar, sumber) {
    for (const i of lembar.cari('Log Sumber', (b) => String(b[7] ?? '').includes(sudahTercatat(sumber)))) {
      db.prepare('UPDATE catat_sheets SET penanda = NULL WHERE kunci = ? AND urai_json IS NOT NULL').run(lembar.isi('Log Sumber', i, 0));
    }
  }

  function denyut(lembar) {
    if (lembar.isi(RINGKASAN, 2, 0) !== 'Data per') return;
    const kini = T.sekarang(refDate());
    lembar.tulis(RINGKASAN, 1, [`Diisi otomatis oleh bot. Terakhir ditulis ${T.tampilWaktu(kini)} WIB.`]);
    lembar.tulis(RINGKASAN, 2, [serial(kini.slice(0, 10))], 1);
  }

  async function catatLaporan(lap) {
    const sumber = lapLib.formatId(lap.id);
    const lembar = await Lembar.baca(sheet());
    const waktu = wib(lap.dikirim_at || lap.created_at);
    const info = { sumber, lap, waktu, tanggal: waktu.slice(0, 10), pengirim: lapLib.namaPengirim(db, lap) };
    const terkirim = lap.status === lapLib.STATUS.TERKIRIM;
    const urai = terkirim ? await ambilUrai(lap, sumber, lembar, info) : null;
    const barisPo = () => lembar.cari('PO', (b) => b[0] === sumber);
    const tokoPo = barisPo().map((i) => lembar.isi('PO', i, 4));
    const namaPo = new Set(barisPo().map((i) => sebutanPo(lembar, i)));
    const cekSumber = new Map(); // sumber -> hal di Perlu Dicek yang dibuat bot
    const cekLama = (x) => cekSumber.get(x) || JSON.parse(keadaan(x).cek_json || '[]');
    try {
      const { cek: hal } = terkirim ? tulisLaporan(lembar, { ...info, urai }) : { cek: [] };
      if (!terkirim) hapusLaporan(lembar, sumber, lap.status);
      cekSumber.set(sumber, tulisCek(lembar, sumber, hal, cekLama(sumber)));
      for (const i of barisPo()) {
        tokoPo.push(lembar.isi('PO', i, 4));
        namaPo.add(sebutanPo(lembar, i));
      }
      const sejak = serial(T.sekarang(refDate()).slice(0, 10)) - COCOK_ULANG_HARI;
      for (const k of cocokkanKiriman(lembar, { tokoPo, namaPo, sejak })) {
        const soalPo = (x) => k.hal.some((h) => x.startsWith(`${h}|`));
        const lama = cekLama(k.sumber);
        cekSumber.set(k.sumber, [...lama.filter((x) => !soalPo(x)), ...tulisCek(lembar, k.sumber, k.cek, lama.filter(soalPo))]);
      }
      denyut(lembar);
    } catch (err) {
      throw soalLaporan(err);
    }
    try {
      await lembar.simpan(sheet());
    } catch (err) {
      throw Number(err.status || err.code) === 400 ? soalLaporan(err) : err;
    }
    db.transaction(() => {
      simpanKeadaan(sumber, { penanda: penanda(lap), gagal: 0, coba_lagi_at: null });
      for (const [x, daftar] of cekSumber) db.prepare('UPDATE catat_sheets SET cek_json = ? WHERE kunci = ?').run(JSON.stringify(daftar), x);
      antrekanKembar(lembar, sumber);
    })();
    console.log(`📊 ${sumber} tercatat di Sheets (${terkirim ? lap.jenis : lap.status})`);
  }

  async function catatTugas() {
    const semua = db.prepare('SELECT * FROM tugas ORDER BY id').all();
    const sidik = crypto.createHash('sha1').update(JSON.stringify(semua.map((t) => barisTugas(db, t)(0)))).digest('hex');
    const hariIni = T.sekarang(refDate()).slice(0, 10);
    if (keadaan('TUGAS').penanda === sidik && keadaan('TANGGAL').penanda === hariIni) return;
    const lembar = await Lembar.baca(sheet());
    // nomor tugas berulang tiap tahun, jadi dikenali bersama tanggal dibuatnya
    const ada = new Map(lembar.cari('Tugas', () => true).map((i) => [`${lembar.isi('Tugas', i, 0)}|${lembar.isi('Tugas', i, 1)}`, i]));
    let jumlah = 0;
    for (const t of semua) {
      const i = ada.get(`${T.formatId(t)}|${serial(t.created_at.slice(0, 10))}`);
      // pengingat urusan pribadi tidak ditulis di sheet
      if (i === undefined && !t.tim && t.untuk_nomor === t.dari_nomor) continue;
      const buat = barisTugas(db, t, i === undefined ? null : lembar.isi('Tugas', i, 9));
      if (i === undefined) lembar.tambah('Tugas', buat);
      else {
        const baru = buat(i + 1);
        if (baru.every((v, k) => v?.rumus || (v ?? '') === lembar.isi('Tugas', i, k))) continue;
        lembar.tulis('Tugas', i, baru);
      }
      jumlah++;
    }
    denyut(lembar);
    if (lembar.berubah) await lembar.simpan(sheet());
    simpanKeadaan('TUGAS', { penanda: sidik });
    simpanKeadaan('TANGGAL', { penanda: hariIni });
    if (jumlah) console.log(`📊 ${jumlah} tugas diperbarui di Sheets`);
  }

  /** Tautan file di Drive ditulis di kolom Foto pada semua baris milik sumbernya. Gagal di sini tidak menahan laporan. */
  async function catatFoto() {
    const daftar = tautanPerSumber(db);
    if (!daftar.size || Date.now() < jedaFotoSampai) return;
    // laporan yang baru ditulis bisa menambah baris yang belum ada tautannya
    const tertulis = db.prepare("SELECT kunci, penanda FROM catat_sheets WHERE kunci LIKE 'LAP-%' ORDER BY kunci").all();
    const sidik = crypto.createHash('sha1').update(JSON.stringify([idSheet(), [...daftar], tertulis])).digest('hex');
    if (keadaan('FOTO').penanda === sidik) return;
    try {
      const lembar = await Lembar.baca(sheet());
      let jumlah = 0;
      for (const tab of lembar.tabFoto) {
        for (const i of lembar.cari(tab, (b) => daftar.has(b[0]))) {
          const tautan = daftar.get(lembar.isi(tab, i, 0));
          if (lembar.isi(tab, i, KOLOM[tab].length) === tautan.map((t) => t.teks).join(', ')) continue;
          lembar.tulisTautan(tab, i, tautan);
          jumlah++;
        }
      }
      if (jumlah) {
        denyut(lembar);
        await lembar.simpan(sheet());
        console.log(`📊 Tautan foto ditulis di ${jumlah} baris Sheets`);
      }
      simpanKeadaan('FOTO', { penanda: sidik });
    } catch (err) {
      jedaFotoSampai = Date.now() + JEDA_FOTO_GAGAL_MENIT * 60000;
      console.error(`❌ Tautan foto belum tertulis di Sheets, dicoba lagi ${JEDA_FOTO_GAGAL_MENIT} menit lagi: ${err.message}`);
    }
  }

  async function cek() {
    if (sibuk || mati || Date.now() < jedaSampai) return;
    sibuk = true;
    try {
      if (!siap) {
        await siapkan();
        if (mati) {
          console.error(`❌ Pencatatan ke Sheets dimatikan: ${mati}.`);
          return;
        }
        siap = true;
      }
      await catatTugas();
      for (const lap of antrian()) {
        try {
          await catatLaporan(lap);
        } catch (err) {
          if (!err.soalLaporan) throw err;
          tunda(lap, err);
        }
      }
      await catatFoto();
      gagalBeruntun = 0;
    } catch (err) {
      const menit = JEDA_GAGAL_MENIT[Math.min(gagalBeruntun++, JEDA_GAGAL_MENIT.length - 1)];
      jedaSampai = Date.now() + menit * 60000;
      const izin = /permission/i.test(err.message) ? ' Sheet-nya belum di-share sebagai Editor ke akun Google bot.' : '';
      console.error(`❌ Pencatatan ke Sheets tertunda, dicoba lagi ${menit} menit lagi: ${err.message.replace(/\.$/, '')}.${izin}`);
    } finally {
      sibuk = false;
    }
  }

  return {
    cek,
    alasanMati: () => mati,
    /** Aman dipanggil ulang saat bot tersambung lagi. */
    mulai() {
      if (!idSheet() || !process.env.GOOGLE_SERVICE_ACCOUNT_PATH) return 'Catat ke Google Sheets: mati (isi SHEET_DATA_ID)';
      clearInterval(timer);
      timer = setInterval(cek, JEDA_CEK_MS);
      timer.unref?.();
      cek();
      return `Catat ke Google Sheets: aktif (${idSheet()})`;
    },
  };
}

module.exports = { buatPencatat, tulisLaporan, idSheet };
