// Isi sheet data bot (SHEET_DATA_ID) yang dibaca sekali, diubah di memori, lalu ditulis dalam satu batch.
// Rumus memakai titik koma karena format bahasa sheet-nya Indonesia; koma di sana berarti desimal.

const { getSheets } = require('../sheets');

const KOLOM = {
  PO: ['Sumber', 'No. PO', 'Tgl PO', 'Bulan', 'Toko', 'Sales / pemesan', 'Kategori', 'Produk', 'Qty', 'Satuan', 'Harga satuan (Rp)', 'Nilai (Rp)', 'Tgl kirim diminta', 'Status kirim', 'Bukti kirim', 'Hitung PO', 'Catatan'],
  Pengiriman: ['Sumber', 'No. surat jalan', 'Tgl kirim', 'Toko', 'Pengirim', 'Penerima', 'Kategori', 'Produk', 'Qty', 'Satuan', 'Harga satuan (Rp)', 'Nilai (Rp)', 'PO terkait', 'Qty di PO', 'Selisih qty', 'Hitung SJ', 'Catatan'],
  Pembayaran: ['Sumber', 'Tanggal', 'Dari', 'Jenis', 'Bank', 'Nominal (Rp)', 'Jatuh tempo', 'Status', 'Untuk', 'Catatan'],
  'Produksi & Stok': ['Sumber', 'Tanggal', 'Jenis', 'Produk', 'Bahan (kg)', 'Jumlah', 'Satuan', 'Liter per kg bahan', 'Catatan'],
  'Rusak & RB': ['Sumber', 'Tgl lapor', 'Toko', 'RTD Lemon Madu', 'Kondisi', 'Botol', 'Catatan'],
  Toko: ['Toko', 'PIC', 'No. WA', 'Alamat', 'Jumlah PO', 'Nilai PO (Rp)', 'Jumlah kiriman', 'Nilai kiriman (Rp)'],
  Tugas: ['No.', 'Dibuat', 'Tugas', 'Untuk', 'Dari', 'Tenggat', 'Status', 'Selesai', 'Posisi tenggat', 'Jenis', 'Catatan'],
  'Catatan Lain': ['Sumber', 'Tanggal', 'Jenis', 'Toko / pihak', 'Isi', 'Tindak lanjut', 'Grup'],
  'Log Sumber': ['Sumber', 'Masuk (WIB)', 'Grup / chat', 'Pengirim', 'Jenis di bot', 'Judul di bot', 'Masuk ke tab', 'Keterangan'],
  'Perlu Dicek': ['No.', 'Prioritas', 'Hal', 'Yang ditemukan', 'Sumber', 'Yang perlu dilakukan', 'Status'],
};
const RINGKASAN = 'Ringkasan';
const TAMBAH_BARIS = 200;
const BATAS_WAKTU = { timeout: 30000 };

/** "2026-12-28" atau "2026-12-28 14:05" jadi angka tanggal Sheets. */
const serial = (waktu) => (waktu ? Date.parse(`${waktu.slice(0, 10)}T${waktu.slice(11, 16) || '00:00'}:00Z`) / 86400000 + 25569 : null);
/** nilai = perkiraan hasilnya, dipakai selama batch ini belum tertulis. */
const rumus = (teks, nilai = '') => ({ rumus: teks, nilai });

const kosong = (v) => v === null || v === undefined || v === '';
const nilaiSel = (v) => (kosong(v) ? '' : v.rumus ? v.nilai : v);
/** Teks dari chat selalu ditulis sebagai teks, jadi "=..." kiriman orang tidak pernah jalan sebagai rumus. */
function sel(v) {
  if (kosong(v)) return {};
  if (v.rumus) return { userEnteredValue: { formulaValue: v.rumus } };
  return { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } };
}

