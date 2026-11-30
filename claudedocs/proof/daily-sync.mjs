#!/usr/bin/env node
/* Sinkronisasi bukti sosial.

   Jalur utama: VPS, tiap menit, mode pantau (systemd treelogy-proof-sync,
   lihat claudedocs/proof/vps/):
     node daily-sync.mjs --watch
   Cadangan: GitHub Actions tiap malam (.github/workflows/proof-sync.yml).
   Manual:   node --env-file=.env claudedocs/proof/daily-sync.mjs [--dry] [--theme <id>]

   Kenapa perlu: llms.txt, llms-full.txt dan agents.md dirender Shopify dalam
   mode terbatas — hanya `settings` dan `request` yang terbaca (diuji 30 Nov
   2026). Ulasan di sana sudah live lewat setting koleksi `proof_collection`,
   tapi dua hal butuh penulis dari luar:

   1. Sebaran bintang /pages/reviews → sync-metafields.mjs --summary-only
      (metafield toko treelogy.reviews_summary, dari Klaviyo API).
      Mode --watch: hanya dijalankan bila angka ulasan per produk (metafield
      `reviews.*` yang ditulis app Klaviyo begitu ulasan masuk/diimpor)
      berubah sejak putaran terakhir. Satu panggilan Shopify per menit;
      Klaviyo API hanya disentuh saat ada perubahan.
   2. Pembeli unik → setting tema `unique_buyers` (config/settings_data.json
      tema LIVE), hanya bila angka RATUSAN-nya naik (yang tampil "24,900+");
      tidak pernah turun. Satu kunci saja yang diganti, dan checksum dicek ulang
      tepat sebelum menulis supaya simpanan theme editor tidak tertimpa.

   Gagal di mode --watch → satu pesan Telegram per gangguan (bukan tiap menit),
   dan satu pesan saat pulih. Butuh TELEGRAM_BOT + TELEGRAM_CHAT_ID.

   Pengecualian sadar dari aturan "deploy lewat qa-lib/deploy.mjs": yang
   berubah satu nilai data, bukan kode, dan gerbang QA tidak memeriksanya. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const WATCH = argv.includes('--watch');
/* --theme <id>: uji ke tema lain (draft), bukan tema live. */
const THEME_ARG = argv.includes('--theme') ? argv[argv.indexOf('--theme') + 1] : null;
const STATE_DIR = argv.includes('--state') ? argv[argv.indexOf('--state') + 1] : (process.env.STATE_DIRECTORY || null);
const STATE_FILE = STATE_DIR ? path.join(STATE_DIR, 'state.json') : null;
const TOKEN = process.env.ADMIN_API_KEY;
const API = 'https://treelogymoringa.myshopify.com/admin/api/2026-07/graphql.json';
const FILE = 'config/settings_data.json';
const summary = [];
const log = (s) => { console.log(s); summary.push(s); };

const state = (() => { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; } })();
const saveState = () => { if (STATE_FILE && !DRY) fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); };

async function telegram(text) {
  const bot = process.env.TELEGRAM_BOT, chat = process.env.TELEGRAM_CHAT_ID;
  if (!bot || !chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }) });
  } catch (e) { console.error('telegram gagal:', e.message); }
}
const esc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

async function gql(query, variables) {
  for (let i = 0; i < 5; i++) {
    let j;
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30000) });
      j = await r.json();
    } catch (e) { if (i === 4) throw e; await new Promise((s) => setTimeout(s, 3000 * (i + 1))); continue; }
    if (j.errors?.[0]?.extensions?.code === 'THROTTLED') { await new Promise((s) => setTimeout(s, 2000)); continue; }
    if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400));
    return j.data;
  }
  throw new Error('Shopify tidak menjawab (THROTTLED/jaringan)');
}

