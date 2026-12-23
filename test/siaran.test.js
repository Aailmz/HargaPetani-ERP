// Siaran dari owner di mode komunikasi, dari ujung ke ujung (lihat bantu-wa.js).
const { S, G, FIKRI, SUGENG, ADMIN, OWNER, jid, db, index, dokumen, kutip, chat, ke, teksKe, siapkan, bereskan } = require('./bantu-wa');
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

const GRUP_TUJUAN = [G.PO, G.PRODUKSI, G.DELIVERY, G.KEUANGAN, G.CANVASSING, G.GROWTH];
const siaran = () => db.prepare('SELECT * FROM siaran ORDER BY id DESC LIMIT 1').get();
const id = () => `S${siaran().id}`;
const siap = (pesan, lain = {}) => chat({ dari: OWNER, teks: 'broadcast', ...lain }, [['siapkan_siaran', { pesan }]], '[SELESAI]');
const hasilTool = () => S.permintaan.at(-1).messages.at(-1).content;
const adaTool = (nama) => S.permintaan.at(-1).tools.some((t) => t.function.name === nama);
const keGrup = () => GRUP_TUJUAN.map((g) => ke(g).length);

beforeEach(siapkan);
after(bereskan);

describe('Siaran', () => {
  it('pratinjau dulu, lalu "ok" mengirim ke semua grup sekali saja, tanpa model', async () => {
    await siap([{ grup: ['SEMUA'], isi: 'Mulai besok laporan lewat bot.' }]);
    assert.deepEqual(keGrup(), [0, 0, 0, 0, 0, 0]);
    assert.match(teksKe(OWNER), /Cek siaran dulu ya[\s\S]*Ke grup PO, Produksi, Delivery, Payment & Invoice, Canvassing, Growth[\s\S]*PENGUMUMAN[\s\S]*Mulai besok laporan lewat bot[\s\S]*Balas \*ok\*/);
    S.permintaan = [];
    await chat({ dari: OWNER, teks: 'ok kirim' });
    assert.equal(S.permintaan.length, 0);
    assert.deepEqual(keGrup(), [1, 1, 1, 1, 1, 1]);
    assert.equal(ke(G.ADMIN).length, 0);
    assert.match(teksKe(G.PO), /^📢 \*PENGUMUMAN\*\n\nMulai besok laporan lewat bot\.$/);
    await chat({ dari: OWNER, teks: 'ok' }, 'Sudah terkirim.');
    assert.deepEqual(keGrup(), [1, 1, 1, 1, 1, 1]);
  });

  it('isi beda per grup: SEMUA berarti sisanya; satu tujuan tidak boleh dapat dua versi', async () => {
    await siap([{ grup: ['SEMUA'], isi: 'Umum' }, { grup: ['PRODUKSI'], isi: 'Khusus produksi' }]);
    await chat({ dari: OWNER, teks: 'gas' });
    assert.deepEqual(keGrup(), [1, 1, 1, 1, 1, 1]);
    assert.match(teksKe(G.PRODUKSI), /Khusus produksi/);
    assert.match(teksKe(G.PO), /Umum/);
    await chat({ dari: OWNER, teks: 'x' }, [['siapkan_siaran', { pesan: [{ grup: ['PO'], isi: 'a' }, { grup: ['PO'], isi: 'b' }] }]], 'Yang mana?');
    assert.match(hasilTool(), /dua versi/);
  });

  it('model tidak bisa mengirim sebelum owner melihat pratinjaunya; koreksi menggantikan draf', async () => {
    await chat({ dari: OWNER, teks: 'broadcast' }, [['siapkan_siaran', { pesan: [{ grup: ['PO'], isi: 'Lama' }] }]], [['kirim_siaran', { id: 'S1' }]], '[SELESAI]');
    const n = siaran().id;
    await chat({ dari: OWNER, teks: 'ganti' }, [['siapkan_siaran', { id: id(), pesan: [{ grup: ['PO'], isi: 'Baru' }] }], ['kirim_siaran', { id: id() }]], '[SELESAI]');
    assert.equal(ke(G.PO).length, 0);
    assert.match(JSON.stringify(S.permintaan.at(-1).messages), /Belum boleh dikirim/);
    assert.equal(siaran().id, n);
    await chat({ dari: OWNER, teks: 'kirim yang tadi ya semuanya' }, [['kirim_siaran', { id: id() }]], '[SELESAI]');
    assert.match(teksKe(G.PO), /Baru/);
    assert.doesNotMatch(teksKe(G.PO), /Lama/);
  });

  it('hanya owner: operator dan orang lain tidak ditawari alatnya, juga owner di dalam grup', async () => {
    for (const p of [{ dari: ADMIN }, { dari: FIKRI }, { dari: OWNER, grup: G.PO, tag: true }]) {
      await chat({ teks: 'broadcast dong', ...p }, [['siapkan_siaran', { pesan: [{ grup: ['SEMUA'], isi: 'x' }] }]], 'Tidak bisa.');
      assert.equal(adaTool('siapkan_siaran'), false);
    }
    assert.equal(siaran(), undefined);
  });

  it('ke orang: per nama atau peran; balasannya diteruskan ke owner', async () => {
    await siap([{ orang: ['fikri'], isi: 'Telepon aku ya.' }]);
    await chat({ dari: OWNER, teks: 'ok' });
    assert.match(teksKe(FIKRI), /^💬 \*Pesan dari .+\*\n\nTelepon aku ya\.[\s\S]*Balas di sini/);
    await chat({ dari: FIKRI, teks: 'jam berapa pak?' }, [['balas_siaran', { id: id(), teks: 'Jam berapa, Pak?' }]], '[SELESAI]');
    assert.match(S.permintaan.at(-2).messages.at(-1).content, /PESAN DARI OWNER[\s\S]*Telepon aku ya/);
    assert.match(ke(OWNER).at(-1).isi.text, /\*Fikri\* membalas S\d+[\s\S]*Jam berapa, Pak\?/);

    await chat({ dari: SUGENG, teks: 'x' }, 'x');
    assert.equal(adaTool('balas_siaran'), false);
    await siap([{ orang: ['PRODUKSI', 'Megan'], isi: 'Rapat jam 3' }]);
    await chat({ dari: OWNER, teks: 'ok' });
    for (const n of [SUGENG, ADMIN]) assert.match(teksKe(n), /PENGUMUMAN[\s\S]*Rapat jam 3/);
    assert.doesNotMatch(teksKe(FIKRI), /Rapat/);
  });

  it('nama pengirim hanya ditulis kalau diminta, dan bisa dihapus lagi dari draf', async () => {
    const pesan = [{ grup: ['PO'], isi: 'Halo' }];
    await chat({ dari: OWNER, teks: 'tulis dari manajemen' }, [['siapkan_siaran', { pesan, atas_nama: 'Manajemen' }]], '[SELESAI]');
    assert.match(teksKe(OWNER), /PENGUMUMAN\*\nDari: Manajemen\n\nHalo/);
    await chat({ dari: OWNER, teks: 'ganti isinya' }, [['siapkan_siaran', { id: id(), pesan }]], '[SELESAI]');
    assert.equal(siaran().atas_nama, 'Manajemen');
    await chat({ dari: OWNER, teks: 'namanya hapus aja' }, [['siapkan_siaran', { id: id(), pesan, atas_nama: '' }]], '[SELESAI]');
    await chat({ dari: OWNER, teks: 'ok' });
    assert.doesNotMatch(teksKe(G.PO), /Dari:/);
  });

  it('teks panjang yang terpotong tepat di tengah emoji tidak merusak permintaan ke AI', async () => {
    const utuh = () => S.permintaan.every((p) => JSON.stringify(p.messages) === JSON.stringify(JSON.parse(JSON.stringify(p.messages), (k, v) => (typeof v === 'string' ? v.toWellFormed() : v))));
    // dua panjang berselisih satu huruf, jadi salah satunya pasti jatuh di tengah emoji di setiap titik potong
    for (const awal of ['', 'a']) {
      await siap([{ grup: ['PO'], isi: awal + '🙏'.repeat(2000) }], { teks: awal + '🙏'.repeat(2000) });
      await chat({ dari: OWNER, teks: 'halo' }, 'Halo.');
      await chat({ dari: OWNER, teks: 'kirim yang tadi' }, [['kirim_siaran', { id: id() }]], '[SELESAI]');
      await chat({ dari: OWNER, teks: 'halo' }, 'Halo.');
      assert.ok(utuh());
    }
  });

  it('gagal sebagian: "ok" berikutnya cuma ke yang gagal', async () => {
    await siap([{ grup: ['SEMUA'], isi: 'Halo' }]);
    S.gagalKe = G.DELIVERY;
    await chat({ dari: OWNER, teks: 'ok' });
    assert.match(ke(OWNER).at(-1).isi.text, /Gagal terkirim ke grup Delivery/);
    S.gagalKe = null;
    await chat({ dari: OWNER, teks: 'ok' });
    assert.deepEqual(keGrup(), [1, 1, 1, 1, 1, 1]);
    assert.equal(siaran().status, 'TERKIRIM');
  });

  it('lampiran ikut ke semua tujuan', async () => {
    S.naskah.push([['siapkan_siaran', { pesan: [{ grup: ['PO', 'GROWTH'], isi: 'Poster baru' }] }]], '[SELESAI]');
    await chat({ dari: OWNER, isi: dokumen('poster.zip', 'sebar ke grup po dan growth') });
    await chat({ dari: OWNER, teks: 'ok' });
    for (const g of [G.PO, G.GROWTH]) {
      assert.equal(ke(g)[0].isi.fileName, 'poster.zip');
      assert.match(ke(g)[0].isi.caption, /Poster baru/);
    }
  });

  it('file yang dikirim duluan bisa dipakai, dan penerima bisa membalas dengan file', async () => {
    await chat({ dari: OWNER, isi: dokumen('poster.zip') }, 'Ini mau diapakan?');
    const lap = db.prepare('SELECT * FROM laporan ORDER BY id DESC LIMIT 1').get();
    await chat({ dari: OWNER, teks: 'kirim ke fikri' }, [['siapkan_siaran', { pesan: [{ orang: ['Fikri'], isi: 'Pasang ini ya' }], lampiran_dari: `LAP-${lap.id}` }]], '[SELESAI]');
    await chat({ dari: OWNER, teks: 'ok' });
    assert.equal(ke(FIKRI)[0].isi.fileName, 'poster.zip');
    await chat({ dari: FIKRI, isi: dokumen('bukti.zip') }, [['balas_siaran', { id: id(), teks: '' }]], '[SELESAI]');
    const balasan = ke(OWNER).at(-1).isi;
    assert.equal(balasan.fileName, 'bukti.zip');
    assert.match(balasan.caption, /\*Fikri\* membalas/);
  });

  it('batal, dan tarik yang sudah terkirim', async () => {
    await siap([{ grup: ['PO'], isi: 'x' }]);
    await chat({ dari: OWNER, teks: 'gak jadi' });
    assert.equal(siaran().status, 'BATAL');
    await siap([{ grup: ['PO', 'GROWTH'], isi: 'Salah kirim' }]);
    await chat({ dari: OWNER, teks: 'ok' });
    const asli = ke(G.PO)[0].id;
    await chat({ dari: OWNER, teks: 'hapus' }, [['tarik_siaran', { id: id() }]], '[SELESAI]');
    assert.equal(ke(G.PO).at(-1).isi.delete.id, asli);
    assert.equal(ke(G.GROWTH).length, 2);
    assert.match(ke(OWNER).at(-1).isi.text, /sudah dihapus/);
  });

  it('"ok" yang bisa berarti dua hal diserahkan ke model', async () => {
    await chat({ dari: OWNER, teks: 'po' }, [['siapkan_laporan', { jenis: 'PO', judul: 'PO A', isi: 'x', pertanyaan: [] }]], '[SELESAI]');
    await siap([{ grup: ['GROWTH'], isi: 'Halo' }]);
    await chat({ dari: OWNER, teks: 'ok' }, 'Yang mana, laporan atau siaran?');
    assert.equal(ke(G.PO).length + ke(G.GROWTH).length, 0);
    const pratinjau = ke(OWNER).find((k) => /Cek siaran/.test(k.isi.text));
    await chat({ dari: OWNER, teks: 'ok', balas: kutip(pratinjau) });
    assert.equal(ke(G.GROWTH).length, 1);
    assert.equal(ke(G.PO).length, 0);
  });

  it('mode percobaan: satu kiriman per versi, dengan keterangan tujuan aslinya', async () => {
    process.env.GRUP_UJI = '88@g.us';
    await siap([{ grup: ['SEMUA'], isi: 'Umum' }, { grup: ['PO'], isi: 'Khusus PO' }]);
    await chat({ dari: OWNER, teks: 'ok' });
    assert.equal(ke('88@g.us').length, 2);
    assert.match(teksKe('88@g.us'), /Umum\n\n_\(percobaan, nantinya ke grup Produksi, Delivery/);
    assert.deepEqual(keGrup(), [0, 0, 0, 0, 0, 0]);
  });
});
