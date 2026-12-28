// Spreadsheet tiruan di memori untuk komunikasi/catat-sheets.js: mengerti permintaan batchUpdate yang dipakai bot.
const { KOLOM, KOLOM_FOTO, TAB_FOTO, RINGKASAN } = require('../komunikasi/lembar');

/** isiAwal: { tab: [[...], ...] } tanpa baris judul. */
function buatSheetTiruan(isiAwal = {}, { jumlahBaris = 1000, hariIni = 46384, kolomFoto = true } = {}) {
  const judulFoto = (nama) => (kolomFoto && TAB_FOTO.includes(nama) ? [KOLOM_FOTO] : []);
  const tab = new Map(Object.entries(KOLOM).map(([nama, judul]) => [nama, [[...judul, ...judulFoto(nama)], ...(isiAwal[nama] || [])].map((b) => [...b])]));
  tab.set(RINGKASAN, [['Data bot'], ['Sumber'], ['Data per', hariIni]]);
  const nama = [...tab.keys()];
  const grid = Object.fromEntries(nama.map((n) => [n, jumlahBaris]));
  const S = { gagal: null, permintaan: [], tulis: 0 };

  /** Cuma rumus status yang hasilnya dibaca lagi oleh bot. */
  function hitung(v, b) {
    if (typeof v !== 'string' || !v.startsWith('=')) return v ?? '';
    const kini = tab.get(RINGKASAN)[2][1];
    if (v.includes('"Menunggu kirim"')) return b[12] && b[12] < kini ? 'Tidak ada catatan kirim' : 'Menunggu kirim';
    if (v.includes('"Belum ada bukti masuk"')) return !b[6] ? 'Perlu dicek' : b[6] < kini ? 'Belum ada bukti masuk' : 'Belum jatuh tempo';
    return '';
  }

  const api = {
    async meta() {
      if (S.gagal) throw S.gagal;
      return nama.map((n, i) => ({ sheetId: i + 100, nama: n, jumlahBaris: grid[n] }));
    },
    async baca(ranges) {
      return ranges.map((r) => {
        const baris = tab.get(r.match(/^'(.+)'!/)[1]).map((b) => Array.from(b, (v) => hitung(v, b)));
        while (baris.length && baris.at(-1).every((v) => v === '')) baris.pop();
        return baris;
      });
    },
    async format(daftar) {
      return new Map(daftar.map((n) => [n, KOLOM[n].map((k) => ({ userEnteredFormat: { contoh: `${n}/${k}` } }))]));
    },
    async ubah(requests) {
      if (S.gagalTulis) throw S.gagalTulis;
      S.permintaan.push(requests);
      S.tulis++;
      const dari = (id) => nama[id - 100];
      for (const q of requests) {
        if (q.updateCells) {
          const { start, rows } = q.updateCells;
          if (start.rowIndex >= grid[dari(start.sheetId)]) throw new Error('di luar grid');
          const t = tab.get(dari(start.sheetId));
          while (t.length <= start.rowIndex) t.push([]);
          rows[0].values.forEach((c, k) => { const e = c.userEnteredValue || {}; t[start.rowIndex][start.columnIndex + k] = e.formulaValue ?? e.numberValue ?? e.stringValue ?? ''; });
        } else if (q.deleteDimension) {
          const { sheetId, startIndex, endIndex } = q.deleteDimension.range;
          tab.get(dari(sheetId)).splice(startIndex, endIndex - startIndex);
        } else if (q.appendDimension) grid[dari(q.appendDimension.sheetId)] += q.appendDimension.length;
        else throw new Error(`permintaan tidak dikenal: ${Object.keys(q)}`);
      }
    },
  };
  /** Baris tab (tanpa judul) sebagai objek, status rumus sudah dihitung. */
  const lihat = (n) => tab.get(n).slice(1).map((b) => Object.fromEntries(KOLOM[n].map((k, i) => [k, hitung(b[i], b)])));
  const foto = (n) => tab.get(n).slice(1).map((b) => b[KOLOM[n].length] ?? '');
  return { api, S, tab, lihat, foto, grid };
}

module.exports = { buatSheetTiruan };