async function readSettings(themeGid) {
  const d = await gql(`query($t:ID!,$f:[String!]){ theme(id:$t){ files(filenames:$f, first:1){ nodes{ checksumMd5 body{ ... on OnlineStoreThemeFileBodyText{ content } } } } } }`, { t: themeGid, f: [FILE] });
  const n = d.theme.files.nodes[0];
  return { checksum: n.checksumMd5, content: n.body.content };
}
const parse = (txt) => JSON.parse(txt.replace(/^\s*\/\*[\s\S]*?\*\//, ''));
const floor = (n) => Math.floor(n / 100) * 100;

async function main() {
  if (!TOKEN || !process.env.KLAVIYO_PRIVATE_API_KEY) throw new Error('ADMIN_API_KEY / KLAVIYO_PRIVATE_API_KEY kosong');

  /* Satu panggilan: angka ulasan per produk, pembeli unik, tema live. */
  const d = await gql(`{ products(first:100, query:"status:active"){ nodes{ handle vendor
      r: metafield(namespace:"reviews", key:"rating"){ value } c: metafield(namespace:"reviews", key:"rating_count"){ value } } }
    shop{ ub: metafield(namespace:"treelogy", key:"unique_buyers"){ value updatedAt } }
    themes(first:1, roles:[MAIN]){ nodes{ id name } } }`);

  /* ---- 1. sebaran bintang /pages/reviews ---- */
  const sig = d.products.nodes.filter((p) => p.c && p.vendor !== '11.11 Promo')
    .map((p) => `${p.handle}:${p.c.value}:${p.r?.value || ''}`).sort().join('|');
  if (WATCH && state.reviewsSig === sig) {
    /* tidak ada ulasan baru — Klaviyo API tidak disentuh */
  } else {
    const run = spawnSync(process.execPath, [path.join(HERE, '../klaviyo-reviews/sync-metafields.mjs'), DRY ? '--dry' : '--summary-only'],
      { encoding: 'utf8', env: process.env, timeout: 300000 });
    if (run.status !== 0) throw new Error('sync-metafields gagal: ' + (run.stderr || run.stdout || run.error?.message || '').slice(-400));
    const line = (run.stdout || '').split('\n').find((l) => l.startsWith('ringkasan toko:')) || '';
    log('Klaviyo → treelogy.reviews_summary: ' + line.replace('ringkasan toko: ', '') + (DRY ? ' (dry)' : ''));
    state.reviewsSig = sig;
  }

  /* ---- 2. pembeli unik → setting tema (untuk llms/agents) ---- */
  const buyers = Number(d.shop.ub?.value || 0);
  if (!buyers) throw new Error('metafield treelogy.unique_buyers kosong');
  const theme = THEME_ARG ? { id: 'gid://shopify/OnlineStoreTheme/' + THEME_ARG, name: 'tema #' + THEME_ARG } : d.themes.nodes[0];
  /* Mode pantau: settings_data hanya dibaca bila ratusannya mungkin naik,
     atau sejam sekali (kalau-kalau setting diubah dari theme editor). */
  const stale = !state.settingCheckedAt || Date.now() - state.settingCheckedAt > 3600e3 || state.themeId !== theme.id;
  if (WATCH && !stale && floor(buyers) <= floor(state.setting || 0)) return;

  const { checksum, content } = await readSettings(theme.id);
  const current = Number(parse(content).current?.unique_buyers || 0);
  Object.assign(state, { setting: current, settingCheckedAt: Date.now(), themeId: theme.id });
  if (!WATCH) log(`Pembeli unik: metafield ${buyers} (diperbarui ${d.shop.ub.updatedAt}), setting tema ${current} → tampil ${floor(current)}+`);

  if (floor(buyers) <= floor(current)) {
    if (!WATCH) log('Setting tema tidak perlu diubah (ratusan sama, atau metafield lebih kecil).');
    return;
  }
  if (DRY) { log(`(dry) akan mengubah unique_buyers ${current} → ${buyers}`); return; }
  /* Kunci bisa hilang bila setting di-reset ke bawaan di theme editor:
     sisipkan di awal "current". */
  const re = /("unique_buyers"\s*:\s*)\d+/;
  const next = re.test(content)
    ? content.replace(re, `$1${buyers}`)
    : content.replace(/("current"\s*:\s*\{)/, `$1\n    "unique_buyers": ${buyers},`);
  if (Number(parse(next).current.unique_buyers) !== buyers) throw new Error('penggantian tidak mengenai current.unique_buyers');
  const again = await readSettings(theme.id);
  if (again.checksum !== checksum) { log('settings_data.json baru saja diubah orang lain — dicoba lagi putaran berikutnya'); state.settingCheckedAt = 0; return; }
  const up = await gql(`mutation($t:ID!,$f:[OnlineStoreThemeFilesUpsertFileInput!]!){ themeFilesUpsert(themeId:$t, files:$f){ upsertedThemeFiles{ filename } userErrors{ code message } } }`,
    { t: theme.id, f: [{ filename: FILE, body: { type: 'TEXT', value: next } }] });
  if (up.themeFilesUpsert.userErrors.length) throw new Error(JSON.stringify(up.themeFilesUpsert.userErrors));
  /* Shopify menyimpan asinkron: baca kembali sampai nilainya terlihat. */
  let ok = false;
  for (let i = 0; i < 6 && !ok; i++) {
    await new Promise((s) => setTimeout(s, 3000));
    ok = Number(parse((await readSettings(theme.id)).content).current?.unique_buyers) === buyers;
  }
  if (!ok) throw new Error('unique_buyers tidak terbaca kembali sesudah ditulis');
  state.setting = buyers;
  log(`Setting tema ${theme.name}: unique_buyers ${current} → ${buyers} (tampil ${floor(buyers)}+). Terverifikasi.`);
}

try {
  await main();
  if (WATCH && state.failingSince) {
    await telegram(`✅ <b>Sinkron bukti sosial pulih</b> (gangguan sejak ${esc(state.failingSince)})`);
    delete state.failingSince;
  }
  saveState();
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Bukti sosial\n' + summary.map((s) => '- ' + s).join('\n') + '\n');
} catch (e) {
  console.error(e);
  if (WATCH && !state.failingSince) {
    state.failingSince = new Date().toISOString();
    await telegram(`🔴 <b>Sinkron bukti sosial gagal</b>\n${esc(e.message).slice(0, 800)}\n\nAngka di situs tetap aman (dibaca langsung dari Klaviyo); yang tertunda: sebaran bintang /pages/reviews & angka pelanggan di llms.txt. Log: <code>journalctl -u treelogy-proof-sync</code>`);
  }
  saveState();
  process.exit(1);
}
