// Pengaman saat laporan dirapikan model: angka di hasil rapi dibandingkan dengan pesan aslinya.

const KATA = { satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10, sebelas: 11, selusin: 12, lusin: 12, setengah: 0.5, seratus: 100, seribu: 1000 };
const BULAN = 'jan|feb|mar|apr|mei|may|jun|jul|agu|aug|agt|sep|okt|oct|nov|des|dec';
const KALI = { rb: 1e3, ribu: 1e3, k: 1e3, jt: 1e6, juta: 1e6 };

/** Tanggal, jam, penomoran daftar, dan nomor laporan dibuang karena wajar berubah saat dirapikan. */
function bersih(teks) {
  return String(teks || '')
    .replace(/LAP-\d+/gi, ' ')
    .replace(/^\s*\d{1,2}[.)]\s+/gm, ' ')
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}\b/g, ' ')
    .replace(new RegExp(`\\b\\d{1,2}[\\s-]+(?:${BULAN})[a-z]*(?:[\\s-]+\\d{2,4}\\b)?`, 'gi'), ' ')
    .replace(/\b(?:jam|pukul|pkl)\s*\d{1,2}(?:[.:]\d{2})?/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ');
}

function nilai(s) {
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) return Number(s.replace(/[.,]/g, ''));
  return Number(s.replace(/,/g, '.'));
}

function ambilAngka(teks, { denganKata = false } = {}) {
  const s = bersih(teks);
  const hasil = new Map(); // nilai -> tulisan asli
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)*)(?:\s*(rb|ribu|k|jt|juta)\b)?/gi)) {
    const teksAngka = m[1];
    if (teksAngka.replace(/\D/g, '').length >= 9) continue; // nomor telepon, rekening, dokumen
    const n = nilai(teksAngka);
    if (!Number.isFinite(n)) continue;
    hasil.set(m[2] ? n * KALI[m[2].toLowerCase()] : n, m[0].trim());
    if (m[2] && denganKata) hasil.set(n, m[0].trim());
  }
  if (denganKata) for (const [kata, n] of Object.entries(KATA)) if (new RegExp(`\\b${kata}\\b`, 'i').test(s)) hasil.set(n, kata);
  return hasil;
}

/**
 * @returns {{baru: string[], hilang: string[]}} baru = ada di hasil rapi tapi tidak di sumber; hilang = sebaliknya.
 */
function bandingkanAngka(sumber, isi) {
  const dariSumber = ambilAngka(sumber, { denganKata: true });
  const dariIsi = ambilAngka(isi);
  const isiLonggar = ambilAngka(isi, { denganKata: true });
  return {
    baru: [...dariIsi].filter(([n]) => !dariSumber.has(n)).map(([, t]) => t),
    hilang: [...ambilAngka(sumber)].filter(([n]) => !isiLonggar.has(n)).map(([, t]) => t),
  };
}

module.exports = { ambilAngka, bandingkanAngka };
