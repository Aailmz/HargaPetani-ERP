// Definisi tool ERP & eksekutornya untuk agent.js dan scripts/simulate.js.
// Akses per peran (tahap 0), alur PO dengan konfirmasi operator (tahap 1), stok vs PO dan produksi (tahap 2),
// surat jalan / barang diterima / invoice / tukar faktur (tahap 3), pembayaran / kwitansi / pengingat / mutasi bank (tahap 4),
// konsinyasi (invoice saat terima, titipan per DO, tukar faktur setelah habis, laporan bulanan) dan retur yang memotong invoice (tahap 5).

const { susunDraft, ubahDraft, hapusDraft } = require('./po');
const kirimLib = require('./pengiriman');
const invoiceLib = require('./invoice');
const bayarLib = require('./pembayaran');
const kwitansiLib = require('./kwitansi');
const bankLib = require('./bank');
const pengingatLib = require('./pengingat');
const konsLib = require('./konsinyasi');
const kartuLib = require('./kartu');
const { hitungStok } = require('./stok');
const { rekapPengiriman } = require('./laporan');
const { cocokkanToko, cocokkanProduk, cariKandidatMaster } = require('./match');
const { lengkapiToko, buatTokoBaru, getTokoById } = require('./master');
const pesananLib = require('./pesanan');
const produksiLib = require('./produksi');
const { tampilQty } = require('./satuan');
const { PERAN, LABEL_PERAN, peranPengguna, punyaPeran, normalNomor, aturPengguna, daftarPengguna, formatPengguna } = require('./pengguna');
const { nomorDariJid, parseTanggalIndo, rupiah: rupiahSingkat } = require('../utils');

const { STATUS, LABEL_STATUS, PETUNJUK_APPROVAL, formatKartuPesanan, catatPesanPesanan } = pesananLib;

/**
 * Peran yang boleh memakai tiap tool ERP. null = semua orang (baca saja), SEMUA_PERAN = siapa pun yang terdaftar.
 */
const SEMUA_PERAN = PERAN.filter((p) => !['GROWTH', 'PURCHASING'].includes(p)); // dua peran ini tidak perlu melihat PO dan harga jual
const AKSES_TOOL = {
  buat_draft_po: ['SALES', 'OPERATOR'],
  ubah_draft: ['SALES', 'OPERATOR'],
  konfirmasi_draft: ['SALES', 'OPERATOR'],
  batalkan_draft: ['SALES', 'OPERATOR'],
  lengkapi_master_toko: ['SALES', 'OPERATOR'],
  setujui_pesanan: ['OPERATOR'],
  tolak_pesanan: ['OPERATOR'],
  ubah_pesanan: ['SALES', 'OPERATOR'],
  batalkan_pesanan: ['SALES', 'OPERATOR'],
  status_pesanan: SEMUA_PERAN,
  daftar_pesanan: SEMUA_PERAN,
  buat_do: ['OPERATOR', 'KEUANGAN'],
  lapor_terima: ['DRIVER', 'OPERATOR', 'SALES'],
  tutup_sisa_pesanan: ['OPERATOR'],
  daftar_pengiriman: SEMUA_PERAN,
  batalkan_pengiriman: ['OPERATOR', 'KEUANGAN'],
  kirim_ulang_dokumen: SEMUA_PERAN,
  ajukan_tukar_faktur: ['SALES', 'OPERATOR'],
  konfirmasi_tukar_faktur: ['KEUANGAN', 'OPERATOR'],
  daftar_invoice: SEMUA_PERAN,
  catat_pembayaran: ['KEUANGAN', 'OPERATOR', 'SALES'],
  konfirmasi_pembayaran: ['KEUANGAN', 'OPERATOR'],
  daftar_tagihan: SEMUA_PERAN,
  daftar_pembayaran: SEMUA_PERAN,
  buat_kwitansi: ['KEUANGAN', 'OPERATOR', 'SALES'],
  impor_mutasi_bank: ['KEUANGAN', 'OPERATOR'],
  daftar_mutasi_bank: ['KEUANGAN', 'OPERATOR'],
  abaikan_mutasi_bank: ['KEUANGAN', 'OPERATOR'],
  kirim_pengingat_tagihan: ['KEUANGAN', 'OPERATOR'],
  lapor_konsinyasi: ['SALES', 'OPERATOR', 'KEUANGAN'],
  batalkan_laporan_konsinyasi: ['OPERATOR', 'KEUANGAN'],
  titipan_konsinyasi: SEMUA_PERAN,
  catat_retur: ['SALES', 'OPERATOR', 'DRIVER', 'KEUANGAN'],
  terima_retur: ['DRIVER', 'OPERATOR', 'PRODUKSI'],
  batalkan_retur: ['SALES', 'OPERATOR', 'DRIVER', 'KEUANGAN'],
  daftar_retur: SEMUA_PERAN,
  atur_pengguna: ['OPERATOR'],
  daftar_pengguna: ['OPERATOR'],
  lapor_produksi: ['PRODUKSI', 'OPERATOR'],
  daftar_kebutuhan_produksi: ['PRODUKSI', 'OPERATOR'],
  atur_produk: ['OPERATOR'],
  cek_stok: null,
  rekap_pengiriman: null,
  cari_master: null,
};

function bolehPakai(namaTool, peran) {
  const izin = AKSES_TOOL[namaTool];
  if (izin === undefined || izin === null) return true;
  return punyaPeran(peran, ...izin);
}

/** Tool ERP yang ditawarkan ke model untuk pengirim dengan peran ini. */
function toolsUntukPeran(peran) {
  return TOOLS_ERP.filter((t) => bolehPakai(t.function.name, peran));
}

/** Kompatibilitas lama: punya akses tulis ERP = operator (owner, ERP_USERS, atau terdaftar sebagai operator). */
function cekAksesErp(pengirimJid, isOwner = false, db = null) {
  if (isOwner) return true;
  const no = nomorDariJid(pengirimJid);
  if (!no) return false;
  const list = String(process.env.ERP_USERS || '')
    .split(',')
    .map((s) => nomorDariJid(s.trim()))
    .filter(Boolean);
  if (list.includes(no)) return true;
  return db ? punyaPeran(peranPengguna(db, pengirimJid), 'OPERATOR') : false;
}

function tolakAkses(namaTool) {
  const izin = AKSES_TOOL[namaTool] || [];
  const label = izin.map((p) => LABEL_PERAN[p]).join(' atau ');
  return {
    ok: false,
    ditolak: true,
    pesan: `Maaf, ini hanya untuk ${label || 'pengguna terdaftar'}. Minta operator mendaftarkan perannya dulu.`,
  };
}

const ARG_NO_PO = {
  type: 'string',
  description: 'Nomor PO, contoh FR001-261221 (boleh ditulis "PO FR001 - 261221"). Kalau user membalas kartu PO, ambil dari blok KARTU YANG DIBALAS.',
};

const ITEM_UBAH = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      produk: { type: 'string' },
      qty: { type: 'integer' },
      harga: { type: 'number' },
    },
    required: ['produk'],
  },
};

