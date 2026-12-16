// Definisi 10 tool ERP & eksekutornya untuk agent.js dan scripts/simulate.js (PRD 6.4, BR-13)

const { susunDraft, ubahDraft, hapusDraft } = require('./po');
const { konfirmasiDraft, batalkanPengiriman, ambilDokumenPengiriman } = require('./pengiriman');
const { hitungStok } = require('./stok');
const { rekapPengiriman } = require('./laporan');
const { cocokkanToko, cocokkanProduk, cariKandidatMaster } = require('./match');
const { lengkapiToko, buatTokoBaru, getTokoById } = require('./master');
const { nomorDariJid } = require('../utils');

/**
 * BR-13: OWNER_JID dan nomor di ERP_USERS boleh membuat/membatalkan pengiriman & melengkapi master.
 */
function cekAksesErp(pengirimJid, isOwner = false) {
  if (isOwner) return true;
  const no = nomorDariJid(pengirimJid);
  if (!no) return false;
  const list = String(process.env.ERP_USERS || '')
    .split(',')
    .map((s) => nomorDariJid(s.trim()))
    .filter(Boolean);
  return list.includes(no);
}

function tolakAkses() {
  return {
    ok: false,
    ditolak: true,
    pesan: 'Maaf, nomor ini hanya punya akses baca (cek stok & rekap). Untuk catat/ubah pengiriman perlu izin admin.',
  };
}

const TOOLS_ERP = [
  {
    type: 'function',
    function: {
      name: 'buat_draft_po',
      description:
        'Buat DRAFT pengiriman dari PO (teks/foto/PDF/Excel). TIDAK menulis ke database pengiriman atau membuat PDF. Kembalikan kartu draft untuk dikonfirmasi user.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string', description: 'Nama toko sesuai PO' },
          item: {
            type: 'array',
            description: 'Daftar produk yang dipesan',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string', description: 'Nama/varian produk, mis. lemon madu 500, pure lemon 250' },
                qty: { type: 'integer', description: 'Jumlah botol (1-9999)' },
                satuan: { type: 'string', description: 'Opsional, otomatis diseragamkan jadi Botol' },
                harga: { type: 'number', description: 'Opsional, isi hanya jika disebut di PO' },
              },
              required: ['produk', 'qty'],
            },
          },
          tanggal: { type: 'string', description: 'Tanggal pengiriman (opsional, default hari ini WIB)' },
          no_po_toko: { type: 'string', description: 'Nomor PO dari toko jika ada' },
          gudang: { type: 'string', enum: ['DEPOK', 'KODAU'], description: 'Gudang asal (default DEPOK)' },
          catatan: { type: 'string', description: 'Catatan tambahan jika ada' },
        },
        required: ['toko', 'item'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ubah_draft',
      description:
        'Perbarui draft pengiriman yang sedang aktif (ganti gudang, tanggal, toko, no PO, qty, harga, alamat, atau kode toko). Kembalikan kartu draft baru.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string' },
          tanggal: { type: 'string' },
          gudang: { type: 'string', enum: ['DEPOK', 'KODAU'] },
          no_po_toko: { type: 'string' },
          kode_toko: { type: 'string', description: 'Kode toko yang disetujui user (jika toko belum punya kode)' },
          alamat_toko: { type: 'string', description: 'Alamat toko yang baru diberikan user' },
          kosongkan_alamat: { type: 'boolean', description: 'True jika user membalas "kosongkan" untuk alamat' },
          item: {
            type: 'array',
            description: 'Jika ingin mengganti seluruh daftar item',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                qty: { type: 'integer' },
                harga: { type: 'number' },
              },
              required: ['produk', 'qty'],
            },
          },
          ubah_item: {
            type: 'array',
            description: 'Ubah qty atau harga untuk produk tertentu di draft',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                qty: { type: 'integer' },
                harga: { type: 'number' },
              },
              required: ['produk'],
            },
          },
          tambah_item: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                qty: { type: 'integer' },
                harga: { type: 'number' },
              },
              required: ['produk', 'qty'],
            },
          },
          hapus_item: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'konfirmasi_draft',
      description:
        'Panggil HANYA setelah user jelas menyetujui draft ("ya", "ok", "gas", "lanjut", "benar"). Menyimpan pengiriman ke database, membuat PDF Invoice & Surat Jalan, dan menyinkronkan Sheets.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_draft',
      description: 'Hapus draft pengiriman yang sedang aktif jika user membatalkan.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cek_stok',
      description: 'Cek stok teoritis (belum opname) per gudang (DEPOK/KODAU) dan opsional per produk.',
      parameters: {
        type: 'object',
        properties: {
          produk: { type: 'string', description: 'Nama produk (opsional; kosong = semua produk)' },
          gudang: { type: 'string', enum: ['DEPOK', 'KODAU'], description: 'Gudang (default DEPOK)' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rekap_pengiriman',
      description: 'Rekap pengiriman aktif berdasarkan toko, produk, rentang tanggal, atau dikelompokkan per toko/produk/bulan.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string', description: 'Filter nama toko (opsional)' },
          produk: { type: 'string', description: 'Filter nama produk (opsional)' },
          dari: { type: 'string', description: 'Tanggal mulai (YYYY-MM-DD atau teks Indo)' },
          sampai: { type: 'string', description: 'Tanggal selesai (YYYY-MM-DD atau teks Indo)' },
          kelompok: { type: 'string', enum: ['toko', 'produk', 'bulan'], description: 'Kelompokkan hasil' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cari_master',
      description: 'Cari daftar kandidat toko atau produk di master database.',
      parameters: {
        type: 'object',
        properties: {
          jenis: { type: 'string', enum: ['toko', 'produk'] },
          kata_kunci: { type: 'string' },
        },
        required: ['jenis', 'kata_kunci'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lengkapi_master_toko',
      description: 'Isi data toko yang kosong (alamat, kode, jenis) atau buat toko baru setelah dikonfirmasi user.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string', description: 'Nama toko' },
          alamat: { type: 'string' },
          kode: { type: 'string' },
          jenis: { type: 'string', enum: ['KONSINYASI', 'BELI_PUTUS', 'LAINNYA'] },
          buat_baru: { type: 'boolean', description: 'Set true jika membuat toko baru yang belum ada di master' },
          timpa: { type: 'boolean', description: 'Set true hanya jika user sudah mengonfirmasi ingin menimpa data lama' },
        },
        required: ['toko'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_pengiriman',
      description: 'Batalkan pengiriman yang sudah tercatat secara lunak (status DIBATALKAN). Panggil hanya setelah user mengonfirmasi.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'string', description: 'Nomor Invoice / SJ yang akan dibatalkan' },
          alasan: { type: 'string', description: 'Alasan pembatalan' },
        },
        required: ['no_inv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kirim_ulang_dokumen',
      description: 'Kirim ulang PDF Invoice dan Surat Jalan untuk nomor invoice yang sudah tercatat.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'string', description: 'Nomor Invoice / SJ' },
        },
        required: ['no_inv'],
      },
    },
  },
];

