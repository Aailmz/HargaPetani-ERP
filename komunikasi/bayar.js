// Pembayaran invoice di mode komunikasi. Orang mengirim laporan PEMBAYARAN seperti biasa, dan datanya (dok.bayar) dicatat setelah
// laporannya terkirim: dari keuangan atau operator langsung resmi, dari orang lain menunggu "ok" keuangan.
// Invoice yang dibayar dan pembagiannya dihitung sistem. Uang untuk invoice di luar sistem tetap jadi laporan biasa.

const lapLib = require('./laporan');
const { JENIS } = require('./konfig');
const P = require('../erp/pembayaran');
const kartuLib = require('../erp/kartu');
const { getInvoice } = require('../erp/invoice');
const { jidDariNomor } = require('../erp/notif');
const { punyaPeran, nomorDenganPeran, getPengguna } = require('../erp/pengguna');
const { rupiah: angkaRupiah, tglDMY, hariIniWIB, parseTanggalIndo } = require('../utils');

const RESMI = ['KEUANGAN', 'OPERATOR'];
const PENCATAT = [...RESMI, 'SALES', 'DRIVER']; // driver kadang membawa uang tunai dari toko
const LIHAT_SISA = [...RESMI, 'SALES'];
const POTONGAN_WAJAR = 10000; // kurang bayar sekecil ini biasanya biaya admin bank
const { STATUS_BAYAR } = P;
const METODE = { TRANSFER: 'Transfer', CEK_GIRO: 'Cek/giro', TUNAI: 'Tunai', SETORAN: 'Setoran', LAINNYA: 'Lainnya' };

/** "kwitansi", "ok bikinin kwitansinya dong". */
const KWITANSI = /^(?:(?:ok|oke|okay|sip|ya|iya|boleh|mau)[\s,]+)*(?:(?:tolong|langsung|coba|sekalian)\s+)*(?:(?:buat|bikin|terbit|kirim)(?:in|kan)?\s+)?(?:kwitansi|kuitansi)(?:nya)?(?:[\s,]+(?:ya|aja|saja|dong|deh|sekarang|sekalian|pak|bu|mas|mbak|kak))*[\s.!🙏👍]*$/iu;

const rupiah = (n) => `Rp${angkaRupiah(n)}`;
const rapi = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const angka = (v) => (v === null || v === undefined || v === '' || !(Number(v) > 0) ? null : Math.round(Number(v)));
const isResmi = (peran) => punyaPeran(peran, ...RESMI);

const DATA_BAYAR = {
  type: 'object',
  description:
    'Untuk laporan PEMBAYARAN yang isinya uang dari toko SUDAH diterima (transfer, tunai, setoran, cek atau giro), juga kalau invoicenya tidak disebut. Kosongkan untuk tagihan, tukar faktur, janji bayar, dan uang keluar.',
  properties: {
    toko: { type: 'string', description: 'Nama toko yang membayar. Pakai penulisan di daftar toko kalau pasti sama.' },
    jumlah: { type: 'number', description: 'Uang yang diterima, dalam rupiah. Kosongkan kalau tidak disebut dan tidak terbaca di fotonya.' },
    metode: { type: 'string', enum: Object.keys(METODE), description: 'SETORAN = uang tunai yang disetor ke rekening.' },
    invoice: { type: 'array', items: { type: 'string' }, description: 'Nomor invoice yang dibayar, HANYA kalau disebut. Sistem yang mencocokkan kalau kosong.' },
    tanggal: { type: 'string', description: 'Tanggal uangnya masuk, YYYY-MM-DD, kalau disebut atau tertulis di buktinya.' },
    bank: { type: 'string', description: 'Bank yang dipakai, kalau disebut.' },
    referensi: { type: 'string', description: 'Nomor referensi transfer atau nomor cek/giro, kalau ada.' },
    giro_jatuh_tempo: { type: 'string', description: 'Cek/giro saja: tanggal bisa dicairkan, YYYY-MM-DD.' },
    potongan: { type: 'number', description: 'Potongan yang ikut menutup tagihan (biaya admin, promo), hanya kalau disebut.' },
    ket_potongan: { type: 'string', description: 'Potongan apa, contoh "biaya admin".' },
    luar_sistem: { type: 'boolean', description: 'true HANYA kalau pengirim sudah menjawab bahwa ini untuk invoice lama atau toko yang tidak ada di sistem.' },
  },
  required: ['toko'],
};

