// Normalisasi teks & kemiripan string untuk pencocokan toko/produk (PRD 6.5)

/**
 * Normalisasi teks: huruf kecil, hapus tanda baca, hapus kata "pt" yang berdiri sendiri,
 * seragamkan "ml"/"Ml" (mis. "250ml" -> "250 ml"), rapikan spasi ganda.
 */
function normalTeks(str) {
  if (str == null) return '';
  let s = String(str)
    .toLowerCase()
    .replace(/[()[\]{}.,/\\\-_:;'"!?&+]+/g, ' ')
    .replace(/\bpt\b/g, ' ')
    .replace(/(\d+)\s*ml\b/g, '$1 ml')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function tokenize(str) {
  const n = normalTeks(str);
  return n ? n.split(' ') : [];
}

function jaccard(tokensA, tokensB) {
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function levenshteinRatio(a, b) {
  if (!a && !b) return 1;
  const maks = Math.max(a.length, b.length);
  if (maks === 0) return 1;
  return 1 - levenshtein(a, b) / maks;
}

/**
 * Gabungan Jaccard token + Levenshtein ratio (0..1).
 * Bobot 0.4 Jaccard + 0.6 Levenshtein agar typo 1-2 huruf tetap >= 0.75.
 */
function skorKemiripan(a, b) {
  const na = normalTeks(a);
  const nb = normalTeks(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const jac = jaccard(na.split(' '), nb.split(' '));
  const lev = levenshteinRatio(na, nb);
  return 0.4 * jac + 0.6 * lev;
}

module.exports = {
  normalTeks,
  tokenize,
  jaccard,
  levenshtein,
  levenshteinRatio,
  skorKemiripan,
};
