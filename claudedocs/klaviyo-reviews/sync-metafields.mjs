#!/usr/bin/env node
/* Ringkasan ulasan Klaviyo → metafield STANDAR Shopify `reviews.rating` dan
   `reviews.rating_count`.

   Semua angka rating di tema (badge PDP, kartu koleksi, hero, Shop the Look,
   mini cart, total beranda, panel akun) membaca dua metafield ini. Sejak
   10 Nov 2026 isinya harus datang dari Klaviyo, satu-satunya sumber ulasan.
   Toggle "Sync review metafields to Shopify" di Klaviyo semestinya menulis
   metafield yang sama, tapi sampai Judge.me dicopot ia belum menulis apa pun.
   Skrip ini mengisinya dari Klaviyo Reviews API RESMI (GET /api/reviews,
   private key, terdokumentasi): semua ulasan published dijumlah per produk
   (relasi `item` = "$shopify:::$default:::<product id>"). Angkanya diuji sama
   persis dengan ringkasan widget (10 Nov: kapsul 1545 / 4,96), jadi kalau
   sinkronisasi Klaviyo nanti jalan, keduanya menulis angka yang sama.

   Aturan:
   - Produk dengan ulasan di Klaviyo → rating + rating_count ditulis.
   - Produk tanpa ulasan di Klaviyo tapi masih membawa angka lama
     (sisa Judge.me) → metafield-nya dihapus, supaya tidak ada angka basi.
   - Produk promo 11.11 (vendor "11.11 Promo") memakai angka Inside Out asli,
     sama dengan section ulasannya (lihat sections/KlaviyoReviews.liquid).

   Juga menulis metafield toko `treelogy.reviews_summary` (json: jumlah,
   rata-rata, sebaran bintang 1–5) untuk /pages/reviews. Jalankan sesudah
   setiap impor ulasan ke Klaviyo supaya sebaran ikut terbaru.

   Jalankan:  node --env-file=.env claudedocs/klaviyo-reviews/sync-metafields.mjs [--dry] [--summary-only]
   Idempoten; aman diulang. */
const STORE = 'treelogymoringa.myshopify.com';
const API = `https://${STORE}/admin/api/2025-07/graphql.json`;
const PROMO_SOURCE = 'moringa-inside-out-protocol';
const DRY = process.argv.includes('--dry');
/* --summary-only: tulis ringkasan toko saja, metafield produk tidak disentuh. */
const SUMMARY_ONLY = process.argv.includes('--summary-only');
const TOKEN = process.env.ADMIN_API_KEY;
const KLAVIYO_KEY = process.env.KLAVIYO_PRIVATE_API_KEY;
if (!TOKEN || !KLAVIYO_KEY) { console.error('ADMIN_API_KEY / KLAVIYO_PRIVATE_API_KEY kosong — jalankan dengan --env-file=.env'); process.exit(1); }