/** Jalankan fn lalu batalkan semua perubahannya. Pratinjau memakai pencatatan yang sebenarnya, jadi hasilnya pasti sama. */
function simulasi(db, fn) {
  const batal = new Error('simulasi');
  let hasil;
  try {
    db.transaction(() => {
      hasil = fn();
      throw batal;
    })();
  } catch (err) {
    if (err !== batal) throw err;
  }
  return hasil;
}

/** Pembayaran aktif yang dicatat dari laporan ini. */
function dariLaporan(db, lapId) {
  const row = lapId ? db.prepare("SELECT id FROM pembayaran WHERE laporan_id = ? AND status <> 'DIBATALKAN' ORDER BY id DESC LIMIT 1").get(lapId) : null;
  return row ? P.getPembayaran(db, row.id) : null;
}

const inti = (b) => JSON.stringify([b.jumlah, b.potongan, b.metode, b.tanggal, b.bank, b.referensi, b.giro_jatuh_tempo, b.alokasi.map((a) => [a.invoice_id, a.jumlah, a.potongan])]);
const namaToko = (b) => [...new Set(b.alokasi.map((a) => a.toko_nama))].join(', ');
const daftarToko = (list) => (list.length > 5 ? `${list.slice(0, 5).join(', ')}, dan ${list.length - 5} lainnya` : list.join(', '));

