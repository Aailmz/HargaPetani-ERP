// Berkas yang ikut di tugas, siaran, dan obrolan lewat bot.

const fs = require('fs');
const path = require('path');

const ada = (f) => !!f.path && fs.existsSync(f.path);

/**
 * Salin ke folder data dan kembalikan bentuk yang disimpan di database. Aslinya dibiarkan, karena file yang sama
 * bisa sekaligus masuk laporan; file sementara dihapus handler di akhir giliran.
 */
function salinFile(files, dir, awalan) {
  fs.mkdirSync(dir, { recursive: true });
  return files.filter(ada).map((f, i) => {
    const tujuan = path.join(dir, `${awalan}-${i + 1}-${Date.now().toString(36)}${path.extname(f.path)}`);
    fs.copyFileSync(f.path, tujuan);
    f.ikut = true;
    return { path: tujuan, nama_asli: f.nama_asli || f.namaAsli || null, mimetype: f.mimetype || null, tipe: f.tipe, ukuran: f.ukuran || 0 };
  });
}

module.exports = { ada, salinFile };
