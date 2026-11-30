#!/usr/bin/env node
/* Sinkronisasi harian bukti sosial — dijalankan GitHub Actions
   (.github/workflows/proof-sync.yml), bisa juga manual:
     node --env-file=.env claudedocs/proof/daily-sync.mjs [--dry]

   Kenapa perlu: llms.txt, llms-full.txt dan agents.md dirender Shopify dalam
   mode terbatas — hanya `settings` dan `request` yang terbaca (diuji 30 Nov
   2026). Ulasan sudah live lewat setting koleksi `proof_collection`, tapi
   jumlah pembeli unik hanya ada di metafield TOKO `treelogy.unique_buyers`
   (ditulis dashboard tiap malam), yang tidak terbaca di sana. Jadi:

   1. Sebaran bintang /pages/reviews  → sync-metafields.mjs --summary-only
      (metafield toko treelogy.reviews_summary, dari Klaviyo API).
   2. Pembeli unik → setting tema `unique_buyers` di config/settings_data.json
      tema LIVE. Hanya ditulis bila angka RATUSAN-nya naik (yang tampil
      "24,900+"), jadi jarang; tidak pernah turun. Satu kunci itu saja yang
      diganti, di teks file yang baru dibaca, dan checksum dicek ulang tepat
      sebelum menulis supaya simpanan theme editor tidak tertimpa.

   Ini pengecualian sadar dari aturan "deploy lewat qa-lib/deploy.mjs":
   yang berubah satu nilai data, bukan kode, dan gerbang QA tidak memeriksa
   nilai itu. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes('--dry');
/* --theme <id>: uji ke tema lain (draft), bukan tema live. */
const THEME_ARG = process.argv.includes('--theme') ? process.argv[process.argv.indexOf('--theme') + 1] : null;
const TOKEN = process.env.ADMIN_API_KEY;
if (!TOKEN || !process.env.KLAVIYO_PRIVATE_API_KEY) { console.error('ADMIN_API_KEY / KLAVIYO_PRIVATE_API_KEY kosong'); process.exit(1); }
const API = 'https://treelogymoringa.myshopify.com/admin/api/2026-07/graphql.json';
const FILE = 'config/settings_data.json';
const summary = [];
const log = (s) => { console.log(s); summary.push(s); };

async function gql(query, variables) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(API, { method: 'POST', headers: { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    const j = await r.json();
    if (j.errors?.[0]?.extensions?.code === 'THROTTLED') { await new Promise((s) => setTimeout(s, 2000)); continue; }
    if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400));
    return j.data;
  }
  throw new Error('THROTTLED terus');
}

async function readSettings(themeGid) {
  const d = await gql(`query($t:ID!,$f:[String!]){ theme(id:$t){ files(filenames:$f, first:1){ nodes{ checksumMd5 body{ ... on OnlineStoreThemeFileBodyText{ content } } } } } }`, { t: themeGid, f: [FILE] });
  const n = d.theme.files.nodes[0];
  return { checksum: n.checksumMd5, content: n.body.content };
}
const parse = (txt) => JSON.parse(txt.replace(/^\s*\/\*[\s\S]*?\*\//, ''));

/* ---- 1. sebaran bintang /pages/reviews ---- */
const args = [path.join(HERE, '../klaviyo-reviews/sync-metafields.mjs'), DRY ? '--dry' : '--summary-only'];
const run = spawnSync(process.execPath, args, { encoding: 'utf8', env: process.env });
const line = (run.stdout || '').split('\n').find((l) => l.startsWith('ringkasan toko:')) || '';
if (run.status !== 0) { console.error(run.stdout, run.stderr); throw new Error('sync-metafields gagal'); }
log('Klaviyo → treelogy.reviews_summary: ' + line.replace('ringkasan toko: ', '') + (DRY ? ' (dry)' : ''));

/* ---- 2. pembeli unik → setting tema (untuk llms/agents) ---- */
const d = await gql(`{ shop{ ub: metafield(namespace:"treelogy", key:"unique_buyers"){ value updatedAt } } themes(first:1, roles:[MAIN]){ nodes{ id name } } }`);
const buyers = Number(d.shop.ub?.value || 0);
const theme = THEME_ARG ? { id: 'gid://shopify/OnlineStoreTheme/' + THEME_ARG, name: 'tema #' + THEME_ARG } : d.themes.nodes[0];
if (!buyers) throw new Error('metafield treelogy.unique_buyers kosong');
let { checksum, content } = await readSettings(theme.id);
const current = Number(parse(content).current?.unique_buyers || 0);
const floor = (n) => Math.floor(n / 100) * 100;
log(`Pembeli unik: metafield ${buyers} (diperbarui ${d.shop.ub.updatedAt}), setting tema ${current} → tampil ${floor(current)}+`);

if (floor(buyers) <= floor(current)) {
  log('Setting tema tidak perlu diubah (ratusan sama, atau metafield lebih kecil).');
} else if (DRY) {
  log(`(dry) akan mengubah unique_buyers ${current} → ${buyers}`);
} else {
  /* Kunci bisa hilang bila setting di-reset ke bawaan di theme editor:
     sisipkan di awal "current". */
  const re = /("unique_buyers"\s*:\s*)\d+/;
  const next = re.test(content)
    ? content.replace(re, `$1${buyers}`)
    : content.replace(/("current"\s*:\s*\{)/, `$1\n    "unique_buyers": ${buyers},`);
  if (Number(parse(next).current.unique_buyers) !== buyers) throw new Error('penggantian tidak mengenai current.unique_buyers');
  const again = await readSettings(theme.id);
  if (again.checksum !== checksum) throw new Error('settings_data.json berubah di tengah jalan — dibatalkan, coba lagi besok');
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
  log(`Setting tema ${theme.name}: unique_buyers ${current} → ${buyers} (tampil ${floor(buyers)}+). Terverifikasi.`);
}

if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Bukti sosial\n' + summary.map((s) => '- ' + s).join('\n') + '\n');