function buatBayar({ db, kirimKeNomor, cariToko, ctxErp }) {
  const ctxCatat = (pelaku) => ctxErp({ ...pelaku, peran: isResmi(pelaku.peran) ? pelaku.peran : [...pelaku.peran, 'SALES'] });

  // ========== PERIKSA ==========

  /**
   * { kurang, ingat, biasa, sahkan, bayar, info, args }
   * biasa: alasan ini cukup jadi laporan biasa. sahkan: pembayaran yang sama sudah dicatat orang lain dan tinggal dikonfirmasi.
   * bayar dan info (sisa tiap invoice): hasil pencatatan kalau laporannya dikirim sekarang.
   */
  const cek = (b, lapId, pelaku) => simulasi(db, () => {
    const c = { kurang: [], ingat: [], biasa: null, sahkan: null };
    const biasa = (alasan) => ({ ...c, biasa: alasan });
    if (b.luar_sistem) return biasa('Di luar invoice yang ada di sistem, jadi dikirim sebagai laporan biasa.');
    const lama = dariLaporan(db, lapId);
    if (lama) P.prosesPembayaran(db, lama.id, 'TOLAK', { alasan: 'dikoreksi' }, { peran: ['OPERATOR'] });

    const resmi = isResmi(pelaku.peran);
    const jumlah = angka(b.jumlah);
    const nama = rapi(b.toko);
    const tagihan = (tokoId) => P.daftarTagihan(db, tokoId ? { toko_id: tokoId } : {});
    const sebutTagihan = (rows) => daftarToko(rows.map((x) => (punyaPeran(pelaku.peran, ...LIHAT_SISA) ? `${x.no_inv} (${rupiah(x.sisa_tagih)})` : x.no_inv)));

    // --- untuk toko dan invoice mana ---
    const disebut = (Array.isArray(b.invoice) ? b.invoice : [b.invoice]).map(rapi).filter(Boolean).map((no) => ({ no, iv: getInvoice(db, no) }));
    const ketemu = disebut.filter((x) => x.iv && !x.iv.ambigu).map((x) => x.iv);
    const { toko, mirip } = nama ? cariToko(nama) : {};
    const lain = toko && ketemu.find((iv) => iv.toko_id !== toko.id);
    if (lain) c.kurang.push(`${lain.no_inv} itu tagihan ${lain.toko_nama}, bukan ${toko.nama}. Yang benar yang mana?`);
    const tokoId = ketemu[0]?.toko_id ?? toko?.id;
    const terbuka = tokoId ? tagihan(tokoId) : [];
    if (!tokoId) {
      const calon = [...new Set(tagihan().map((x) => x.toko_nama))].filter((x) => !nama || mirip?.includes(x));
      if (!calon.length) return biasa(`Belum ada invoice ${nama || 'yang belum lunas'} di sistem, jadi dikirim sebagai laporan biasa.`);
      c.kurang.push(nama ? `"${nama}" ini ${calon.join(' / ')} yang masih punya tagihan, atau toko lain?` : 'Ini pembayaran dari toko mana?');
      return c;
    }
    for (const x of disebut.filter((y) => y.iv?.ambigu)) c.kurang.push(`PO ${x.iv.no_po} punya beberapa invoice: ${x.iv.kandidat.join(', ')}. Yang dibayar yang mana?`);
    const asing = disebut.filter((x) => !x.iv).map((x) => x.no);
    if (!terbuka.length && !ketemu.length) return biasa(`${toko.nama} tidak punya tagihan di sistem, jadi dikirim sebagai laporan biasa.`);
    if (asing.length) c.kurang.push(`Invoice ${asing.join(', ')} tidak ada di sistem.${terbuka.length ? ` Yang belum lunas: ${sebutTagihan(terbuka)}.` : ''} Yang dibayar yang mana? Kalau memang invoice lama di luar sistem, bilang saja.`);

    const tanggal = b.tanggal ? parseTanggalIndo(b.tanggal) : hariIniWIB();
    if (!tanggal) c.kurang.push(`Tanggal bayar "${b.tanggal}" tidak terbaca, maksudnya tanggal berapa?`);
    else if (tanggal > hariIniWIB()) c.kurang.push(`Tanggal bayarnya ${tglDMY(tanggal)}, padahal belum lewat. Uangnya sudah masuk?`);
    if (!jumlah) c.kurang.push('Uang yang diterima berapa?');
    if (c.kurang.length) return c;

    // --- transfer yang sama sudah dicatat orang lain ---
    const serupa = P.daftarPembayaran(db, { toko_id: tokoId, status: [STATUS_BAYAR.MENUNGGU_KONFIRMASI, STATUS_BAYAR.MENUNGGU_CAIR, STATUS_BAYAR.DITERIMA] })
      .filter((x) => x.jumlah === jumlah && (!ketemu.length || x.alokasi.some((a) => ketemu.some((iv) => iv.id === a.invoice_id))));
    const tunggu = serupa.find((x) => x.status === STATUS_BAYAR.MENUNGGU_KONFIRMASI);
    if (tunggu && resmi && !lama) return { ...c, sahkan: tunggu };
    const bisa = terbuka.filter((x) => x.sisa_tagih > 0);
    if (!bisa.length && !ketemu.length) return biasa(`Tagihannya sudah tertutup pembayaran yang masih menunggu${serupa[0] ? ` (${serupa[0].no_bayar}, dicatat ${serupa[0].dicatat_nama})` : ''}, jadi tidak dicatat dua kali.`);
    const kembar = tunggu || serupa.find((x) => x.tanggal === tanggal);
    if (kembar) c.ingat.push(`Mirip ${kembar.no_bayar} (${rupiah(kembar.jumlah)}, ${tglDMY(kembar.tanggal)}, dicatat ${kembar.dicatat_nama}). Pastikan ini bukan uang yang sama.`);

    // --- pembagian ke invoice: yang disebut, yang jumlahnya pas, atau dari yang paling lama ---
    const potongan = angka(b.potongan) || 0;
    const pas = bisa.filter((x) => x.sisa_tagih === jumlah + potongan);
    const target = ketemu.length ? ketemu : pas.length === 1 ? pas : bisa;
    c.args = {
      jumlah, potongan, ket_potongan: rapi(b.ket_potongan) || null, metode: METODE[b.metode] ? b.metode : 'TRANSFER', tanggal, bank: rapi(b.bank) || null, referensi: rapi(b.referensi) || null,
      giro_jatuh_tempo: b.metode === 'CEK_GIRO' ? b.giro_jatuh_tempo : null, invoice: target.map((x) => ({ no_inv: x.no_inv })),
    };
    const r = P.catatPembayaran(db, c.args, ctxCatat(pelaku));
    if (!r.ok) {
      c.kurang.push(r.pesan);
      return c;
    }
    c.bayar = r.pembayaran;
    c.info = new Map(c.bayar.alokasi.map((a) => [a.invoice_id, P.infoBayar(db, a.invoice_id)]));
    const total = bisa.reduce((a, x) => a + x.sisa_tagih, 0);
    if (!ketemu.length && pas.length !== 1 && bisa.length > 1 && total !== jumlah + potongan) c.ingat.push('Invoicenya tidak disebut, jadi kubagi mulai dari yang paling lama. Kalau bukan itu, sebut nomor invoicenya.');
    if (c.bayar.lebih) c.ingat.push(`Lebih ${rupiah(c.bayar.lebih)} dari tagihannya. Kelebihannya kucatat, tapi belum dipasangkan ke invoice mana pun.`);
    const sisa = c.bayar.alokasi.reduce((a, x) => a + c.info.get(x.invoice_id).sisa_tagih, 0);
    if (sisa > 0 && sisa <= POTONGAN_WAJAR && punyaPeran(pelaku.peran, ...LIHAT_SISA)) c.ingat.push(`Kurang ${rupiah(sisa)} dari tagihannya. Kalau itu potongan admin, bilang ya supaya dihitung lunas.`);
    return c;
  });

  // ========== TAMPILAN ==========

  /** "INV-1 lunas, INV-2 sisa Rp50.000" */
  const statusInvoice = (b, peran) => b.alokasi.map((a) => {
    const { sisa_tagih, status } = P.infoBayar(db, a.invoice_id);
    return `${a.no_inv} ${status === 'LUNAS' ? 'lunas' : sisa_tagih && punyaPeran(peran, ...LIHAT_SISA) ? `masih sisa ${rupiah(sisa_tagih)}` : 'dibayar sebagian'}`;
  }).join(', ');
  const peranDari = (nomor) => getPengguna(db, nomor)?.peran || [];
  const ajakanKwitansi = (b, peran) => (punyaPeran(peran, ...LIHAT_SISA) && b.alokasi.some((a) => a.status_bayar === 'LUNAS') ? '\nBalas *kwitansi* kalau perlu kwitansinya.' : '');

  function bagianPratinjau(lap, peran) {
    const c = cek(lap.dok.bayar, lap.id, { peran, nomor: lap.pengirim_nomor, nama: lap.pengirim_nama });
    if (c.biasa) return { rincian: `_${c.biasa}_`, peringatan: [], menahan: false };
    if (c.sahkan) return { rincian: `*Untuk catatan pembayaran*\nSama dengan ${c.sahkan.no_bayar} (${namaToko(c.sahkan)}, ${rupiah(c.sahkan.jumlah)}) yang dicatat ${c.sahkan.dicatat_nama}. Kalau ini dikirim, pembayaran itu sekaligus dikonfirmasi.`, peringatan: [], menahan: false };
    if (!c.bayar) return { rincian: '*Untuk catatan pembayaran*\n_Baru bisa dicatat setelah yang di bawah ini dijawab._', peringatan: [...c.kurang, ...c.ingat], menahan: true };
    const { bayar } = c;
    const lihat = punyaPeran(peran, ...LIHAT_SISA);
    const nanti = bayar.metode === 'CEK_GIRO' ? 'setelah gironya cair' : bayar.status === STATUS_BAYAR.MENUNGGU_KONFIRMASI ? 'setelah keuangan memastikan uangnya masuk' : null;
    return {
      rincian: [
        '*Untuk catatan pembayaran*',
        [namaToko(bayar), `${METODE[bayar.metode]}${bayar.bank ? ` ${bayar.bank}` : ''}`, `*${rupiah(bayar.jumlah)}*`, tglDMY(bayar.tanggal)].join(' · '),
        ...bayar.alokasi.map((a) => {
          const { sisa_tagih } = c.info.get(a.invoice_id);
          return `• ${a.no_inv}: ${rupiah(a.jumlah + a.potongan)}${sisa_tagih ? (lihat ? `, masih sisa ${rupiah(sisa_tagih)}` : '') : ', lunas'}`;
        }),
        bayar.potongan ? `Potongan: ${rupiah(bayar.potongan)}${bayar.ket_potongan ? ` (${bayar.ket_potongan})` : ''}` : null,
        bayar.giro_jatuh_tempo ? `Giro bisa cair: ${tglDMY(bayar.giro_jatuh_tempo)}` : null,
        nanti ? `_Dihitung ${nanti}._` : null,
      ].filter(Boolean).join('\n'),
      peringatan: c.ingat,
      menahan: false,
    };
  }

  // ========== CATAT ==========

  const refKartu = (b) => [{ jenis: kartuLib.JENIS.PEMBAYARAN, id: b.id }, ...b.alokasi.map((a) => ({ jenis: kartuLib.JENIS.INVOICE, id: a.invoice_id }))];
  async function kirim(nomor, teks, b) {
    const r = await kirimKeNomor(nomor, teks);
    if (r?.pesanId) kartuLib.catatKartu(db, jidDariNomor(nomor), r.pesanId, refKartu(b));
    return r;
  }
  /** Sales pemilik invoicenya, supaya berhenti menagih. PO yang dikirim operator tidak punya sales. */
  const salesTerkait = (b, kecuali) => [...new Set(b.alokasi.map((a) => a.sales_nomor))].filter((n) => n && !kecuali.includes(n) && peranDari(n).includes('SALES'));

  async function kabariKeuangan(b, lap, pelaku, judul) {
    const bukti = lap.files.length && lap.grup_jid ? `Buktinya ada di grup ${JENIS.PEMBAYARAN.tujuan} (${lapLib.formatId(lap.id)}).\n` : `Laporan: ${lapLib.formatId(lap.id)}\n`;
    const kartu = P.formatKartuPembayaran(b, { judul, petunjuk: `${bukti}${P.PETUNJUK_KONFIRMASI}` });
    const keuangan = nomorDenganPeran(db, 'KEUANGAN');
    let sampai = 0;
    for (const n of (keuangan.length ? keuangan : nomorDenganPeran(db, 'OPERATOR')).filter((x) => x !== pelaku.nomor)) if (await kirim(n, kartu, b)) sampai++;
    return sampai;
  }

  /** Pembayaran yang baru dicatat, atau null kalau belum bisa (alasannya sudah di hasil.kabar) atau tidak perlu. */
  function tulis(c, lap, pelaku, lama) {
    let gagal;
    let baru = null;
    try {
      db.transaction(() => {
        if (lama) P.prosesPembayaran(db, lama.id, 'TOLAK', { alasan: `dikoreksi lewat ${lapLib.formatId(lap.id)}` }, { ...ctxCatat(pelaku), peran: ['OPERATOR'] });
        const r = P.catatPembayaran(db, { ...c.args, foto: lap.files.map((f) => f.path) }, ctxCatat(pelaku));
        if (!r.ok) throw (gagal = new Error(r.pesan));
        db.prepare('UPDATE pembayaran SET laporan_id = ? WHERE id = ?').run(lap.id, r.pembayaran.id);
        baru = P.getPembayaran(db, r.pembayaran.id);
      })();
    } catch (err) {
      if (err !== gagal) throw err;
    }
    return { baru, gagal: gagal?.message };
  }

  async function setelahKirim(lap, pelaku, hasil) {
    const c = cek(lap.dok.bayar, lap.id, pelaku);
    const lama = dariLaporan(db, lap.id);
    if (c.sahkan) {
      const r = await proses({ no_bayar: c.sahkan.no_bayar, aksi: 'TERIMA' }, pelaku);
      hasil.kabar.push(...r.kabar);
      hasil.kartu = r.kartu;
      return;
    }
    if (c.biasa && !lama) return;
    const terkunci = lama && lama.status !== STATUS_BAYAR.MENUNGGU_KONFIRMASI && !isResmi(pelaku.peran);
    if (c.bayar && lama && inti(c.bayar) === inti(lama)) return;
    if (terkunci) {
      hasil.kabar.push(`⚠️ ${lama.no_bayar} sudah dikonfirmasi keuangan, jadi catatannya tidak ikut berubah. Minta keuangan atau operator yang membetulkan ya.`);
      return;
    }
    if (c.biasa) {
      P.prosesPembayaran(db, lama.id, 'TOLAK', { alasan: 'laporannya dikoreksi' }, { ...ctxCatat(pelaku), peran: ['OPERATOR'] });
      db.prepare('UPDATE pembayaran SET laporan_id = NULL WHERE id = ?').run(lama.id); // uangnya bukan untuk invoice ini, jadi laporannya dibaca seperti biasa
      hasil.kabar.push(`💰 ${lama.no_bayar} dibatalkan. ${c.biasa}`);
      return;
    }
    const { baru, gagal } = c.bayar ? tulis(c, lap, pelaku, lama) : {};
    if (!baru) {
      hasil.kabar.push(`⚠️ ${lama ? `Catatan pembayaran ${lama.no_bayar} belum ikut berubah` : 'Pembayaran ini belum dicatat ke invoicenya'}, masih ada yang perlu dijawab:\n${(gagal ? [gagal] : c.kurang).map((x) => `• ${x}`).join('\n')}\nBalas di sini ya, nanti kubetulkan.`);
      return;
    }
    hasil.kartu = refKartu(baru);
    const uang = `${namaToko(baru)} ${rupiah(baru.jumlah)}`;
    if (baru.status === STATUS_BAYAR.MENUNGGU_KONFIRMASI) {
      const sampai = await kabariKeuangan(baru, lap, pelaku, lama ? `✏️ *PEMBAYARAN DIBETULKAN ${pelaku.nama}* (ganti ${lama.no_bayar})` : `📨 *PEMBAYARAN dari ${pelaku.nama}*`);
      hasil.kabar.push(`💰 *${baru.no_bayar}* tercatat, ${sampai ? 'keuangan sudah kukabari untuk memastikan uangnya masuk' : 'tapi belum ada keuangan yang bisa kukabari'}.`);
      return;
    }
    if (baru.status === STATUS_BAYAR.MENUNGGU_CAIR) {
      hasil.kabar.push(`🧾 *${baru.no_bayar}*: giro ${uang} tercatat. Kabari kalau sudah cair, baru kuhitung lunas.`);
      return;
    }
    hasil.kabar.push(`💰 *${baru.no_bayar}*: ${uang} tercatat. ${statusInvoice(baru, pelaku.peran)}.${ajakanKwitansi(baru, pelaku.peran)}`);
    for (const n of salesTerkait(baru, [pelaku.nomor])) await kirim(n, `💰 ${uang} sudah masuk (dicatat ${pelaku.nama}). ${statusInvoice(baru, ['SALES'])}.${ajakanKwitansi(baru, ['SALES'])}`, baru);
  }

  /** Keuangan atau operator menerima, mencairkan giro, atau menolak. Bentuk hasilnya sama dengan jalankanAksi di dokumen.js. */
  async function proses({ no_bayar, aksi, alasan }, pelaku) {
    const kosong = { kabar: [], files: [], pesananIds: [] };
    if (aksi === 'TOLAK' && !rapi(alasan)) return { ...kosong, r: { ok: false, pesan: 'Belum diproses. Tanya alasannya dulu dalam satu kalimat, supaya yang mencatat tahu kenapa.' } };
    const r = P.prosesPembayaran(db, no_bayar, aksi, { alasan: rapi(alasan) || null }, ctxErp(pelaku));
    if (!r.ok) return { ...kosong, r };
    const b = r.pembayaran;
    if (b.laporan_id) db.prepare('UPDATE laporan SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(b.laporan_id); // barisnya di sheet ditulis ulang
    const uang = `${namaToko(b)} ${rupiah(b.jumlah)}`;
    const tolak = r.aksi === 'TOLAK';
    const giro = b.status === STATUS_BAYAR.MENUNGGU_CAIR;
    const judul = tolak ? `🚫 *${b.no_bayar}* (${uang}) dibatalkan: ${rapi(alasan)}. Tagihannya terbuka lagi.` : giro ? `✅ Giro *${b.no_bayar}* (${uang}) diterima. Kabari kalau sudah cair, baru kuhitung lunas.` : `✅ *${b.no_bayar}* (${uang}) ${r.aksi === 'CAIR' ? 'sudah cair' : 'dikonfirmasi'}. ${statusInvoice(b, pelaku.peran)}.${ajakanKwitansi(b, pelaku.peran)}`;
    const pencatat = b.dicatat_nomor && b.dicatat_nomor !== pelaku.nomor ? [b.dicatat_nomor] : [];
    for (const n of new Set([...pencatat, ...(giro ? [] : salesTerkait(b, [pelaku.nomor]))])) {
      const peran = peranDari(n);
      await kirim(n, tolak
        ? `🚫 Pembayaran ${uang} dibatalkan ${pelaku.nama}: ${rapi(alasan)}.${n === b.dicatat_nomor && b.laporan_id ? ` Kalau ada yang salah di ${lapLib.formatId(b.laporan_id)}, balas di sini ya.` : ''}`
        : giro ? `✅ Giro ${uang} sudah diterima ${pelaku.nama}, tinggal menunggu cair.` : `✅ Pembayaran ${uang} ${r.aksi === 'CAIR' ? 'gironya sudah cair' : `sudah dikonfirmasi ${pelaku.nama}`}. ${statusInvoice(b, peran)}.${ajakanKwitansi(b, peran)}`, b);
    }
    return { ...kosong, r, kabar: [judul], kartu: refKartu(b) };
  }

  /** Laporan ditarik: pembayarannya ikut batal selama belum dikonfirmasi, atau kalau yang menarik keuangan atau operator. */
  function setelahTarik(lap, pelaku) {
    const b = dariLaporan(db, lap.id);
    if (!b) return null;
    if (b.status !== STATUS_BAYAR.MENUNGGU_KONFIRMASI && !isResmi(pelaku.peran)) return `⚠️ ${b.no_bayar} sudah dikonfirmasi keuangan, jadi tetap tercatat. Minta keuangan atau operator membatalkannya kalau memang salah.`;
    const r = P.prosesPembayaran(db, b.id, 'TOLAK', { alasan: 'laporannya ditarik' }, { ...ctxErp(pelaku), peran: ['OPERATOR'] });
    return r.ok ? `🚫 ${b.no_bayar} (${namaToko(b)} ${rupiah(b.jumlah)}) ikut dibatalkan, tagihannya terbuka lagi.` : `⚠️ ${b.no_bayar} belum dibatalkan: ${r.pesan}`;
  }

  // ========== BALASAN SINGKAT ==========

  /** "ok" untuk satu pembayaran yang menunggu. null kalau bukan itu maksudnya. */
  function terimaCepat(pesanId, pelaku) {
    if (!isResmi(pelaku.peran)) return null;
    const [ref, lain] = kartuLib.cariKartu(db, [pesanId]).filter((x) => x.jenis === kartuLib.JENIS.PEMBAYARAN);
    const b = ref && !lain ? P.getPembayaran(db, ref.id) : null;
    return b?.status === STATUS_BAYAR.MENUNGGU_KONFIRMASI ? proses({ no_bayar: b.no_bayar, aksi: 'TERIMA' }, pelaku) : null;
  }

  /** "ok" keuangan di bawah laporannya di grup. */
  async function terimaDariGrup(lap, pelaku) {
    const b = dariLaporan(db, lap.id);
    if (b?.status !== STATUS_BAYAR.MENUNGGU_KONFIRMASI || !isResmi(pelaku.peran)) return false;
    return (await proses({ no_bayar: b.no_bayar, aksi: 'TERIMA' }, pelaku)).r.ok;
  }

  const invoiceDariPesan = (pesanId) => kartuLib.cariKartu(db, [pesanId]).filter((x) => x.jenis === kartuLib.JENIS.INVOICE).map((x) => getInvoice(db, x.id)).filter((iv) => iv?.status === 'TERBIT').map((iv) => iv.no_inv);

  // ========== UNTUK MODEL ==========

  function konteks(peran, pesanDikutip) {
    const bagian = [];
    if (punyaPeran(peran, ...LIHAT_SISA)) {
      const kartu = kartuLib.ringkasKartu(db, kartuLib.cariKartu(db, [pesanDikutip]));
      if (kartu.length) bagian.push(`PESAN YANG DIBALAS MEMBAHAS: ${kartu.join('; ')}`);
    }
    if (isResmi(peran)) {
      const tunggu = P.daftarPembayaran(db, { status: [STATUS_BAYAR.MENUNGGU_KONFIRMASI, STATUS_BAYAR.MENUNGGU_CAIR], limit: 10 });
      if (tunggu.length) bagian.push(`PEMBAYARAN YANG MENUNGGU KONFIRMASI ATAU GIRO BELUM CAIR:\n${tunggu.map((b) => `${P.barisPembayaran(b)} · ${namaToko(b)}`).join('\n')}`);
    }
    return bagian.join('\n\n');
  }

  function aturan(peran) {
    const baris = ['PEMBAYARAN DAN KWITANSI:'];
    if (punyaPeran(peran, ...PENCATAT)) baris.push('- Kabar uang dari toko SUDAH diterima: siapkan_laporan jenis PEMBAYARAN dengan bayar terisi. Invoice mana yang dibayar, pembagiannya, dan sisanya dihitung sistem di pratinjau, jadi jangan ditanyakan dan jangan dihitung sendiri. Tagihan, tukar faktur, janji bayar, dan uang keluar: laporan biasa tanpa bayar.');
    if (isResmi(peran)) baris.push('- Pembayaran yang dicatat pengirim ini langsung resmi. Pembayaran dari orang lain menunggu dia: uangnya sudah masuk → konfirmasi_pembayaran TERIMA, giro sudah cair → CAIR, belum masuk atau salah → TOLAK dengan alasannya. Jelas yang mana: langsung kerjakan tanpa minta konfirmasi lagi.');
    else baris.push('- Yang memastikan uangnya masuk adalah keuangan. Pembayaran yang belum dikonfirmasi belum dihitung.');
    if (punyaPeran(peran, ...LIHAT_SISA)) baris.push('- Siapa yang belum bayar atau tagihan toko: daftar_tagihan. Riwayat pembayaran: daftar_pembayaran. Minta kwitansi: buat_kwitansi, boleh sebelum dibayar karena sering dibawa saat tukar faktur.');
    baris.push('- Titip jual dan retur belum dicatat sistem. Kirim sebagai laporan biasa.');
    return baris.join('\n');
  }

  return { bagianPratinjau, setelahKirim, setelahTarik, proses, terimaCepat, terimaDariGrup, invoiceDariPesan, konteks, aturan, boleh: (peran) => punyaPeran(peran, ...PENCATAT) };
}

// ========== GOOGLE SHEETS ==========

const JENIS_SHEET = { TRANSFER: 'Transfer', CEK_GIRO: 'Cek giro', TUNAI: 'Setoran tunai', SETORAN: 'Setoran tunai', LAINNYA: 'Transfer' };

/** Isi laporan ini untuk sheet, dari catatan pembayarannya. null kalau tidak tercatat (dibaca AI seperti biasa). */
function uraiBayar(db, lap) {
  if (!lap.dok?.bayar) return null;
  const row = db.prepare('SELECT id FROM pembayaran WHERE laporan_id = ? ORDER BY id DESC LIMIT 1').get(lap.id);
  if (!row) return null;
  const b = P.getPembayaran(db, row.id);
  const hasil = { po: [], kiriman: [], pembayaran: [], produksi: [], rusak: [], catatan: [], cek: [] };
  if (b.status === STATUS_BAYAR.DIBATALKAN) {
    hasil.catatan.push({ pihak: b.dicatat_nama, isi: `Pembayaran ${namaToko(b)} ${rupiah(b.jumlah)} (${b.no_bayar}) dibatalkan${b.alasan_batal ? `: ${b.alasan_batal}` : ''}.`, tindak_lanjut: null });
    return hasil;
  }
  const status = { [STATUS_BAYAR.DITERIMA]: 'Masuk', [STATUS_BAYAR.MENUNGGU_KONFIRMASI]: 'Perlu dicek' }[b.status];
  const catatan = [b.no_bayar, b.status === STATUS_BAYAR.MENUNGGU_KONFIRMASI ? 'menunggu konfirmasi keuangan' : null, b.potongan ? `potongan ${rupiah(b.potongan)}${b.ket_potongan ? ` (${b.ket_potongan})` : ''}` : null, b.lebih ? `lebih ${rupiah(b.lebih)}` : null, b.referensi ? `ref ${b.referensi}` : null];
  hasil.pembayaran.push({ tanggal: b.tanggal, dari: namaToko(b), arah: 'MASUK', jenis: JENIS_SHEET[b.metode], status, bank: b.bank, nominal: b.jumlah, jatuh_tempo: b.giro_jatuh_tempo, untuk: b.alokasi.map((a) => a.no_inv).join(', '), catatan: catatan.filter(Boolean).join(', ') });
  return hasil;
}

module.exports = { DATA_BAYAR, KWITANSI, buatBayar, uraiBayar };
