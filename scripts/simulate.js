#!/usr/bin/env node
// CLI untuk menguji eksekutor tool ERP langsung tanpa WhatsApp & tanpa kunci AI (PRD Bagian 11).
// Contoh:
//   node scripts/simulate.js buat_draft_po '{"toko":"gelael mt haryono","item":[{"produk":"lemon madu 500","qty":12}]}'
//   node scripts/simulate.js konfirmasi_draft '{}'

require('dotenv').config();
const { buatEksekutorErp } = require('../erp/tools');
const { tutupBrowser } = require('../erp/dokumen');

async function main() {
  const toolName = process.argv[2];
  const rawArgs = process.argv[3] || '{}';
  const chatKey = process.argv[4] || 'simulate-cli';

  if (!toolName) {
    console.error('Pakai: node scripts/simulate.js <nama_tool> \'<json_args>\' [chat_key]');
    process.exit(1);
  }

  let args;
  try {
    args = JSON.parse(rawArgs);
  } catch (e) {
    console.error('Argumen JSON tidak valid:', e.message);
    process.exit(1);
  }

  const eksekutor = buatEksekutorErp();
  if (!eksekutor[toolName]) {
    console.error(`Tool "${toolName}" tidak dikenal. Tersedia:`, Object.keys(eksekutor).join(', '));
    process.exit(1);
  }

  const ctx = {
    chatKey,
    chatJid: chatKey,
    pengirimJid: '628000000000@s.whatsapp.net',
    pengirimNama: 'Simulator',
    isOwner: true,
    isErp: true,
    kirimFile: async (p) => console.log('[SIMULATE kirimFile]', p),
  };

  try {
    const res = await eksekutor[toolName](args, ctx);
    if (res && res.kartu) {
      console.log('\n' + res.kartu + '\n');
    }
    console.log(JSON.stringify(res, null, 2));
  } finally {
    await tutupBrowser();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
