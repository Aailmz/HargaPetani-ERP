// Satuan dan jumlah barang. Minuman dihitung per botol, sayur dan buah bisa 0,5 kg.

const SINONIM = {
  Botol: ['botol', 'btl', 'botl', 'bottle', 'bt'],
  Karton: ['karton', 'krt', 'ktn', 'ctn', 'carton'],
  Dus: ['dus', 'dos', 'kardus'],
  Pack: ['pack', 'pak', 'pck', 'pk'],
  Pcs: ['pcs', 'pc', 'piece', 'pieces'],
  Buah: ['buah', 'bh', 'biji'],
  Kg: ['kg', 'kilo', 'kilogram', 'kgs'],
  Gram: ['gram', 'gr', 'g'],
  Liter: ['liter', 'ltr', 'lt', 'l'],
  Ton: ['ton'],
  Ons: ['ons'],
  Karung: ['karung', 'krg', 'sak'],
  Ikat: ['ikat', 'iket'],
};
const PETA = new Map(Object.entries(SINONIM).flatMap(([baku, daftar]) => daftar.map((x) => [x, baku])));
const BOLEH_PECAHAN = new Set(['Kg', 'Gram', 'Liter', 'Ton', 'Ons']);
const MAKS_QTY = 99999;

/** "btl" -> "Botol", "KG" -> "Kg". Satuan yang tidak dikenal dipakai apa adanya. null kalau kosong. */
function rapikanSatuan(satuan) {
  const s = String(satuan ?? '').trim().replace(/\.$/, '');
  if (!s) return null;
  return PETA.get(s.toLowerCase()) || s[0].toUpperCase() + s.slice(1).toLowerCase();
}

/** Buang sisa pecahan komputer (0.1 + 0.2), paling banyak tiga angka di belakang koma. */
const bulatQty = (n) => Math.round(Number(n) * 1000) / 1000;

/** Jumlah yang masuk akal: lebih dari 0, dan hanya timbangan atau cairan yang boleh pecahan. */
function qtySah(qty, satuan = 'Botol') {
  const n = Number(qty);
  if (qty === null || qty === '' || !Number.isFinite(n) || n <= 0 || n > MAKS_QTY) return false;
  return Number.isInteger(n) || (BOLEH_PECAHAN.has(rapikanSatuan(satuan)) && bulatQty(n) === n);
}

const tampilQty = (n) => String(bulatQty(n)).replace('.', ',');
const hitungTotal = (qty, harga) => Math.round(Number(qty) * Number(harga));

module.exports = { MAKS_QTY, rapikanSatuan, bulatQty, qtySah, tampilQty, hitungTotal };
