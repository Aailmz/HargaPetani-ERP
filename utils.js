const ZONA = 'Asia/Jakarta';

function formatWaktu(date = new Date()) {
  return date.toLocaleString('id-ID', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
    timeZone: ZONA,
  }).replace(/\./g, ':');
}

/** created_at dari SQLite (CURRENT_TIMESTAMP, UTC, format "YYYY-MM-DD HH:MM:SS") -> waktu lokal terformat. */
function formatWaktuDb(str) {
  if (!str) return '';
  const d = new Date(String(str).replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? String(str) : formatWaktu(d);
}

function potong(teks, maks) {
  const s = String(teks ?? '');
  // emoji terdiri dari dua kode; kalau terpotong di tengahnya, API AI menolak seluruh permintaan
  return s.length > maks ? s.slice(0, maks - 1).replace(/[\uD800-\uDBFF]$/, '') + '…' : s;
}

/** Ambil bagian nomor dari jid ("62812xxx:5@s.whatsapp.net" -> "62812xxx"). */
function nomorDariJid(jid) {
  return String(jid || '').split('@')[0].split(':')[0];
}

/** Format integer rupiah dengan titik ribuan tanpa awalan "Rp" (contoh: 1260000 -> "1.260.000"). */
function rupiah(n) {
  const num = Math.round(Number(n) || 0);
  const neg = num < 0;
  const s = String(Math.abs(num)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return neg ? `-${s}` : s;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Tanggal hari ini di WIB dalam format YYYY-MM-DD. */
function hariIniWIB(refDate = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(refDate);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  const d = parts.find((p) => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

function geserHari(isoDate, deltaHari) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaHari));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

const BULAN_MAP = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  mei: 5,
  may: 5,
  jun: 6,
  jul: 7,
  agu: 8,
  aug: 8,
  agt: 8,
  sep: 9,
  okt: 10,
  oct: 10,
  nov: 11,
  des: 12,
  dec: 12,
};

function validYMD(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * Parse berbagai format tanggal ke YYYY-MM-DD (mengembalikan null jika gagal).
 * Mendukung: Date, YYYY-MM-DD, DD/MM/YYYY, "6 Mei 2026", "09 Juni 2026", "1-Sep-26",
 * "21 nov", "hari ini", "kemarin", "besok".
 */
function parseTanggalIndo(input, refDate = new Date()) {
  if (input == null || input === '') return null;

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    // ExcelJS mengembalikan tanggal sebagai UTC midnight
    if (input.getUTCHours() === 0 && input.getUTCMinutes() === 0 && input.getUTCSeconds() === 0) {
      return validYMD(input.getUTCFullYear(), input.getUTCMonth() + 1, input.getUTCDate());
    }
    return hariIniWIB(input);
  }

  const raw = String(input).trim();
  if (!raw) return null;
  const low = raw.toLowerCase();

  const today = hariIniWIB(refDate);
  const tahunRef = Number(today.slice(0, 4));

  if (low === 'hari ini' || low === 'today' || low === 'sekarang') return today;
  if (low === 'kemarin' || low === 'yesterday') return geserHari(today, -1);
  if (low === 'besok' || low === 'tomorrow') return geserHari(today, 1);

  // YYYY-MM-DD (atau ISO dengan T)
  let m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (m) return validYMD(Number(m[1]), Number(m[2]), Number(m[3]));

  // DD/MM/YYYY atau DD-MM-YYYY (juga YY)
  m = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    return validYMD(y, Number(m[2]), Number(m[1]));
  }

  // "6 Mei 2026", "09 Juni 2026", "1-Sep-26", "21 nov"
  m = low.match(/^(\d{1,2})[\s\-/]+([a-z]{3,})(?:[\s\-/,]+(\d{2,4}))?$/);
  if (m) {
    const d = Number(m[1]);
    const blnKey = m[2].slice(0, 3);
    const bln = BULAN_MAP[blnKey];
    if (!bln) return null;
    let y = m[3] ? Number(m[3]) : tahunRef;
    if (y < 100) y += 2000;
    return validYMD(y, bln, d);
  }

  return null;
}

/** Format YYYY-MM-DD atau Date -> DD/MM/YYYY */
function tglDMY(date) {
  const iso = parseTanggalIndo(date);
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** Format YYYY-MM-DD atau Date -> DDMM (contoh: 2026-11-21 -> "2111") */
function ddmm(date) {
  const iso = parseTanggalIndo(date);
  if (!iso) return '';
  const [, m, d] = iso.split('-');
  return `${d}${m}`;
}

const SATUAN = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];

/** Angka -> kata bahasa Indonesia (untuk kwitansi). 1260000 -> "Satu Juta Dua Ratus Enam Puluh Ribu". */
function terbilang(n) {
  const x = Math.floor(Math.abs(Number(n) || 0));
  if (x === 0) return 'Nol';
  const kata = (v) => {
    if (v < 12) return SATUAN[v];
    if (v < 20) return `${SATUAN[v - 10]} Belas`;
    if (v < 100) return `${SATUAN[Math.floor(v / 10)]} Puluh ${kata(v % 10)}`;
    if (v < 200) return `Seratus ${kata(v - 100)}`;
    if (v < 1000) return `${SATUAN[Math.floor(v / 100)]} Ratus ${kata(v % 100)}`;
    if (v < 2000) return `Seribu ${kata(v - 1000)}`;
    if (v < 1e6) return `${kata(Math.floor(v / 1000))} Ribu ${kata(v % 1000)}`;
    if (v < 1e9) return `${kata(Math.floor(v / 1e6))} Juta ${kata(v % 1e6)}`;
    if (v < 1e12) return `${kata(Math.floor(v / 1e9))} Miliar ${kata(v % 1e9)}`;
    return `${kata(Math.floor(v / 1e12))} Triliun ${kata(v % 1e12)}`;
  };
  return kata(x).replace(/\s+/g, ' ').trim();
}

module.exports = {
  BULAN_MAP,
  terbilang,
  formatWaktu,
  formatWaktuDb,
  potong,
  nomorDariJid,
  rupiah,
  hariIniWIB,
  geserHari,
  parseTanggalIndo,
  tglDMY,
  ddmm,
};