async function gql(query, variables) {
  const r = await fetch(API, { method: 'POST', headers: { 'X-Shopify-Access-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors).slice(0, 400));
  return j.data;
}
/* Semua ulasan published → { productId: { rating, count } }. */
async function klaviyoTotals() {
  const H = { Authorization: `Klaviyo-API-Key ${KLAVIYO_KEY}`, revision: '2025-07-15', accept: 'application/vnd.api+json' };
  const sum = {};
  let url = 'https://a.klaviyo.com/api/reviews/?page%5Bsize%5D=100';
  while (url) {
    const r = await fetch(url, { headers: H });
    if (r.status === 429) { await new Promise(res => setTimeout(res, Number(r.headers.get('retry-after') || 2) * 1000)); continue; }
    const j = await r.json();
    if (!r.ok || j.errors) throw new Error('Klaviyo ' + r.status + ' ' + JSON.stringify(j.errors || '').slice(0, 300));
    for (const rv of j.data) {
      const a = rv.attributes;
      const pid = String(rv.relationships?.item?.data?.id || '').split(':::').pop();
      if (!pid || a.status?.value !== 'published' || a.review_type === 'question' || !a.rating) continue;
      (sum[pid] ??= { n: 0, s: 0, d: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } }); sum[pid].n++; sum[pid].s += a.rating;
      sum[pid].d[Math.min(5, Math.max(1, Math.round(a.rating)))]++;
    }
    url = j.links?.next || null;
  }
  const out = {};
  for (const [pid, v] of Object.entries(sum)) out[pid] = { count: v.n, rating: Math.round(v.s / v.n * 100) / 100, dist: v.d };
  return out;
}

async function main() {
  const products = [];
  let after = null;
  do {
    const d = await gql(`query($after:String){ products(first:50, after:$after, query:"status:active"){ pageInfo{ hasNextPage endCursor }
      nodes{ id handle vendor r:metafield(namespace:"reviews", key:"rating"){ value } c:metafield(namespace:"reviews", key:"rating_count"){ value } } } }`, { after });
    products.push(...d.products.nodes);
    after = d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null;
  } while (after);

  const totals = await klaviyoTotals();
  const rows = products.map(p => ({ ...p, ...(totals[p.id.split('/').pop()] || { rating: 0, count: 0, dist: null }),
    before: p.c ? `${JSON.parse(p.r?.value || '{}').value ?? '-'}/${p.c.value}` : '-' }));
  const src = rows.find(r => r.handle === PROMO_SOURCE);
  for (const r of rows) if (r.vendor === '11.11 Promo' && src) { r.rating = src.rating; r.count = src.count; }

  const sets = [], dels = [];
  for (const r of rows) {
    /* Listing hadiah / funnel LP tidak diberi metafield BARU (aturan toko);
       yang sudah membawa angka lama tetap diselaraskan ke Klaviyo. */
    if (/^(TEST|Landing Page|Gift)$/i.test(r.vendor) && !r.r && !r.c) { r.count = 0; r.skip = true; continue; }
    if (r.count > 0) {
      const v = Number.isInteger(r.rating) ? r.rating.toFixed(1) : String(r.rating);
      sets.push({ ownerId: r.id, namespace: 'reviews', key: 'rating', type: 'rating', value: JSON.stringify({ value: v, scale_min: '1.0', scale_max: '5.0' }) });
      sets.push({ ownerId: r.id, namespace: 'reviews', key: 'rating_count', type: 'number_integer', value: String(r.count) });
    } else if (r.r || r.c) {
      dels.push({ ownerId: r.id, namespace: 'reviews', key: 'rating' }, { ownerId: r.id, namespace: 'reviews', key: 'rating_count' });
    }
  }
  /* Ringkasan toko untuk /pages/reviews (sebaran bintang 1–5). Himpunan
     produknya sama dengan snippets/proof.liquid: produk aktif berulasan,
     vendor "11.11 Promo" dilewati (angkanya pinjaman Inside Out). Rata-rata &
     jumlah di halaman tetap dihitung Liquid dari metafield produk; sebaran ini
     hanya dipakai sebagai persentase. */
  const summary = { updated_at: new Date().toISOString(), count: 0, sum: 0, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  for (const r of rows) {
    if (r.vendor === '11.11 Promo' || r.skip || !r.count || !r.dist) continue;
    summary.count += r.count; summary.sum += r.rating * r.count;
    for (const k of [1, 2, 3, 4, 5]) summary.distribution[k] += r.dist[k];
  }
  summary.average = summary.count ? Math.round(summary.sum / summary.count * 100) / 100 : 0;
  delete summary.sum;
  const shopId = (await gql(`{ shop { id } }`)).shop.id;
  sets.push({ ownerId: shopId, namespace: 'treelogy', key: 'reviews_summary', type: 'json', value: JSON.stringify(summary) });
  console.log('ringkasan toko:', JSON.stringify(summary));

  console.log('produk'.padEnd(40), 'sebelumnya'.padEnd(11), 'Klaviyo');
  for (const r of rows) if (!r.skip && (r.count || r.r || r.c)) console.log(r.handle.slice(0, 39).padEnd(40), r.before.padEnd(11), r.count ? `${r.rating}/${r.count}` : 'HAPUS (0 ulasan)');
  if (DRY) return;
  if (SUMMARY_ONLY) { sets.splice(0, sets.length - 1); dels.length = 0; }

  for (let i = 0; i < sets.length; i += 25) {
    const res = await gql(`mutation($m:[MetafieldsSetInput!]!){ metafieldsSet(metafields:$m){ metafields{ id } userErrors{ field message } } }`, { m: sets.slice(i, i + 25) });
    if (res.metafieldsSet.userErrors.length) { console.error('userErrors:', JSON.stringify(res.metafieldsSet.userErrors)); process.exit(1); }
  }
  if (dels.length) {
    const res = await gql(`mutation($m:[MetafieldIdentifierInput!]!){ metafieldsDelete(metafields:$m){ deletedMetafields{ key } userErrors{ field message } } }`, { m: dels });
    if (res.metafieldsDelete.userErrors.length) { console.error('userErrors:', JSON.stringify(res.metafieldsDelete.userErrors)); process.exit(1); }
  }
  console.log(`ditulis ${sets.length}, dihapus ${dels.length} metafield.`);
}
main().catch(e => { console.error(e); process.exit(1); });