function buatEksekutorErp(deps = {}) {
  const getDb = () => deps.db || require('../db').db;
  const getDirDokumen = () => deps.dirDokumen || require('../db').DIR_DOKUMEN;
  const sinkronKirim = (pengiriman, items) => {
    if (typeof deps.onErpWrite === 'function') {
      deps.onErpWrite('KIRIM', pengiriman, items);
      return;
    }
    try {
      const db = getDb();
      const toko = getTokoById(db, pengiriman.toko_id);
      if (!toko) return;
      require('./sheets-sync')
        .catatPengirimanKeSheets(pengiriman, toko, items, { db })
        .catch((err) => console.error('❌ Catat ke Sheets gagal:', err.message));
    } catch {
      /* opsional */
    }
  };

  const sinkronBatal = (pengiriman) => {
    if (typeof deps.onErpWrite === 'function') {
      deps.onErpWrite('BATAL', pengiriman);
      return;
    }
    try {
      const db = getDb();
      const toko = getTokoById(db, pengiriman.toko_id);
      if (!toko) return;
      const items = db
        .prepare(`
          SELECT pi.*, pr.nama AS produk
          FROM pengiriman_item pi
          JOIN produk pr ON pr.id = pi.produk_id
          WHERE pi.pengiriman_id = ?
        `)
        .all(pengiriman.id);
      require('./sheets-sync')
        .batalkanPengirimanDiSheets(pengiriman, toko, items)
        .catch((err) => console.error('❌ Batal di Sheets gagal:', err.message));
    } catch {
      /* opsional */
    }
  };

  const punyaAksesTulis = (ctx) =>
    ctx && ctx.isErp !== undefined ? Boolean(ctx.isErp) : cekAksesErp(ctx?.pengirimJid, ctx?.isOwner);

  return {
    async buat_draft_po(args, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      // Tandai lampiran terpakai agar tidak dianggap pending_dump oleh agent.js
      const lampiranDipakai = [];
      if (Array.isArray(ctx.lampiran)) {
        for (const l of ctx.lampiran) {
          l.dipakai = true;
          lampiranDipakai.push({ namaAsli: l.namaAsli, tipe: l.tipe, mimetype: l.mimetype });
        }
      }
      return susunDraft(
        db,
        chatKey,
        {
          ...args,
          lampiran: lampiranDipakai,
          teks_asli: ctx.teksAsli || null,
        },
        { refDate: ctx.refDate }
      );
    },

    async ubah_draft(args, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      return ubahDraft(db, chatKey, args, { refDate: ctx.refDate });
    },

    async konfirmasi_draft(_args, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      const res = await konfirmasiDraft(db, chatKey, ctx, {
        dirDokumen: getDirDokumen(),
        skipPdf: ctx.skipPdf,
        afterInsertHook: ctx.afterInsertHook,
      });
      if (res.ok) {
        if (ctx.kirimFile && res.pdf_inv) await ctx.kirimFile(res.pdf_inv);
        if (ctx.kirimFile && res.pdf_sj) await ctx.kirimFile(res.pdf_sj);
        sinkronKirim(res.pengiriman, res.items);
      }
      return res;
    },

    async batalkan_draft(_args, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      const ada = hapusDraft(db, chatKey);
      return {
        ok: true,
        pesan: ada ? 'Draft pengiriman dibatalkan.' : 'Memang tidak ada draft yang aktif.',
      };
    },

    async cek_stok(args = {}) {
      const db = getDb();
      let produkId = null;
      if (args.produk) {
        const m = cocokkanProduk(db, args.produk);
        if (m.status === 'COCOK') {
          produkId = m.hasil.id;
        } else {
          return {
            ok: false,
            pesan: `Produk "${args.produk}" tidak ketemu. Coba sebutkan nama lengkapnya.`,
            kandidat: (m.kandidat || []).map((k) => k.nama),
          };
        }
      }
      return {
        ok: true,
        ...hitungStok(db, { gudang: args.gudang, produkId }),
      };
    },

    async rekap_pengiriman(args = {}) {
      const db = getDb();
      let tokoId = null;
      let produkId = null;
      if (args.toko) {
        const mt = cocokkanToko(db, args.toko);
        if (mt.status === 'COCOK') {
          tokoId = mt.hasil.id;
        } else {
          return {
            ok: false,
            pesan: `Toko "${args.toko}" tidak spesifik/tidak ketemu.`,
            kandidat: (mt.kandidat || []).map((k) => k.nama),
          };
        }
      }
      if (args.produk) {
        const mp = cocokkanProduk(db, args.produk);
        if (mp.status === 'COCOK') {
          produkId = mp.hasil.id;
        } else {
          return {
            ok: false,
            pesan: `Produk "${args.produk}" tidak ketemu.`,
            kandidat: (mp.kandidat || []).map((k) => k.nama),
          };
        }
      }
      return {
        ok: true,
        ...rekapPengiriman(db, {
          tokoId,
          produkId,
          dari: args.dari,
          sampai: args.sampai,
          kelompok: args.kelompok,
        }),
      };
    },

    async cari_master(args = {}) {
      const db = getDb();
      const hasil = cariKandidatMaster(db, args.jenis, args.kata_kunci, 10);
      return {
        ok: true,
        jenis: args.jenis,
        jumlah: hasil.length,
        hasil: hasil.map((r) =>
          args.jenis === 'produk'
            ? { id: r.id, nama: r.nama, satuan: r.satuan, hpp: r.hpp }
            : { id: r.id, nama: r.nama, kode: r.kode, jenis: r.jenis, alamat: r.alamat }
        ),
      };
    },

    async lengkapi_master_toko(args = {}, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const oleh = ctx.pengirimNama || ctx.pengirimJid || 'user';
      if (args.buat_baru) {
        const toko = buatTokoBaru(
          db,
          { nama: args.toko, jenis: args.jenis || 'LAINNYA', alamat: args.alamat, kode: args.kode },
          { oleh }
        );
        return { ok: true, pesan: `Toko baru *${toko.nama}* (kode ${toko.kode}) sudah ditambahkan.`, toko };
      }

      const mt = cocokkanToko(db, args.toko);
      if (mt.status !== 'COCOK') {
        return {
          ok: false,
          pesan: `Toko "${args.toko}" tidak ditemukan secara pasti.`,
          kandidat: (mt.kandidat || []).map((k) => k.nama),
        };
      }
      const res = lengkapiToko(
        db,
        mt.hasil.id,
        { alamat: args.alamat, kode: args.kode, jenis: args.jenis },
        { oleh, timpa: Boolean(args.timpa) }
      );
      return res;
    },

    async batalkan_pengiriman(args = {}, ctx = {}) {
      if (!punyaAksesTulis(ctx)) return tolakAkses();
      const db = getDb();
      const res = batalkanPengiriman(db, args.no_inv, args.alasan || '', ctx);
      if (res.ok) sinkronBatal(res.pengiriman);
      return res;
    },

    async kirim_ulang_dokumen(args = {}, ctx = {}) {
      const db = getDb();
      const res = await ambilDokumenPengiriman(db, args.no_inv, getDirDokumen());
      if (res.ok && ctx.kirimFile) {
        if (res.pdf_inv) await ctx.kirimFile(res.pdf_inv);
        if (res.pdf_sj) await ctx.kirimFile(res.pdf_sj);
      }
      return res;
    },
  };
}

module.exports = {
  TOOLS_ERP,
  buatEksekutorErp,
  cekAksesErp,
};
