// Penerima foto dari bot WhatsApp Aljabar.
// Skrip ini berjalan di akun Google pemiliknya. Bot mengirim file ke sini, lalu file disimpan di Drive akun ini.
// Yang bisa dilakukan bot lewat skrip ini cuma menambah file. Ia tidak bisa membaca, mengubah, atau menghapus isi Drive.

const KUNCI = 'GANTI_DENGAN_KUNCI_ACAK'; // rahasia: sama dengan DRIVE_FOTO_KUNCI di .env bot, jangan dibagikan
const NAMA_FOLDER = 'Foto Bot Aljabar';

function doGet() {
  return ContentService.createTextOutput('Penerima foto bot Aljabar aktif.');
}

function doPost(e) {
  let p;
  try {
    p = JSON.parse(e.postData.contents);
  } catch (err) {
    return jawab({ ok: false, error: 'isi permintaan tidak terbaca' });
  }
  if (!p || p.kunci !== KUNCI || KUNCI.startsWith('GANTI')) return jawab({ ok: false, error: 'kunci salah' });
  if (!p.cek && !(/^[\w.-]{3,120}$/.test(p.nama) && /^\d{4}-\d{2}$/.test(p.bulan) && p.isi)) {
    return jawab({ ok: false, error: 'nama, bulan, atau isi file tidak lengkap' });
  }

  const kunciJalan = LockService.getScriptLock();
  try {
    kunciJalan.waitLock(30000);
    const utama = folderUtama();
    if (p.cek) return jawab({ ok: true, folder: utama.getUrl() });
    const folder = subFolder(utama, p.bulan);
    const lama = cariFile(folder, p.nama); // kiriman ulang tidak membuat file dobel
    const file = lama || folder.createFile(Utilities.newBlob(Utilities.base64Decode(p.isi), p.mimetype || 'application/octet-stream', p.nama));
    return jawab({ ok: true, url: file.getUrl(), baru: !lama });
  } catch (err) {
    return jawab({ ok: false, error: String(err) });
  } finally {
    kunciJalan.releaseLock();
  }
}

function jawab(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

/** Folder dikenali dari ID-nya, jadi boleh dipindah atau diganti namanya. */
function folderUtama() {
  const simpanan = PropertiesService.getScriptProperties();
  const id = simpanan.getProperty('FOLDER');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (err) {
      // foldernya sudah dihapus: dibuat baru di bawah
    }
  }
  const baru = DriveApp.createFolder(NAMA_FOLDER);
  simpanan.setProperty('FOLDER', baru.getId());
  return baru;
}

function subFolder(utama, nama) {
  const it = utama.getFoldersByName(nama);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return utama.createFolder(nama);
}

function cariFile(folder, nama) {
  const it = folder.getFilesByName(nama);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return null;
}