function buatApi(id) {
  const s = () => getSheets().spreadsheets;
  return {
    async meta() {
      const r = await s().get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title,gridProperties.rowCount)' }, BATAS_WAKTU);
      return r.data.sheets.map((x) => ({ sheetId: x.properties.sheetId, nama: x.properties.title, jumlahBaris: x.properties.gridProperties.rowCount }));
    },
    async baca(ranges) {
      const r = await s().values.batchGet({ spreadsheetId: id, ranges, valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' }, BATAS_WAKTU);
      return r.data.valueRanges.map((v) => v.values || []);
    },
    ubah: (requests) => s().batchUpdate({ spreadsheetId: id, requestBody: { requests } }, BATAS_WAKTU),
  };
}

class Lembar {
  constructor(meta, tab) {
    this.meta = meta;
    this.tab = tab;
    this.requests = [];
    this.hapusan = [];
  }

  static async baca(api) {
    const meta = new Map((await api.meta()).map((x) => [x.nama, { ...x }]));
    const nama = Object.keys(KOLOM);
    const hilang = [...nama, RINGKASAN].filter((n) => !meta.has(n));
    if (hilang.length) throw new Error(`Tab ${hilang.join(', ')} tidak ada di sheet. Kembalikan nama tabnya.`);
    const huruf = (n) => String.fromCharCode(64 + n);
    const isi = await api.baca([...nama.map((n) => `'${n}'!A:${huruf(KOLOM[n].length)}`), `'${RINGKASAN}'!A1:B3`]);
    const tab = new Map([...nama, RINGKASAN].map((n, i) => [n, isi[i].map((b) => [...b])]));
    for (const n of nama) {
      const beda = KOLOM[n].findIndex((k, i) => String(tab.get(n)[0]?.[i] ?? '').trim() !== k);
      if (beda >= 0) throw new Error(`Judul kolom ${huruf(beda + 1)} di tab ${n} seharusnya "${KOLOM[n][beda]}". Kembalikan dulu supaya datanya tidak salah kolom.`);
    }
    return new Lembar(meta, tab);
  }

  /** Nomor baris (dari 0, header = 0) yang cocok. */
  cari(tab, cocok) {
    return this.tab.get(tab).flatMap((b, i) => (i && b.length && cocok(b, i) ? [i] : []));
  }

  isi(tab, i, kolom) {
    return this.tab.get(tab)[i]?.[kolom] ?? '';
  }

  /** Tulis mulai kolom tertentu di satu baris. */
  tulis(tab, i, nilai, kolom = 0) {
    const baris = this.tab.get(tab);
    baris[i] = baris[i] || [];
    nilai.forEach((v, k) => { baris[i][kolom + k] = nilaiSel(v); });
    this.requests.push({ updateCells: { start: { sheetId: this.meta.get(tab).sheetId, rowIndex: i, columnIndex: kolom }, rows: [{ values: nilai.map(sel) }], fields: 'userEnteredValue' } });
  }

  /** Baris baru di bawah data terakhir, dengan format seperti baris data pertama. buat(nomor baris di Sheets) -> isi baris. */
  tambah(tab, buat) {
    const m = this.meta.get(tab);
    const baris = this.tab.get(tab);
    let i = baris.length;
    const akanDihapus = (n) => this.hapusan.some((h) => h.sheetId === m.sheetId && h.i === n);
    while (i > 1 && !(baris[i - 1] || []).some((v) => !kosong(v)) && !akanDihapus(i - 1)) i--;
    if (i >= m.jumlahBaris) {
      this.requests.push({ appendDimension: { sheetId: m.sheetId, dimension: 'ROWS', length: TAMBAH_BARIS } });
      m.jumlahBaris += TAMBAH_BARIS;
    }
    this.tulis(tab, i, buat(i + 1));
    const rentang = (a) => ({ sheetId: m.sheetId, startRowIndex: a, endRowIndex: a + 1, startColumnIndex: 0, endColumnIndex: KOLOM[tab].length });
    if (i > 1) this.requests.push({ copyPaste: { source: rentang(1), destination: rentang(i), pasteType: 'PASTE_FORMAT' } });
    return i;
  }

  hapus(tab, i) {
    this.tab.get(tab)[i] = [];
    this.hapusan.push({ sheetId: this.meta.get(tab).sheetId, i });
  }

  /** Samakan baris milik satu sumber: yang sudah ada ditimpa di tempatnya, kurangnya ditambah, sisanya dihapus. */
  timpa(tab, sumber, pembuat) {
    const ada = this.cari(tab, (b) => b[0] === sumber);
    pembuat.forEach((buat, k) => (k < ada.length ? this.tulis(tab, ada[k], buat(ada[k] + 1)) : this.tambah(tab, buat)));
    for (const i of ada.slice(pembuat.length)) this.hapus(tab, i);
  }

  get berubah() {
    return this.requests.length + this.hapusan.length > 0;
  }

  async simpan(api) {
    // dihapus terakhir dan dari bawah, supaya nomor baris di permintaan lain tetap benar
    const hapus = [...this.hapusan].sort((a, b) => b.i - a.i).map(({ sheetId, i }) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } } }));
    await api.ubah([...this.requests, ...hapus]);
    this.requests = [];
    this.hapusan = [];
  }
}

module.exports = { Lembar, buatApi, KOLOM, RINGKASAN, serial, rumus };