const TOOLS_ERP = [
  {
    type: 'function',
    function: {
      name: 'buat_draft_po',
      description:
        'Buat DRAFT PO dari pesanan toko (teks/foto/PDF/Excel). Belum menyimpan PO. Kembalikan kartu draft untuk dikonfirmasi user.',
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
          tanggal: { type: 'string', description: 'Tanggal kirim yang diminta (opsional, default hari ini WIB)' },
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
        'Perbarui DRAFT PO yang sedang aktif (belum disimpan): ganti gudang, tanggal, toko, no PO toko, qty, harga, alamat, atau kode toko. Untuk PO yang SUDAH tersimpan pakai ubah_pesanan.',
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
        'Panggil HANYA setelah user jelas menyetujui draft ("ya", "ok", "gas", "lanjut", "benar"). Menyimpan draft jadi PO bernomor. PO dari sales dikirim ke operator untuk dikonfirmasi; PO dari operator langsung jadi. TIDAK membuat invoice.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_draft',
      description: 'Hapus DRAFT PO yang sedang aktif (belum disimpan) jika user membatalkan.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cek_stok',
      description: 'Cek stok teoritis (belum opname) per gudang (DEPOK/KODAU) dan opsional per produk, termasuk qty yang sudah dipesan PO yang dikonfirmasi dan yang sedang diproduksi.',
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
      description:
        'Batalkan surat jalan (DO) beserta invoicenya kalau sudah terbit (soft delete). Stok kembali, PO bisa dikirim ulang. Panggil hanya setelah user mengonfirmasi.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'string', description: 'Nomor DO (DO/2111/GELAELMT/2026) atau nomor invoice' },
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
      description: 'Kirim ulang PDF surat jalan dan invoice (kalau sudah terbit) dari nomor DO, nomor invoice, atau nomor PO.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'string', description: 'Nomor DO, nomor invoice, atau nomor PO' },
          jenis: { type: 'string', enum: ['SURAT_JALAN', 'INVOICE'], description: 'Isi kalau cuma salah satu yang diminta.' },
        },
        required: ['no_inv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'setujui_pesanan',
      description: 'Konfirmasi PO yang menunggu (khusus operator). Pakai saat operator menanggapi PO dengan "ok", "setuju", "acc", "gas", "lanjut", atau sejenisnya. Kalau dia langsung minta surat jalan, cukup buat_do.',
      parameters: { type: 'object', properties: { no_po: ARG_NO_PO }, required: ['no_po'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tolak_pesanan',
      description: 'Tolak PO yang menunggu konfirmasi (khusus operator), sertakan alasannya kalau disebut.',
      parameters: {
        type: 'object',
        properties: { no_po: ARG_NO_PO, alasan: { type: 'string' } },
        required: ['no_po'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ubah_pesanan',
      description:
        'Ubah PO yang SUDAH tersimpan: qty, harga, tambah/hapus produk, tanggal kirim, gudang, catatan, no PO toko. Operator boleh selama dokumen belum dibuat; sales hanya PO miliknya yang masih menunggu konfirmasi.',
      parameters: {
        type: 'object',
        properties: {
          no_po: ARG_NO_PO,
          tanggal_kirim: { type: 'string' },
          gudang: { type: 'string', enum: ['DEPOK', 'KODAU'] },
          catatan: { type: 'string' },
          no_po_toko: { type: 'string' },
          item: { ...ITEM_UBAH, description: 'Ganti seluruh daftar item (produk, qty, harga opsional)' },
          ubah_item: { ...ITEM_UBAH, description: 'Ubah qty/harga produk tertentu' },
          tambah_item: { ...ITEM_UBAH, description: 'Tambah produk baru (wajib qty)' },
          hapus_item: { type: 'array', items: { type: 'string' }, description: 'Nama produk yang dihapus' },
        },
        required: ['no_po'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_pesanan',
      description: 'Batalkan PO yang sudah tersimpan (belum ada invoice). Panggil hanya setelah user jelas minta batal.',
      parameters: {
        type: 'object',
        properties: { no_po: ARG_NO_PO, alasan: { type: 'string' } },
        required: ['no_po'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'status_pesanan',
      description: 'Lihat status dan riwayat satu PO ("PO FR001 sampai mana?").',
      parameters: { type: 'object', properties: { no_po: ARG_NO_PO }, required: ['no_po'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_pesanan',
      description: 'Daftar PO dengan filter status, toko, sales, atau rentang tanggal kirim. Contoh: PO yang menunggu konfirmasi, PO Fikri minggu ini.',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['MENUNGGU_APPROVAL', 'DISETUJUI', 'DIKIRIM', 'SELESAI', 'DITOLAK', 'DIBATALKAN', 'BERJALAN', 'SEMUA'],
            description: 'BERJALAN = menunggu konfirmasi + dikonfirmasi + dalam pengiriman (default)',
          },
          toko: { type: 'string' },
          sales: { type: 'string', description: 'Nomor WA atau nama sales' },
          milik_saya: { type: 'boolean', description: 'Hanya PO yang dibuat pengirim' },
          dari: { type: 'string', description: 'Tanggal kirim mulai' },
          sampai: { type: 'string', description: 'Tanggal kirim sampai' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'buat_do',
      description:
        'Buat surat jalan / DO (PDF) untuk satu PO; barang keluar gudang dan stok terpotong. PO yang masih menunggu otomatis dikonfirmasi kalau yang meminta operator. Invoice BELUM dibuat (terbit otomatis saat barang diterima toko). Default semua sisa PO; isi item untuk kirim sebagian.',
      parameters: {
        type: 'object',
        properties: {
          no_po: ARG_NO_PO,
          driver: { type: 'string', description: 'Nama atau nomor driver terdaftar (opsional; kosong = dikabarkan ke semua driver)' },
          item: { ...ITEM_UBAH, description: 'Hanya untuk kirim sebagian: produk dan qty yang dikirim' },
          tanggal: { type: 'string', description: 'Tanggal kirim (opsional; default tanggal kirim PO atau hari ini)' },
          catatan: { type: 'string' },
        },
        required: ['no_po'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_terima',
      description:
        'Catat barang SUDAH diterima toko (biasanya driver membalas kartu DO dengan foto surat jalan bertanda tangan). Item yang tidak disebut dianggap diterima penuh. Invoice terbit otomatis dari qty yang diterima.',
      parameters: {
        type: 'object',
        properties: {
          no_do: { type: 'string', description: 'Nomor DO atau nomor PO. Ambil dari blok KARTU YANG DIBALAS kalau ada; boleh kosong kalau driver hanya punya satu DO di jalan.' },
          item: {
            type: 'array',
            description: 'Hanya produk yang qty diterimanya BERBEDA dari surat jalan',
            items: {
              type: 'object',
              properties: { produk: { type: 'string' }, qty: { type: 'integer', description: 'Qty yang diterima toko' } },
              required: ['produk', 'qty'],
            },
          },
          penerima: { type: 'string', description: 'Nama penerima di toko kalau disebut' },
          catatan: { type: 'string', description: 'Mis. alasan barang ditolak' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'tutup_sisa_pesanan',
      description: 'Tutup sisa PO yang tidak jadi dikirim (khusus operator) supaya PO selesai. Panggil hanya setelah operator jelas meminta.',
      parameters: {
        type: 'object',
        properties: { no_po: ARG_NO_PO, alasan: { type: 'string' } },
        required: ['no_po'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_pengiriman',
      description: 'Daftar surat jalan (DO): yang masih dalam perjalanan atau sudah diterima. Driver otomatis melihat DO miliknya.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['DIKIRIM', 'DITERIMA', 'SEMUA'], description: 'Default DIKIRIM (dalam perjalanan)' },
          toko: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ajukan_tukar_faktur',
      description:
        'Sales/BMA melapor invoice sudah ditukar faktur di toko (bisa beberapa invoice sekaligus). Dikirim ke keuangan untuk dikonfirmasi.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'array', items: { type: 'string' }, description: 'Nomor invoice (atau nomor PO/DO kalau hanya satu invoice)' },
          tanggal: { type: 'string', description: 'Tanggal tukar faktur (default hari ini)' },
          catatan: { type: 'string' },
        },
        required: ['no_inv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'konfirmasi_tukar_faktur',
      description: 'Keuangan mengonfirmasi tukar faktur yang diajukan sales ("ok"), atau mengembalikannya (setuju=false + alasan).',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'array', items: { type: 'string' } },
          setuju: { type: 'boolean', description: 'Default true' },
          alasan: { type: 'string' },
        },
        required: ['no_inv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_invoice',
      description: 'Daftar invoice terbit, bisa disaring status tukar faktur ("invoice yang belum tukar faktur", "tukar faktur yang menunggu konfirmasi"), toko, atau sales.',
      parameters: {
        type: 'object',
        properties: {
          tukar_faktur: { type: 'string', enum: ['BELUM', 'DIAJUKAN', 'DIKONFIRMASI', 'SEMUA'], description: 'Default SEMUA' },
          toko: { type: 'string' },
          sales: { type: 'string', description: 'Nomor WA atau nama sales' },
          milik_saya: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'catat_pembayaran',
      description:
        'Catat uang masuk dari toko (transfer, cek/giro, tunai, setoran). Satu pembayaran boleh untuk beberapa invoice; potongan (biaya admin, promo) ikut menutup tagihan. Tanpa nomor invoice: dialokasikan ke invoice toko yang paling lama. Dari keuangan/operator langsung resmi; dari sales menunggu konfirmasi keuangan; giro lunas setelah cair.',
      parameters: {
        type: 'object',
        properties: {
          jumlah: { type: 'number', description: 'Uang yang diterima (setelah dipotong), rupiah' },
          metode: { type: 'string', enum: ['TRANSFER', 'CEK_GIRO', 'TUNAI', 'SETORAN', 'LAINNYA'] },
          invoice: {
            type: 'array',
            description: 'Invoice yang dibayar. jumlah/potongan per invoice hanya kalau disebut; kosongkan supaya diisi otomatis',
            items: {
              type: 'object',
              properties: { no_inv: { type: 'string' }, jumlah: { type: 'number' }, potongan: { type: 'number' } },
              required: ['no_inv'],
            },
          },
          toko: { type: 'string', description: 'Kalau invoice tidak disebut' },
          potongan: { type: 'number', description: 'Total potongan yang diterima sebagai pengurang tagihan' },
          ket_potongan: { type: 'string', description: 'Mis. biaya admin bank, potongan promo' },
          tanggal: { type: 'string', description: 'Tanggal uang masuk (default hari ini)' },
          referensi: { type: 'string', description: 'No referensi transfer / no cek-giro' },
          bank: { type: 'string' },
          giro_jatuh_tempo: { type: 'string', description: 'Tanggal giro bisa dicairkan' },
          mutasi_id: { type: 'integer', description: 'Nomor mutasi bank (#id) kalau pembayaran ini dari daftar mutasi' },
          catatan: { type: 'string' },
        },
        required: ['jumlah'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'konfirmasi_pembayaran',
      description:
        'Keuangan memproses pembayaran: terima (pembayaran dari sales benar sudah masuk; balasan "ok" ke kartu pembayaran), cair (giro sudah cair), tolak (salah catat / giro ditolak, sertakan alasan).',
      parameters: {
        type: 'object',
        properties: {
          no_bayar: { type: 'string', description: 'Nomor pembayaran, contoh BYR/261222/001. Ambil dari blok KARTU YANG DIBALAS kalau ada.' },
          aksi: { type: 'string', enum: ['TERIMA', 'CAIR', 'TOLAK'] },
          alasan: { type: 'string' },
        },
        required: ['no_bayar', 'aksi'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_tagihan',
      description: 'Invoice yang belum lunas (sisa tagihan, umur, status tukar faktur), per toko atau per sales. "Siapa yang belum bayar?", "tagihan Gelael".',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string' },
          sales: { type: 'string', description: 'Nomor WA atau nama sales' },
          milik_saya: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_pembayaran',
      description: 'Riwayat pembayaran; bisa disaring status (menunggu konfirmasi, giro belum cair, diterima, dibatalkan) atau toko.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['MENUNGGU_KONFIRMASI', 'MENUNGGU_CAIR', 'DITERIMA', 'DIBATALKAN', 'SEMUA'] },
          toko: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'buat_kwitansi',
      description: 'Buat (atau kirim ulang) PDF kwitansi per invoice, biasanya untuk dibawa saat tukar faktur. Boleh beberapa invoice sekaligus.',
      parameters: {
        type: 'object',
        properties: {
          no_inv: { type: 'array', items: { type: 'string' } },
          tanggal: { type: 'string', description: 'Tanggal kwitansi (default hari ini)' },
        },
        required: ['no_inv'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'impor_mutasi_bank',
      description: 'Impor file mutasi rekening (CSV/Excel dari internet banking) yang dikirim keuangan. Hanya uang masuk yang dicatat, lalu bot menyarankan invoice yang cocok.',
      parameters: { type: 'object', properties: { bank: { type: 'string', description: 'Nama bank/rekening (opsional)' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_mutasi_bank',
      description: 'Mutasi bank yang belum dicocokkan ke pembayaran, beserta saran invoicenya. Untuk mencatatnya pakai catat_pembayaran dengan mutasi_id.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'abaikan_mutasi_bank',
      description: 'Tandai mutasi bank bukan pembayaran invoice (mis. bunga, setoran modal).',
      parameters: { type: 'object', properties: { mutasi_id: { type: 'integer' }, alasan: { type: 'string' } }, required: ['mutasi_id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kirim_pengingat_tagihan',
      description:
        'Pengingat rutin. jenis TAGIHAN (otomatis tiap Senin pagi: invoice belum lunas) atau KONSINYASI (otomatis tanggal 1: toko konsinyasi yang belum lapor penjualan bulan lalu). pratinjau=true: tampilkan isinya ke pengirim saja; false: kirim sekarang.',
      parameters: {
        type: 'object',
        properties: {
          jenis: { type: 'string', enum: ['TAGIHAN', 'KONSINYASI'], description: 'Default TAGIHAN' },
          pratinjau: { type: 'boolean', description: 'Default true' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_konsinyasi',
      description:
        'Laporan penjualan toko KONSINYASI untuk satu periode (biasanya bulanan), untuk memantau titipan: per produk terjual berapa, rusak berapa, atau sisa di rak berapa. TIDAK membuat invoice (invoice sudah terbit saat barang diterima). Yang rusak jadi retur dan memotong invoice DO asalnya; DO yang titipannya habis jadi siap tukar faktur. Produk yang tidak disebut dianggap tidak berubah.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string' },
          periode: { type: 'string', description: 'Bulan penjualan, contoh "november 2026", "2026-11", "bulan lalu". Kosong: sampai tanggal 10 = bulan lalu, sesudahnya bulan ini.' },
          item: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                terjual: { type: 'integer', description: 'Botol terjual. Boleh dikosongkan kalau sisa disebut.' },
                sisa: { type: 'integer', description: 'Hitungan sisa di rak/gudang toko. "Habis semua" = 0.' },
                rusak: { type: 'integer', description: 'Botol rusak/kedaluwarsa (diretur). Default 0.' },
              },
              required: ['produk'],
            },
          },
          tambahan: { type: 'boolean', description: 'true hanya kalau user bilang ini penjualan tambahan di luar laporan periode yang sama yang sudah ada' },
          catatan: { type: 'string' },
        },
        required: ['toko', 'item'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_laporan_konsinyasi',
      description: 'Batalkan laporan konsinyasi yang salah (retur rusak dari laporan itu yang belum sampai gudang ikut batal, potongan invoicenya kembali). Hanya setelah user jelas minta batal.',
      parameters: {
        type: 'object',
        properties: {
          no: { type: 'string', description: 'Nomor laporan (KNS/...)' },
          alasan: { type: 'string' },
        },
        required: ['no'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'titipan_konsinyasi',
      description: 'Sisa barang titipan di toko konsinyasi (per produk, nilai, umur titipan, laporan terakhir). Dengan periode: siapa yang sudah/belum lapor penjualan bulan itu.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string', description: 'Opsional, satu toko' },
          periode: { type: 'string', description: 'Opsional, contoh "november" atau "bulan lalu"' },
          milik_saya: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'catat_retur',
      description:
        'Catat barang titipan konsinyasi yang ditarik dari toko (rusak, kedaluwarsa, atau ditarik karena tidak laku). Nilainya memotong invoice DO asalnya (DO paling lama dulu). Barang rusak dari laporan penjualan sudah otomatis jadi retur, jangan dicatat dua kali.',
      parameters: {
        type: 'object',
        properties: {
          toko: { type: 'string' },
          item: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                qty: { type: 'integer' },
                kondisi: { type: 'string', enum: ['RUSAK', 'LAYAK'], description: 'LAYAK = masih bisa dijual lagi (masuk stok gudang). Default RUSAK.' },
              },
              required: ['produk', 'qty'],
            },
          },
          alasan: { type: 'string' },
          gudang: { type: 'string', description: 'Opsional, gudang tujuan (KODAU/DEPOK). Default gudang asal titipan.' },
          sudah_di_gudang: { type: 'boolean', description: 'true kalau barangnya sudah sampai gudang (driver/operator/produksi)' },
        },
        required: ['toko', 'item'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'terima_retur',
      description: 'Barang retur sudah sampai gudang (biasanya balasan kartu retur). Barang layak masuk stok gudang lagi.',
      parameters: {
        type: 'object',
        properties: {
          no_retur: { type: 'string', description: 'Nomor retur RTR/..., dari blok KARTU YANG DIBALAS kalau membalas kartu' },
          gudang: { type: 'string', description: 'Opsional, kalau beda dari gudang di kartu' },
        },
        required: ['no_retur'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'batalkan_retur',
      description: 'Batalkan retur yang salah catat (belum sampai gudang); potongan invoicenya kembali. Hanya setelah user jelas minta batal.',
      parameters: {
        type: 'object',
        properties: { no_retur: { type: 'string' }, alasan: { type: 'string' } },
        required: ['no_retur'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_retur',
      description: 'Daftar retur (default yang belum dibatalkan). status DICATAT = belum sampai gudang.',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['DICATAT', 'DITERIMA', 'DIBATALKAN', 'SEMUA'] },
          toko: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_pengguna',
      description:
        'Daftarkan orang atau ubah perannya (khusus operator). Peran: operator, sales, produksi, driver, keuangan, growth; satu nomor boleh beberapa peran. Wajib nomor WA; kalau belum disebut, tanyakan dulu.',
      parameters: {
        type: 'object',
        properties: {
          nomor: { type: 'string', description: 'Nomor WA, contoh 0812xxxx atau 62812xxxx' },
          nama: { type: 'string' },
          tambah_peran: { type: 'array', items: { type: 'string', enum: PERAN } },
          hapus_peran: { type: 'array', items: { type: 'string', enum: PERAN } },
          kode_sales: { type: 'string', description: 'Kode 2-4 huruf untuk nomor PO, contoh FR untuk Fikri' },
          aktif: { type: 'boolean', description: 'false untuk menonaktifkan orang ini' },
        },
        required: ['nomor'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lapor_produksi',
      description:
        'Catat hasil produksi yang SUDAH masuk gudang ("sudah produksi lemon madu 250 2 karton", "RTD 500 jadi 48 botol"). Menambah stok dan menutup permintaan produksi. Jangan panggil untuk rencana produksi yang belum jadi.',
      parameters: {
        type: 'object',
        properties: {
          item: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                produk: { type: 'string' },
                qty: { type: 'integer' },
                satuan: { type: 'string', enum: ['botol', 'karton'], description: 'Default botol' },
              },
              required: ['produk', 'qty'],
            },
          },
          gudang: { type: 'string', enum: ['DEPOK', 'KODAU'], description: 'Opsional; default gudang yang meminta produksi' },
          catatan: { type: 'string' },
        },
        required: ['item'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_kebutuhan_produksi',
      description: 'Daftar permintaan produksi yang belum terpenuhi, digabung per produk ("produksi apa aja yang masih kurang?").',
      parameters: {
        type: 'object',
        properties: { gudang: { type: 'string', enum: ['DEPOK', 'KODAU'] } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'atur_produk',
      description: 'Atur buffer produksi (botol tambahan di atas kekurangan PO) dan isi per karton satu produk (khusus operator).',
      parameters: {
        type: 'object',
        properties: {
          produk: { type: 'string' },
          buffer: { type: 'integer', description: 'Jumlah botol buffer' },
          isi_per_karton: { type: 'integer', description: 'Jumlah botol per karton' },
        },
        required: ['produk'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'daftar_pengguna',
      description: 'Daftar orang yang terdaftar beserta perannya (khusus operator).',
      parameters: {
        type: 'object',
        properties: { peran: { type: 'string', enum: PERAN } },
      },
    },
  },
];

function buatEksekutorErp(deps = {}) {
  const getDb = () => deps.db || require('../db').db;
  const getDirDokumen = () => deps.dirDokumen || require('../db').DIR_DOKUMEN;
  const getNotif = () => deps.notif || require('./notif');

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

  const sinkronPesanan = (pesanan) => {
    if (typeof deps.onPesananBerubah === 'function') {
      deps.onPesananBerubah(pesanan);
      return;
    }
    try {
      require('./sheets-pesanan').jadwalkanSinkronPesanan(getDb());
    } catch {
      /* opsional */
    }
  };

  /** Peran pengirim: dari ctx.peran (index.js), atau dihitung dari nomor. ctx.isErp lama = operator. */
  const peranDari = (ctx = {}) => {
    const dasar = Array.isArray(ctx.peran) ? ctx.peran : peranPengguna(getDb(), ctx.pengirimJid, { isOwner: ctx.isOwner });
    return ctx.isErp === true && !dasar.includes('OPERATOR') ? [...dasar, 'OPERATOR'] : dasar;
  };

  const namaPengirim = (ctx) => ctx.pengirimNama || normalNomor(ctx.pengirimJid) || 'seseorang';

  /** Kirim kabar ke nomor/peran tertentu dan ingat pesan itu membahas PO yang mana (supaya bisa dibalas). */
  // tujuan: { peran | nomor, kecuali, file, pengirimanId, invoiceId }
  const kabari = async (db, pesanan, tujuan, teks, ctx) => {
    const notif = getNotif();
    const kecuali = [ctx.pengirimJid];
    let hasil = [];
    if (tujuan.peran) hasil = await notif.kirimKePeran(db, tujuan.peran, teks, { kecuali: [...kecuali, ...(tujuan.kecuali || [])] });
    else if (tujuan.nomor && normalNomor(tujuan.nomor) !== normalNomor(ctx.pengirimJid)) {
      const r = await notif.kirimKeNomor(tujuan.nomor, teks);
      if (r) hasil = [r];
    }
    const ref = { pengirimanId: tujuan.pengirimanId, invoiceId: tujuan.invoiceId, pembayaranId: tujuan.pembayaranId };
    const ids = [...new Set((tujuan.pesananIds || [pesanan?.id]).filter(Boolean))];
    // dokumen tanpa PO (retur, laporan konsinyasi, invoice konsinyasi) diingat di kartu_pesan
    const refsKartu = [
      ...(tujuan.kartu || []),
      tujuan.invoiceId ? { jenis: kartuLib.JENIS.INVOICE, id: tujuan.invoiceId } : null,
      tujuan.pembayaranId ? { jenis: kartuLib.JENIS.PEMBAYARAN, id: tujuan.pembayaranId } : null,
    ].filter(Boolean);
    const ingat = (jid, pesanId) => {
      if (!pesanId) return;
      for (const id of ids) catatPesanPesanan(db, id, jid, [pesanId], ref);
      kartuLib.catatKartu(db, jid, pesanId, refsKartu);
    };
    for (const r of hasil) {
      ingat(r.jid, r.pesanId);
      for (const file of [].concat(tujuan.file || [])) {
        const f = await notif.kirimFileKeNomor(r.nomor, file);
        ingat(r.jid, f?.pesanId);
      }
    }
    return hasil;
  };

  const ctxPesanan = (ctx) => ({ ...ctx, peran: peranDari(ctx) });

  const sinkronTagihan = () => {
    if (typeof deps.onTagihanBerubah === 'function') {
      deps.onTagihanBerubah();
      return;
    }
    try {
      require('./sheets-tagihan').jadwalkanSinkronTagihan(getDb());
    } catch {
      /* opsional */
    }
  };

  const sinkronKonsinyasi = () => {
    if (typeof deps.onKonsinyasiBerubah === 'function') {
      deps.onKonsinyasiBerubah();
      return;
    }
    try {
      require('./sheets-konsinyasi').jadwalkanSinkronKonsinyasi(getDb());
    } catch {
      /* opsional */
    }
  };

  /** Cari sales dari nama atau nomor (untuk filter daftar). */
  const cariSales = (db, input) => {
    const nomor = normalNomor(input);
    if (nomor) return { ok: true, nomor };
    const cocok = daftarPengguna(db).filter((u) => (u.nama || '').toLowerCase().includes(String(input).toLowerCase()));
    if (cocok.length !== 1) return { ok: false, pesan: `Sales "${input}" ${cocok.length ? 'cocok ke beberapa orang' : 'tidak ketemu'}. Sebutkan nomornya.` };
    return { ok: true, nomor: cocok[0].nomor };
  };

  const cariTokoId = (db, nama) => {
    const mt = cocokkanToko(db, nama);
    if (mt.status !== 'COCOK') return { ok: false, pesan: `Toko "${nama}" tidak spesifik/tidak ketemu.`, kandidat: (mt.kandidat || []).map((k) => k.nama) };
    return { ok: true, id: mt.hasil.id, nama: mt.hasil.nama };
  };

  /** Kabar ke sales pemilik invoice di pembayaran ini (dikelompokkan per sales). */
  const kabariSalesPembayaran = async (db, b, judul, ctx, lunasIds = []) => {
    const perSales = new Map();
    for (const a of b.alokasi) {
      if (!a.sales_nomor) continue;
      const g = perSales.get(a.sales_nomor) || [];
      g.push(a);
      perSales.set(a.sales_nomor, g);
    }
    for (const [nomor, list] of perSales) {
      const baris = list.map((a) => `• ${a.no_inv} (${a.toko_nama}) ${rupiahSingkat(a.jumlah + a.potongan)}${lunasIds.includes(a.invoice_id) ? ' → *lunas*' : ''}`);
      await kabari(db, null, { nomor, pesananIds: list.map((a) => a.pesanan_id), pembayaranId: b.id }, `${judul}\n${baris.join('\n')}`, ctx);
    }
  };

  /**
   * Tahap 2: setelah PO dikonfirmasi (atau PO yang sudah dikonfirmasi diubah), cek stok gudangnya.
   * Kalau kurang, kabari produksi. Mengembalikan baris ringkas untuk kartu.
   */
  const prosesStok = async (db, p, ctx) => {
    if (deps.tanpaStok) return { ringkas: null, peringatan: null, hasil: null };
    let hasil;
    try {
      hasil = produksiLib.cekKebutuhanProduksi(db, p, ctx);
    } catch (err) {
      console.error('❌ Cek stok PO gagal:', err.message);
      return { ringkas: null, peringatan: null, hasil: null };
    }
    let peringatan = null;
    if (hasil.permintaan_dibatalkan?.length) {
      await kabari(db, p, { peran: 'PRODUKSI' }, produksiLib.formatPesanBatalProduksi(p, hasil.permintaan_dibatalkan, 'PO diubah'), ctx);
    }
    if (hasil.permintaan_baru?.length) {
      const terkirim = await kabari(db, p, { peran: 'PRODUKSI' }, produksiLib.formatPesanProduksi(p, hasil), ctx);
      const pengirimProduksi = punyaPeran(peranDari(ctx), 'PRODUKSI');
      if (!terkirim.length && !pengirimProduksi) peringatan = 'Belum ada orang produksi terdaftar yang bisa dikabari. Daftarkan dulu pakai peran produksi.';
    }
    return { ringkas: produksiLib.ringkasStok(hasil), peringatan, hasil };
  };

  const tempelStok = (res, stok) => {
    if (stok.ringkas && res.kartu) res.kartu = `${res.kartu}\n${stok.ringkas}`;
    if (stok.hasil) res.stok = stok.hasil;
    if (stok.peringatan) res.peringatan = [res.peringatan, stok.peringatan].filter(Boolean).join(' ');
  };

  const jaga = (namaTool, fn) => async (args = {}, ctx = {}) => {
    if (!bolehPakai(namaTool, peranDari(ctx))) return tolakAkses(namaTool);
    return fn(args || {}, ctx);
  };

  return {
    buat_draft_po: jaga('buat_draft_po', async (args, ctx) => {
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
    }),

    ubah_draft: jaga('ubah_draft', async (args, ctx) => {
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      return ubahDraft(db, chatKey, args, { refDate: ctx.refDate });
    }),

    konfirmasi_draft: jaga('konfirmasi_draft', async (_args, ctx) => {
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      const c = ctxPesanan(ctx);
      const res = pesananLib.buatPesananDariDraft(db, chatKey, c, { afterInsertHook: ctx.afterInsertHook });
      if (!res.ok) return res;

      const p = res.pesanan;
      if (res.otomatis) {
        const stok = await prosesStok(db, p, ctx);
        tempelStok(res, stok);
        const kartuOp = formatKartuPesanan(p, { judul: `🆕 *PO BARU* dari ${namaPengirim(ctx)} (operator, langsung jadi)` });
        await kabari(db, p, { peran: 'OPERATOR' }, stok.ringkas ? `${kartuOp}\n${stok.ringkas}` : kartuOp, ctx);
      } else {
        const terkirim = await kabari(
          db,
          p,
          { peran: 'OPERATOR' },
          formatKartuPesanan(p, { judul: `🆕 *PO BARU dari ${namaPengirim(ctx)}*`, petunjuk: PETUNJUK_APPROVAL }),
          ctx
        );
        if (!terkirim.length) {
          res.peringatan = 'Belum ada operator terdaftar yang bisa dikabari. Minta owner mendaftarkan operator.';
        }
      }
      sinkronPesanan(p);
      return res;
    }),

    batalkan_draft: jaga('batalkan_draft', async (_args, ctx) => {
      const db = getDb();
      const chatKey = ctx.chatKey || ctx.chatJid || 'default';
      const ada = hapusDraft(db, chatKey);
      return {
        ok: true,
        pesan: ada ? 'Draft PO dibatalkan.' : 'Memang tidak ada draft yang aktif.',
      };
    }),

    setujui_pesanan: jaga('setujui_pesanan', async (args, ctx) => {
      const db = getDb();
      const res = pesananLib.setujuiPesanan(db, args.no_po, ctxPesanan(ctx));
      if (!res.ok) return res;
      const p = res.pesanan;
      const stok = await prosesStok(db, p, ctx);
      tempelStok(res, stok);
      const ekor = stok.ringkas ? `\n${stok.ringkas}` : '';
      await kabari(db, p, { nomor: p.sales_nomor }, formatKartuPesanan(p, { judul: `✅ *PO kamu sudah dikonfirmasi* ${namaPengirim(ctx)}` }) + ekor, ctx);
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor] }, `✅ PO ${p.no_po} (${p.toko_nama}) sudah dikonfirmasi ${namaPengirim(ctx)}.${ekor}`, ctx);
      sinkronPesanan(p);
      return res;
    }),

    tolak_pesanan: jaga('tolak_pesanan', async (args, ctx) => {
      const db = getDb();
      const res = pesananLib.tolakPesanan(db, args.no_po, args.alasan, ctxPesanan(ctx));
      if (!res.ok) return res;
      const p = res.pesanan;
      const alasan = res.alasan ? `: ${res.alasan}` : '';
      await kabari(db, p, { nomor: p.sales_nomor }, formatKartuPesanan(p, { judul: `❌ *PO kamu ditolak* oleh ${namaPengirim(ctx)}${alasan}` }), ctx);
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor] }, `❌ PO ${p.no_po} (${p.toko_nama}) ditolak oleh ${namaPengirim(ctx)}${alasan}.`, ctx);
      sinkronPesanan(p);
      return res;
    }),

    ubah_pesanan: jaga('ubah_pesanan', async (args, ctx) => {
      const db = getDb();
      const c = ctxPesanan(ctx);
      const { no_po: noPo, ...perubahan } = args;
      const res = pesananLib.ubahPesanan(db, noPo, perubahan, c);
      if (!res.ok) return res;
      const p = res.pesanan;
      const oleh = namaPengirim(ctx);
      const operator = punyaPeran(c.peran, 'OPERATOR');
      if (p.status === STATUS.DISETUJUI) tempelStok(res, await prosesStok(db, p, ctx));
      if (p.sales_nomor) {
        await kabari(db, p, { nomor: p.sales_nomor }, formatKartuPesanan(p, { judul: `✏️ *PO kamu diubah* oleh ${oleh}`, perubahan: res.perubahan }), ctx);
      }
      const menunggu = p.status === STATUS.MENUNGGU_APPROVAL;
      const teksOperator =
        !operator && menunggu
          ? formatKartuPesanan(p, { judul: `✏️ *PO diubah oleh ${oleh}*`, perubahan: res.perubahan, petunjuk: PETUNJUK_APPROVAL })
          : `✏️ PO ${p.no_po} (${p.toko_nama}) diubah oleh ${oleh}: ${res.perubahan.join('; ')}.`;
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor] }, teksOperator, ctx);
      sinkronPesanan(p);
      return res;
    }),

    batalkan_pesanan: jaga('batalkan_pesanan', async (args, ctx) => {
      const db = getDb();
      const res = pesananLib.batalkanPesanan(db, args.no_po, args.alasan, ctxPesanan(ctx));
      if (!res.ok) return res;
      const p = res.pesanan;
      const teks = `🚫 PO ${p.no_po} (${p.toko_nama}) dibatalkan oleh ${namaPengirim(ctx)}${res.alasan ? `: ${res.alasan}` : ''}.`;
      await kabari(db, p, { nomor: p.sales_nomor }, teks, ctx);
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor] }, teks, ctx);
      const dibatalkan = produksiLib.batalkanPermintaanPesanan(db, p.id, 'PO dibatalkan');
      if (dibatalkan.length) {
        pesananLib.catatEvent(db, p.id, { aksi: 'PRODUKSI_DIBATALKAN', ctx, catatan: dibatalkan.map((r) => `${r.produk} ${r.sisa}`).join(', ') });
        await kabari(db, p, { peran: 'PRODUKSI' }, produksiLib.formatPesanBatalProduksi(p, dibatalkan, 'PO dibatalkan'), ctx);
        res.produksi_dibatalkan = dibatalkan.map((r) => ({ produk: r.produk, qty: r.sisa }));
      }
      sinkronPesanan(p);
      return res;
    }),

    status_pesanan: jaga('status_pesanan', async (args, ctx) => {
      const db = getDb();
      const p = pesananLib.getPesanan(db, args.no_po);
      if (!p) return { ok: false, pesan: `PO "${args.no_po}" tidak ditemukan.` };
      if (!pesananLib.bolehLihat(p, ctxPesanan(ctx))) return { ok: false, ditolak: true, pesan: 'PO ini bukan milikmu, jadi tidak bisa dilihat dari sini.' };
      const petunjuk = p.status === STATUS.MENUNGGU_APPROVAL && punyaPeran(peranDari(ctx), 'OPERATOR') ? PETUNJUK_APPROVAL : null;
      return { ok: true, pesanan: p, kartu: formatKartuPesanan(p, { riwayat: pesananLib.riwayatPesanan(db, p.id), petunjuk }) };
    }),

    daftar_pesanan: jaga('daftar_pesanan', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = { limit: 30 };
      const st = args.status || 'BERJALAN';
      if (st === 'BERJALAN') filter.status = [STATUS.MENUNGGU_APPROVAL, STATUS.DISETUJUI, STATUS.DIKIRIM];
      else if (st !== 'SEMUA') filter.status = st;
      if (args.toko) {
        const mt = cocokkanToko(db, args.toko);
        if (mt.status !== 'COCOK') return { ok: false, pesan: `Toko "${args.toko}" tidak spesifik/tidak ketemu.`, kandidat: (mt.kandidat || []).map((k) => k.nama) };
        filter.toko_id = mt.hasil.id;
      }
      const hanyaSales = peran.every((x) => x === 'SALES');
      if (hanyaSales || args.milik_saya) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      else if (args.sales) {
        const nomor = normalNomor(args.sales);
        if (nomor) filter.sales_nomor = nomor;
        else {
          const cocok = daftarPengguna(db).filter((u) => (u.nama || '').toLowerCase().includes(String(args.sales).toLowerCase()));
          if (cocok.length !== 1) return { ok: false, pesan: `Sales "${args.sales}" ${cocok.length ? 'cocok ke beberapa orang' : 'tidak ketemu'}. Sebutkan nomornya.` };
          filter.sales_nomor = cocok[0].nomor;
        }
      }
      for (const k of ['dari', 'sampai']) {
        if (args[k]) {
          const t = parseTanggalIndo(args[k], ctx.refDate || new Date());
          if (!t) return { ok: false, pesan: `Tanggal "${args[k]}" tidak terbaca.` };
          filter[k] = t;
        }
      }
      const rows = pesananLib.daftarPesanan(db, filter);
      return {
        ok: true,
        jumlah: rows.length,
        hasil: rows.map(pesananLib.barisPesanan),
        catatan: rows.length >= 30 ? 'Ditampilkan 30 PO terbaru, persempit filternya kalau perlu.' : undefined,
      };
    }),

    buat_do: jaga('buat_do', async (args, ctx) => {
      const db = getDb();
      const { no_po: noPo, ...sisaArgs } = args;
      // operator yang minta surat jalan jelas sudah setuju dengan PO-nya
      const awal = pesananLib.getPesanan(db, noPo);
      if (awal?.status === STATUS.MENUNGGU_APPROVAL && punyaPeran(peranDari(ctx), 'OPERATOR')) pesananLib.setujuiPesanan(db, awal.id, ctxPesanan(ctx));
      const res = await kirimLib.buatDo(db, noPo, sisaArgs, ctxPesanan(ctx), {
        dirDokumen: getDirDokumen(),
        skipPdf: ctx.skipPdf,
        afterInsertHook: ctx.afterInsertHook,
      });
      if (!res.ok) return res;
      if (ctx.kirimFile && res.pdf_sj) await ctx.kirimFile(res.pdf_sj);
      const p = res.pesanan;
      const pg = res.pengiriman;
      const ref = { pengirimanId: pg.id };
      const kartuDriver = kirimLib.formatKartuDo(pg, { judul: '🚚 *ANTAR BARANG*', alamat: res.alamat, petunjuk: kirimLib.PETUNJUK_DRIVER });
      const keDriver = res.driver
        ? await kabari(db, p, { nomor: res.driver.nomor, file: res.pdf_sj, ...ref }, kartuDriver, ctx)
        : await kabari(db, p, { peran: 'DRIVER', file: res.pdf_sj, ...ref }, kartuDriver, ctx);
      if (!keDriver.length && !(res.driver && normalNomor(res.driver.nomor) === normalNomor(ctx.pengirimJid))) {
        res.peringatan = res.driver
          ? `Kabar ke driver ${res.driver.nama || res.driver.nomor} gagal terkirim.`
          : 'Belum ada driver terdaftar yang bisa dikabari. Surat jalan tetap dibuat; laporan barang diterima bisa dari operator atau sales.';
      }
      const teksSales = `🚚 PO ${p.no_po} (${p.toko_nama}) dikirim: ${pg.no_sj}${res.driver ? `, driver ${res.driver.nama || res.driver.nomor}` : ''}${res.sebagian ? ' (sebagian)' : ''}.`;
      await kabari(db, p, { nomor: p.sales_nomor, ...ref }, teksSales, ctx);
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor, res.driver?.nomor].filter(Boolean), ...ref }, teksSales, ctx);
      sinkronPesanan(p);
      return res;
    }),

    lapor_terima: jaga('lapor_terima', async (args, ctx) => {
      const db = getDb();
      const c = ctxPesanan(ctx);
      let noDo = args.no_do;
      if (!noDo) {
        const filter = { status_kirim: 'DIKIRIM' };
        if (!punyaPeran(c.peran, 'OPERATOR')) {
          if (punyaPeran(c.peran, 'DRIVER')) filter.driver_nomor = normalNomor(ctx.pengirimJid);
          else filter.sales_nomor = normalNomor(ctx.pengirimJid);
        }
        const jalan = kirimLib.daftarPengiriman(db, filter);
        if (jalan.length !== 1) {
          return {
            ok: false,
            pesan: jalan.length ? `Ada ${jalan.length} surat jalan yang masih di jalan. Yang mana? ${jalan.map(kirimLib.barisPengiriman).join('; ')}` : 'Tidak ada surat jalan yang sedang di jalan.',
          };
        }
        noDo = jalan[0].id;
      }
      const target = kirimLib.getPengiriman(db, noDo, { statusKirim: 'DIKIRIM' });
      const foto = kirimLib.siapkanFotoBukti(ctx.lampiran, getDirDokumen(), `TERIMA-${target?.no_sj || 'DO'}`);
      const res = await kirimLib.laporTerima(db, noDo, args, c, { dirDokumen: getDirDokumen(), skipPdf: ctx.skipPdf, foto: foto.paths, bolehLebih: !!deps.tanpaStok });
      if (!res.ok) return res;
      foto.salin();
      const pg = res.pengiriman;
      const p = res.pesanan || { id: null };
      const iv = res.invoice;
      const ref = { pengirimanId: pg.id, invoiceId: iv?.id };
      const oleh = namaPengirim(ctx);
      const selisih = res.selisih.length ? ` ${kirimLib.kalimatSelisih(res.selisih)}${deps.tanpaStok ? '' : ' (kembali ke gudang)'}.` : '';
      const sisa = res.pesanan?.ada_sisa && !res.pesanan.sisa_ditutup ? ` Sisa PO belum terkirim: ${res.pesanan.items.filter((it) => it.sisa > 0).map((it) => `${it.produk} ${tampilQty(it.sisa)}`).join(', ')}. Bilang "kirim sisanya" kalau mau disusulkan, atau "tutup sisanya" kalau tidak.` : '';
      if (iv) {
        const kartuInv = invoiceLib.formatKartuInvoice(invoiceLib.getInvoice(db, iv.id), { judul: `🧾 *INVOICE TERBIT* (barang diterima, dilaporkan ${oleh})` });
        await kabari(db, p, { peran: 'KEUANGAN', file: res.pdf_inv, ...ref }, kartuInv + (selisih ? `\n⚠️${selisih}` : ''), ctx);
        if (p.sales_nomor) {
          const ekorSales = res.konsinyasi
            ? 'Toko konsinyasi: barangnya titipan. Tiap awal bulan kabari penjualannya (per produk terjual dan rusak, atau sisa di rak). Tukar faktur setelah titipan DO ini habis.'
            : `Setelah tukar faktur di toko, kabari ke sini ya (sebut nomor invoicenya).${deps.tanpaStok ? ' Balas *kwitansi* kalau perlu kwitansinya.' : ''}`;
          await kabari(db, p, { nomor: p.sales_nomor, file: res.pdf_inv, ...ref }, `${kartuInv}${selisih ? `\n⚠️${selisih}` : ''}\n${ekorSales}`, ctx);
        }
      }
      const hasilTeks = iv ? ` Invoice ${iv.no_inv} ${rupiahSingkat(iv.subtotal)}${res.konsinyasi ? ' (konsinyasi, titipan)' : ''}.` : ' Tidak ada barang yang diterima.';
      const teksOp = `✅ ${pg.no_sj} (${pg.toko_nama}) diterima toko, dilaporkan ${oleh}.${hasilTeks}${selisih}${sisa}`;
      await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor].filter(Boolean), ...ref }, teksOp, ctx);
      if (ctx.kirimFile && res.pdf_inv) await ctx.kirimFile(res.pdf_inv);
      if (iv) {
        sinkronKirim(pg, pg.items);
        sinkronTagihan();
      }
      if (res.konsinyasi) sinkronKonsinyasi();
      if (res.pesanan) sinkronPesanan(res.pesanan);
      return res;
    }),

    tutup_sisa_pesanan: jaga('tutup_sisa_pesanan', async (args, ctx) => {
      const db = getDb();
      const res = kirimLib.tutupSisaPesanan(db, args.no_po, args.alasan, ctxPesanan(ctx));
      if (!res.ok) return res;
      const p = res.pesanan;
      await kabari(db, p, { nomor: p.sales_nomor }, `📪 Sisa PO ${p.no_po} (${p.toko_nama}) tidak dikirim: ${res.sisa.join(', ')}${res.alasan ? ` (${res.alasan})` : ''}. Ditutup oleh ${namaPengirim(ctx)}.`, ctx);
      const dibatalkan = produksiLib.batalkanPermintaanPesanan(db, p.id, 'sisa PO ditutup');
      if (dibatalkan.length) await kabari(db, p, { peran: 'PRODUKSI' }, produksiLib.formatPesanBatalProduksi(p, dibatalkan, 'sisa PO ditutup'), ctx);
      sinkronPesanan(p);
      return { ...res, kartu: formatKartuPesanan(p, { judul: '📪 *SISA PO DITUTUP*' }) };
    }),

    daftar_pengiriman: jaga('daftar_pengiriman', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = { limit: 30 };
      const st = args.status || 'DIKIRIM';
      if (st !== 'SEMUA') filter.status_kirim = st;
      if (!punyaPeran(peran, 'OPERATOR', 'KEUANGAN')) {
        if (punyaPeran(peran, 'DRIVER')) filter.driver_nomor = normalNomor(ctx.pengirimJid);
        else if (peran.every((x) => x === 'SALES')) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      }
      if (args.toko) {
        const mt = cocokkanToko(db, args.toko);
        if (mt.status !== 'COCOK') return { ok: false, pesan: `Toko "${args.toko}" tidak spesifik/tidak ketemu.`, kandidat: (mt.kandidat || []).map((k) => k.nama) };
        filter.toko_id = mt.hasil.id;
      }
      const rows = kirimLib.daftarPengiriman(db, filter);
      return { ok: true, jumlah: rows.length, hasil: rows.map(kirimLib.barisPengiriman) };
    }),

    ajukan_tukar_faktur: jaga('ajukan_tukar_faktur', async (args, ctx) => {
      const db = getDb();
      const foto = kirimLib.siapkanFotoBukti(ctx.lampiran, getDirDokumen(), 'TUKAR-FAKTUR');
      const res = invoiceLib.ajukanTukarFaktur(db, args.no_inv, { ...args, foto: foto.paths }, ctxPesanan(ctx));
      if (!res.ok) return res;
      foto.salin();
      const oleh = namaPengirim(ctx);
      let terkirim = 0;
      for (const iv of res.invoice) {
        const p = iv.pesanan_id ? { id: iv.pesanan_id } : null;
        const kartu = invoiceLib.formatKartuInvoice(iv, { judul: `📨 *TUKAR FAKTUR dari ${oleh}*, menunggu konfirmasi`, petunjuk: invoiceLib.PETUNJUK_KEUANGAN });
        const r = await kabari(db, p, { peran: 'KEUANGAN', pengirimanId: iv.pengiriman_id, invoiceId: iv.id }, kartu, ctx);
        terkirim += r.length;
      }
      if (!terkirim && !punyaPeran(peranDari(ctx), 'KEUANGAN')) res.peringatan = 'Belum ada orang keuangan terdaftar yang bisa dikabari. Daftarkan dulu pakai peran keuangan.';
      sinkronTagihan();
      return res;
    }),

    konfirmasi_tukar_faktur: jaga('konfirmasi_tukar_faktur', async (args, ctx) => {
      const db = getDb();
      const res = invoiceLib.konfirmasiTukarFaktur(db, args.no_inv, args, ctxPesanan(ctx));
      if (!res.ok) return res;
      const oleh = namaPengirim(ctx);
      for (const iv of res.invoice) {
        const p = iv.pesanan_id ? { id: iv.pesanan_id } : null;
        const teks = res.setuju
          ? `✅ Tukar faktur ${iv.no_inv} (${iv.toko_nama}) sudah dikonfirmasi ${oleh}.`
          : `↩️ Tukar faktur ${iv.no_inv} (${iv.toko_nama}) dikembalikan ${oleh}${res.alasan ? `: ${res.alasan}` : ''}. Cek lagi lalu ajukan ulang.`;
        await kabari(db, p, { nomor: iv.tf_diajukan_nomor || iv.sales_nomor, pengirimanId: iv.pengiriman_id, invoiceId: iv.id }, teks, ctx);
      }
      sinkronTagihan();
      return res;
    }),

    daftar_invoice: jaga('daftar_invoice', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = { limit: 50 };
      if (args.tukar_faktur && args.tukar_faktur !== 'SEMUA') filter.tukar_faktur = args.tukar_faktur;
      if (args.toko) {
        const mt = cocokkanToko(db, args.toko);
        if (mt.status !== 'COCOK') return { ok: false, pesan: `Toko "${args.toko}" tidak spesifik/tidak ketemu.`, kandidat: (mt.kandidat || []).map((k) => k.nama) };
        filter.toko_id = mt.hasil.id;
      }
      if ((!ctx.semuaInvoice && peran.every((x) => x === 'SALES')) || args.milik_saya) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      else if (args.sales) {
        const nomor = normalNomor(args.sales);
        if (nomor) filter.sales_nomor = nomor;
        else {
          const cocok = daftarPengguna(db).filter((u) => (u.nama || '').toLowerCase().includes(String(args.sales).toLowerCase()));
          if (cocok.length !== 1) return { ok: false, pesan: `Sales "${args.sales}" ${cocok.length ? 'cocok ke beberapa orang' : 'tidak ketemu'}. Sebutkan nomornya.` };
          filter.sales_nomor = cocok[0].nomor;
        }
      }
      const rows = invoiceLib.daftarInvoice(db, filter);
      const total = rows.reduce((a, r) => a + r.subtotal, 0);
      return { ok: true, jumlah: rows.length, total, hasil: rows.map(invoiceLib.barisInvoice), catatan: rows.length >= 50 ? 'Ditampilkan 50 invoice, persempit filternya kalau perlu.' : undefined };
    }),

    cek_stok: jaga('cek_stok', async (args) => {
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
      const stok = hitungStok(db, { gudang: args.gudang, produkId });
      if (stok.bisa_dihitung) {
        stok.items = stok.items.map((it) => {
          const k = produksiLib.infoKomitmen(db, stok.gudang, it.produk_id);
          return { ...it, ...k, bebas: it.teoritis - k.dipesan_po };
        });
        stok.keterangan = 'bebas = teoritis dikurangi qty PO yang sudah dikonfirmasi tapi belum dibuat dokumennya';
      }
      return { ok: true, ...stok };
    }),

    lapor_produksi: jaga('lapor_produksi', async (args, ctx) => {
      const db = getDb();
      const res = produksiLib.laporProduksi(db, args, ctx);
      if (!res.ok) return res;
      const oleh = namaPengirim(ctx);
      await getNotif().kirimKePeran(db, 'OPERATOR', res.kartu, { kecuali: [ctx.pengirimJid] });
      for (const p of res.pesanan_siap) {
        await kabari(db, p, { nomor: p.sales_nomor }, `📦 Stok untuk PO ${p.no_po} (${p.toko_nama}) sudah siap di gudang ${res.gudang} (lapor produksi ${oleh}).`, ctx);
        sinkronPesanan(p);
      }
      return res;
    }),

    daftar_kebutuhan_produksi: jaga('daftar_kebutuhan_produksi', async (args) => {
      const db = getDb();
      const rows = produksiLib.daftarKebutuhan(db, { gudang: args.gudang });
      return { ok: true, jumlah: rows.length, hasil: rows, kartu: produksiLib.formatDaftarKebutuhan(rows) };
    }),

    atur_produk: jaga('atur_produk', async (args, ctx) => {
      const db = getDb();
      return produksiLib.aturProduk(db, args, { oleh: namaPengirim(ctx) });
    }),

    rekap_pengiriman: jaga('rekap_pengiriman', async (args) => {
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
    }),

    cari_master: jaga('cari_master', async (args) => {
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
    }),

    lengkapi_master_toko: jaga('lengkapi_master_toko', async (args, ctx) => {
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
      return lengkapiToko(
        db,
        mt.hasil.id,
        { alamat: args.alamat, kode: args.kode, jenis: args.jenis },
        { oleh, timpa: Boolean(args.timpa) }
      );
    }),

    batalkan_pengiriman: jaga('batalkan_pengiriman', async (args, ctx) => {
      const db = getDb();
      const res = kirimLib.batalkanPengiriman(db, args.no_inv, args.alasan || '', ctx);
      if (!res.ok) return res;
      // baris Sheets hanya ada untuk pengiriman yang sudah punya nomor invoice
      if (res.pengiriman.no_inv) sinkronBatal(res.pengiriman);
      if (res.invoice_dibatalkan) sinkronTagihan();
      if (res.pengiriman.konsinyasi) sinkronKonsinyasi();
      if (res.pengiriman.pesanan_id) {
        const p = pesananLib.getPesanan(db, res.pengiriman.pesanan_id);
        if (p) {
          res.pesanan = p;
          res.pesan += ` PO ${p.no_po} sekarang ${LABEL_STATUS[p.status].toLowerCase()}.`;
          const teks = `🗑️ ${res.pengiriman.no_sj || res.pengiriman.no_inv} (PO ${p.no_po}, ${p.toko_nama}) dibatalkan oleh ${namaPengirim(ctx)}${args.alasan ? `: ${args.alasan}` : ''}.`;
          await kabari(db, p, { peran: 'OPERATOR', kecuali: [p.sales_nomor] }, teks, ctx);
          await kabari(db, p, { nomor: p.sales_nomor }, teks, ctx);
          if (res.pengiriman.driver_nomor && res.pengiriman.status_kirim === 'DIKIRIM') await kabari(db, p, { nomor: res.pengiriman.driver_nomor }, `${teks} Tidak perlu diantar.`, ctx);
          if (res.invoice_dibatalkan) await kabari(db, p, { peran: 'KEUANGAN', kecuali: [p.sales_nomor] }, `🗑️ Invoice ${res.invoice_dibatalkan.no_inv} ikut dibatalkan (${teks.slice(3)})`, ctx);
          sinkronPesanan(p);
        }
      }
      return res;
    }),

    kirim_ulang_dokumen: jaga('kirim_ulang_dokumen', async (args, ctx) => {
      const db = getDb();
      const res = await kirimLib.ambilDokumenPengiriman(db, args.no_inv, getDirDokumen());
      if (res.ok && args.jenis === 'INVOICE' && !res.pdf_inv) return { ok: false, pesan: `Invoice untuk ${res.pengiriman.no_sj} belum terbit. Terbitnya setelah barang dilaporkan diterima toko.` };
      if (res.ok && ctx.kirimFile) {
        if (res.pdf_sj && args.jenis !== 'INVOICE') await ctx.kirimFile(res.pdf_sj);
        if (res.pdf_inv && res.pdf_inv !== res.pdf_sj && args.jenis !== 'SURAT_JALAN') await ctx.kirimFile(res.pdf_inv);
      }
      return res;
    }),

    catat_pembayaran: jaga('catat_pembayaran', async (args, ctx) => {
      const db = getDb();
      const c = ctxPesanan(ctx);
      const input = { ...args };
      if (!input.invoice?.length && input.toko) {
        const t = cariTokoId(db, input.toko);
        if (!t.ok) return t;
        input.toko_id = t.id;
      }
      const foto = kirimLib.siapkanFotoBukti(ctx.lampiran, getDirDokumen(), 'BAYAR');
      input.foto = foto.paths;
      const res = bayarLib.catatPembayaran(db, input, c);
      if (!res.ok) return res;
      foto.salin();
      const b = res.pembayaran;
      const pesananIds = b.alokasi.map((a) => a.pesanan_id);
      const oleh = namaPengirim(ctx);
      if (b.status === bayarLib.STATUS_BAYAR.MENUNGGU_KONFIRMASI) {
        const kartu = bayarLib.formatKartuPembayaran(b, { judul: `📨 *PEMBAYARAN dari ${oleh}*, menunggu konfirmasi`, petunjuk: bayarLib.PETUNJUK_KONFIRMASI });
        const r = await kabari(db, null, { peran: 'KEUANGAN', pesananIds, pembayaranId: b.id }, kartu, ctx);
        if (!r.length) res.peringatan = 'Belum ada orang keuangan terdaftar yang bisa mengonfirmasi. Daftarkan dulu pakai peran keuangan.';
      } else {
        const lunasIds = res.lunas.map((iv) => iv.id);
        const judul = b.status === bayarLib.STATUS_BAYAR.MENUNGGU_CAIR ? `🧾 Giro ${rupiahSingkat(b.jumlah)} dicatat ${oleh} (lunas setelah cair):` : `💰 Pembayaran ${rupiahSingkat(b.jumlah)} diterima (dicatat ${oleh}):`;
        await kabariSalesPembayaran(db, b, judul, ctx, lunasIds);
        await kabari(db, null, { peran: 'KEUANGAN', pesananIds, pembayaranId: b.id }, bayarLib.formatKartuPembayaran(b, { judul: `💰 Dicatat ${oleh}` }), ctx);
      }
      sinkronTagihan();
      return res;
    }),

    konfirmasi_pembayaran: jaga('konfirmasi_pembayaran', async (args, ctx) => {
      const db = getDb();
      const res = bayarLib.prosesPembayaran(db, args.no_bayar, args.aksi, args, ctxPesanan(ctx));
      if (!res.ok) return res;
      const b = res.pembayaran;
      const oleh = namaPengirim(ctx);
      const lunasIds = res.lunas.map((iv) => iv.id);
      const judul = {
        TERIMA: `✅ Pembayaran ${b.no_bayar} ${rupiahSingkat(b.jumlah)} dikonfirmasi ${oleh}:`,
        CAIR: `✅ Giro ${b.no_bayar} ${rupiahSingkat(b.jumlah)} sudah cair (${oleh}):`,
        TOLAK: `🚫 Pembayaran ${b.no_bayar} ${rupiahSingkat(b.jumlah)} dibatalkan ${oleh}${args.alasan ? `: ${args.alasan}` : ''}. Tagihannya terbuka lagi:`,
      }[res.aksi];
      await kabariSalesPembayaran(db, b, judul, ctx, lunasIds);
      const pencatat = b.dicatat_nomor;
      if (pencatat && !b.alokasi.some((a) => a.sales_nomor === pencatat)) {
        await kabari(db, null, { nomor: pencatat, pesananIds: b.alokasi.map((a) => a.pesanan_id), pembayaranId: b.id }, judul.replace(/:$/, '.'), ctx);
      }
      sinkronTagihan();
      return res;
    }),

    daftar_tagihan: jaga('daftar_tagihan', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = {};
      if (args.toko) {
        const t = cariTokoId(db, args.toko);
        if (!t.ok) return t;
        filter.toko_id = t.id;
      }
      if ((!ctx.semuaInvoice && peran.every((x) => x === 'SALES')) || args.milik_saya) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      else if (args.sales) {
        const s = cariSales(db, args.sales);
        if (!s.ok) return s;
        filter.sales_nomor = s.nomor;
      }
      const rows = bayarLib.daftarTagihan(db, filter, ctx.refDate || new Date());
      const total = rows.reduce((a, r) => a + r.sisa, 0);
      return { ok: true, jumlah: rows.length, total_sisa: total, kartu: bayarLib.formatTagihan(rows, { tampilSales: !filter.sales_nomor }) };
    }),

    daftar_pembayaran: jaga('daftar_pembayaran', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = { limit: 30 };
      if (args.status && args.status !== 'SEMUA') filter.status = args.status;
      if (args.toko) {
        const t = cariTokoId(db, args.toko);
        if (!t.ok) return t;
        filter.toko_id = t.id;
      }
      if (!ctx.semuaInvoice && !punyaPeran(peran, 'KEUANGAN', 'OPERATOR')) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      const rows = bayarLib.daftarPembayaran(db, filter);
      return { ok: true, jumlah: rows.length, hasil: rows.map(bayarLib.barisPembayaran) };
    }),

    buat_kwitansi: jaga('buat_kwitansi', async (args, ctx) => {
      const db = getDb();
      const res = await kwitansiLib.buatKwitansi(db, args.no_inv, args, ctxPesanan(ctx), { dirDokumen: getDirDokumen(), skipPdf: ctx.skipPdf });
      if (!res.ok) return res;
      if (ctx.kirimFile) for (const f of res.pdf) await ctx.kirimFile(f);
      if (res.kwitansi.some((k) => k.baru)) sinkronTagihan();
      return res;
    }),

    impor_mutasi_bank: jaga('impor_mutasi_bank', async (args, ctx) => {
      const db = getDb();
      const file = (ctx.lampiran || []).find((l) => l.path && /\.(csv|txt|xlsx|xlsm)$/i.test(l.namaAsli || l.path));
      if (!file) return { ok: false, pesan: 'Kirim file mutasi rekening (CSV atau Excel dari internet banking) bersama pesannya.' };
      let mutasi;
      try {
        mutasi = await bankLib.bacaFileMutasi(file.path, file.namaAsli);
      } catch (err) {
        return { ok: false, pesan: `File mutasi belum terbaca: ${err.message}` };
      }
      file.dipakai = true;
      const r = bankLib.simpanMutasi(db, mutasi, args.bank ? `FILE:${String(args.bank).toUpperCase()}` : 'FILE');
      const baru = bankLib.daftarMutasi(db);
      return {
        ok: true,
        dibaca: mutasi.length,
        ...r,
        pesan: `${mutasi.length} mutasi masuk terbaca: ${r.baru} baru, ${r.duplikat} sudah pernah diimpor.`,
        belum_cocok: baru.map(bankLib.barisMutasi),
      };
    }),

    daftar_mutasi_bank: jaga('daftar_mutasi_bank', async () => {
      const db = getDb();
      const rows = bankLib.daftarMutasi(db);
      return { ok: true, jumlah: rows.length, hasil: rows.map(bankLib.barisMutasi) };
    }),

    abaikan_mutasi_bank: jaga('abaikan_mutasi_bank', async (args) => bankLib.abaikanMutasi(getDb(), args.mutasi_id, args.alasan)),

    kirim_pengingat_tagihan: jaga('kirim_pengingat_tagihan', async (args, ctx) => {
      const db = getDb();
      const ref = ctx.refDate || new Date();
      if (args.jenis === 'KONSINYASI') {
        if (args.pratinjau !== false) {
          const { periode, pesan } = pengingatLib.susunPengingatKonsinyasi(db, ref);
          return {
            ok: true,
            pratinjau: true,
            periode: konsLib.labelPeriode(periode),
            penerima: pesan.map((p) => `${p.peran.toLowerCase()} ${p.nomor} (${p.jumlah} toko)`),
            contoh: pesan.find((p) => p.peran === 'OPERATOR')?.teks || pesan[0]?.teks || `Semua toko konsinyasi sudah lapor ${konsLib.labelPeriode(periode)}.`,
          };
        }
        const r = await pengingatLib.kirimPengingatKonsinyasi(db, { refDate: ref, paksa: true, notif: getNotif() });
        return { ok: true, terkirim: r.terkirim.length, pesan: `Pengingat konsinyasi terkirim ke ${r.terkirim.length} orang.` };
      }
      if (args.pratinjau !== false) {
        const isi = pengingatLib.susunPengingat(db, ref);
        return {
          ok: true,
          pratinjau: true,
          penerima: isi.map((p) => `${p.peran.toLowerCase()} ${p.nomor} (${p.jumlah} invoice)`),
          contoh: isi.find((p) => p.peran === 'KEUANGAN')?.teks || isi[0]?.teks || 'Tidak ada tagihan yang perlu diingatkan.',
        };
      }
      const r = await pengingatLib.kirimPengingatTagihan(db, { refDate: ref, paksa: true, notif: getNotif() });
      return { ok: true, terkirim: r.terkirim.length, pesan: `Pengingat terkirim ke ${r.terkirim.length} orang.` };
    }),

    lapor_konsinyasi: jaga('lapor_konsinyasi', async (args, ctx) => {
      const db = getDb();
      const t = cariTokoId(db, args.toko);
      if (!t.ok) return t;
      const foto = kirimLib.siapkanFotoBukti(ctx.lampiran, getDirDokumen(), 'KONSINYASI');
      const res = konsLib.laporKonsinyasi(db, { ...args, toko_id: t.id }, ctxPesanan(ctx), { foto: foto.paths });
      if (!res.ok) return res;
      foto.salin();
      const l = res.laporan;
      const oleh = namaPengirim(ctx);
      const kartuLap = { jenis: kartuLib.JENIS.LAPORAN, id: l.id };
      // sales pemilik toko dapat kartunya kalau bukan dia yang melapor
      if (l.sales_nomor) await kabari(db, null, { nomor: l.sales_nomor, kartu: [kartuLap] }, `${res.kartu.replace('LAPORAN KONSINYASI DICATAT', `LAPORAN KONSINYASI dari ${oleh}`)}`, ctx);
      if (res.retur) {
        const r = await kabari(db, null, { peran: ['DRIVER', 'OPERATOR'], kartu: [{ jenis: kartuLib.JENIS.RETUR, id: res.retur.id }] }, konsLib.formatKartuRetur(res.retur, { judul: `↩️ *RETUR RUSAK* perlu diambil dari toko (laporan ${l.no_lap})`, petunjuk: konsLib.PETUNJUK_RETUR }), ctx);
        if (!r.length) res.peringatan = 'Belum ada driver/operator terdaftar yang bisa dikabari soal retur.';
      }
      const keu = [];
      for (const iv of res.potongan) keu.push(`• ${iv.no_inv}: dipotong retur ${rupiahSingkat(iv.retur)} → tagihan ${rupiahSingkat(iv.tagihan)}`);
      for (const iv of res.siap_tukar_faktur) keu.push(`• ${iv.no_inv}: titipan habis, siap tukar faktur (${rupiahSingkat(iv.tagihan)})`);
      if (keu.length) {
        const kartuInv = [...res.potongan.map((iv) => ({ jenis: kartuLib.JENIS.INVOICE, id: iv.invoice_id })), ...res.siap_tukar_faktur.map((iv) => ({ jenis: kartuLib.JENIS.INVOICE, id: iv.id }))];
        await kabari(db, null, { peran: 'KEUANGAN', kartu: [kartuLap, ...kartuInv] }, `📊 Laporan konsinyasi ${l.no_lap} (${l.toko_nama}) dari ${oleh}:\n${keu.join('\n')}`, ctx);
      }
      await kabari(db, null, { peran: 'OPERATOR', kecuali: [l.sales_nomor].filter(Boolean), kartu: [kartuLap] }, `📊 Laporan konsinyasi ${l.no_lap} (${l.toko_nama}, ${konsLib.labelPeriode(l.periode)}) dicatat ${oleh}: terjual ${l.items.reduce((a, it) => a + it.terjual, 0)}, rusak ${l.items.reduce((a, it) => a + it.rusak, 0)}.`, ctx);
      if (res.potongan.length) sinkronTagihan();
      sinkronKonsinyasi();
      return res;
    }),

    batalkan_laporan_konsinyasi: jaga('batalkan_laporan_konsinyasi', async (args, ctx) => {
      const db = getDb();
      const res = konsLib.batalkanLaporan(db, args.no, args.alasan, ctxPesanan(ctx));
      if (!res.ok) return res;
      const l = res.laporan;
      const pulih = res.invoice.length ? ` Potongan retur dibatalkan, tagihan kembali: ${res.invoice.map((iv) => `${iv.no_inv} ${rupiahSingkat(iv.tagihan)}`).join(', ')}.` : '';
      const teks = `🗑️ Laporan konsinyasi ${l.no_lap} (${l.toko_nama}, ${konsLib.labelPeriode(l.periode)}) dibatalkan ${namaPengirim(ctx)}${args.alasan ? `: ${args.alasan}` : ''}.${pulih}`;
      const kartu = [{ jenis: kartuLib.JENIS.LAPORAN, id: l.id }];
      if (l.sales_nomor) await kabari(db, null, { nomor: l.sales_nomor, kartu }, `${teks} Kalau perlu, lapor ulang angkanya.`, ctx);
      await kabari(db, null, { peran: ['KEUANGAN', 'OPERATOR'], kecuali: [l.sales_nomor].filter(Boolean), kartu }, teks, ctx);
      if (res.invoice.length) sinkronTagihan();
      sinkronKonsinyasi();
      return res;
    }),

    titipan_konsinyasi: jaga('titipan_konsinyasi', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const ref = ctx.refDate || new Date();
      const filter = {};
      if (args.toko) {
        const t = cariTokoId(db, args.toko);
        if (!t.ok) return t;
        filter.toko_id = t.id;
      }
      if (args.periode) {
        filter.periode = konsLib.parsePeriode(args.periode, ref);
        if (!filter.periode) return { ok: false, pesan: `Periode "${args.periode}" tidak terbaca.` };
      }
      if (!punyaPeran(peran, 'OPERATOR', 'KEUANGAN', 'DRIVER', 'PRODUKSI') || args.milik_saya) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      const rows = konsLib.daftarTitipan(db, filter, ref);
      const siapTf = konsLib.siapTukarFaktur(db, { toko_id: filter.toko_id, sales_nomor: filter.sales_nomor });
      return { ok: true, jumlah: rows.length, kartu: konsLib.formatTitipan(rows, { periode: filter.periode, tampilSales: !filter.sales_nomor, siapTf }) };
    }),

    catat_retur: jaga('catat_retur', async (args, ctx) => {
      const db = getDb();
      const t = cariTokoId(db, args.toko);
      if (!t.ok) return t;
      const foto = kirimLib.siapkanFotoBukti(ctx.lampiran, getDirDokumen(), 'RETUR');
      const res = konsLib.catatRetur(db, { ...args, toko_id: t.id }, ctxPesanan(ctx), { foto: foto.paths });
      if (!res.ok) return res;
      foto.salin();
      const r = res.retur;
      const kartu = [{ jenis: kartuLib.JENIS.RETUR, id: r.id }];
      const oleh = namaPengirim(ctx);
      if (res.langsung) {
        await kabari(db, null, { peran: 'OPERATOR', kartu }, `↩️ Retur ${r.no_retur} (${r.toko_nama}) dicatat dan sudah diterima gudang ${r.gudang} oleh ${oleh}.`, ctx);
      } else {
        const terkirim = await kabari(db, null, { peran: ['DRIVER', 'OPERATOR'], kartu }, konsLib.formatKartuRetur(r, { judul: `↩️ *RETUR dari ${oleh}*, perlu diambil dari toko`, petunjuk: konsLib.PETUNJUK_RETUR }), ctx);
        if (!terkirim.length) res.peringatan = 'Belum ada driver/operator terdaftar yang bisa dikabari untuk mengambil returnya.';
      }
      const potong = res.invoice.map((iv) => `${iv.no_inv} → tagihan ${rupiahSingkat(iv.tagihan)}`).join(', ');
      if (r.sales_nomor) await kabari(db, null, { nomor: r.sales_nomor, kartu }, `↩️ Retur ${r.no_retur} dari ${r.toko_nama} dicatat ${oleh}: ${r.items.map((it) => `${it.produk} ${it.qty} (${konsLib.LABEL_KONDISI[it.kondisi]})`).join(', ')}.${potong ? ` Invoice dipotong: ${potong}.` : ''}`, ctx);
      if (res.invoice.length) {
        const kartuInv = res.invoice.map((iv) => ({ jenis: kartuLib.JENIS.INVOICE, id: iv.invoice_id }));
        await kabari(db, null, { peran: 'KEUANGAN', kartu: [...kartu, ...kartuInv] }, `↩️ Retur ${r.no_retur} (${r.toko_nama}) memotong invoice:\n${res.invoice.map((iv) => `• ${iv.no_inv} −${rupiahSingkat(r.potongan.find((p) => p.invoice_id === iv.invoice_id)?.nilai || 0)} → tagihan ${rupiahSingkat(iv.tagihan)}${iv.kwitansi_batal.length ? ` (kwitansi ${iv.kwitansi_batal.join(', ')} dibatalkan)` : ''}`).join('\n')}`, ctx);
        sinkronTagihan();
      }
      sinkronKonsinyasi();
      return res;
    }),

    terima_retur: jaga('terima_retur', async (args, ctx) => {
      const db = getDb();
      const res = konsLib.terimaRetur(db, args.no_retur, args, ctxPesanan(ctx));
      if (!res.ok) return res;
      const r = res.retur;
      const kartu = [{ jenis: kartuLib.JENIS.RETUR, id: r.id }];
      const teks = `✅ Retur ${r.no_retur} (${r.toko_nama}) sudah diterima gudang ${r.gudang} oleh ${namaPengirim(ctx)}.`;
      await kabari(db, null, { peran: 'OPERATOR', kartu }, teks, ctx);
      const lain = [r.dicatat_nomor, r.sales_nomor].filter((n, i, a) => n && a.indexOf(n) === i);
      for (const nomor of lain) await kabari(db, null, { nomor, kartu }, teks, ctx);
      sinkronKonsinyasi();
      return res;
    }),

    batalkan_retur: jaga('batalkan_retur', async (args, ctx) => {
      const db = getDb();
      const res = konsLib.batalkanRetur(db, args.no_retur, args.alasan, ctxPesanan(ctx));
      if (!res.ok) return res;
      const r = res.retur;
      const teks = `🗑️ Retur ${r.no_retur} (${r.toko_nama}) dibatalkan ${namaPengirim(ctx)}${args.alasan ? `: ${args.alasan}` : ''}.`;
      await kabari(db, null, { peran: ['DRIVER', 'OPERATOR'], kartu: [{ jenis: kartuLib.JENIS.RETUR, id: r.id }] }, `${teks} Tidak perlu diambil.`, ctx);
      if (res.invoice.length) {
        await kabari(db, null, { peran: 'KEUANGAN', kartu: [{ jenis: kartuLib.JENIS.RETUR, id: r.id }] }, `${teks} Tagihan kembali: ${res.invoice.map((iv) => `${iv.no_inv} ${rupiahSingkat(iv.tagihan)}`).join(', ')}.`, ctx);
        sinkronTagihan();
      }
      sinkronKonsinyasi();
      return res;
    }),

    daftar_retur: jaga('daftar_retur', async (args, ctx) => {
      const db = getDb();
      const peran = peranDari(ctx);
      const filter = { limit: 30 };
      if (args.status === 'SEMUA') filter.semua = true;
      else if (args.status) filter.status = args.status;
      if (args.toko) {
        const t = cariTokoId(db, args.toko);
        if (!t.ok) return t;
        filter.toko_id = t.id;
      }
      if (!punyaPeran(peran, 'OPERATOR', 'KEUANGAN', 'DRIVER', 'PRODUKSI')) filter.sales_nomor = normalNomor(ctx.pengirimJid);
      const rows = konsLib.daftarRetur(db, filter);
      return { ok: true, jumlah: rows.length, hasil: rows.map(konsLib.barisRetur) };
    }),

    atur_pengguna: jaga('atur_pengguna', async (args, ctx) => {
      const db = getDb();
      const res = aturPengguna(db, args, { oleh: namaPengirim(ctx) });
      if (!res.ok) return res;
      const ditambah = (args.tambah_peran || []).length > 0;
      if (ditambah && normalNomor(args.nomor) !== normalNomor(ctx.pengirimJid)) {
        const peran = res.pengguna.peran.map((x) => LABEL_PERAN[x]).join(', ');
        await getNotif().kirimKeNomor(
          res.pengguna.nomor,
          `Halo${res.pengguna.nama ? ` ${res.pengguna.nama}` : ''} 👋 Kamu sudah terdaftar sebagai *${peran}* oleh ${namaPengirim(ctx)}. Laporan dan pertanyaan cukup chat ke nomor ini.`
        );
      }
      return res;
    }),

    daftar_pengguna: jaga('daftar_pengguna', async (args) => {
      const db = getDb();
      const rows = daftarPengguna(db, { peran: args.peran });
      return { ok: true, jumlah: rows.length, hasil: rows.map(formatPengguna) };
    }),
  };
}

module.exports = {
  TOOLS_ERP,
  AKSES_TOOL,
  buatEksekutorErp,
  bolehPakai,
  toolsUntukPeran,
  cekAksesErp,
};
