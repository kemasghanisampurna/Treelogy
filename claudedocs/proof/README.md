# Bukti sosial: satu sumber (LIVE 30 Nov 2026)

Semua angka rating, jumlah ulasan dan jumlah pelanggan di tema lewat
`snippets/proof.liquid`. Tidak ada angka yang diketik tangan.

| Token | Contoh /id | Contoh /en | Sumber |
|---|---|---|---|
| `[rating]` | 4,96 | 4.96 | Klaviyo Reviews → metafield `reviews.rating` × `reviews.rating_count`, rata-rata berbobot atas `collections.all` (vendor `11.11 Promo` dilewati) |
| `[reviews]` | 2.838 | 2,838 | idem, jumlah |
| `[customers]` | 24.900+ | 24,900+ | `treelogy.unique_buyers` (dashboard, tiap malam), dibulatkan ke bawah ke ratusan |
| `[customers_exact]` | 24.936 | 24,936 | idem, persis |

Pakai: `{% render 'proof', text: section.settings.x %}` (token di setting/locale),
`{% render 'proof', key: 'rating' %}`, `raw: true` untuk angka mentah.

Alur data ulasan: dashboard treelogy-services ("Unduh baru untuk Klaviyo") →
impor ke Klaviyo → app Klaviyo menulis `reviews.*` per produk → tema.
Angka di situs hanya naik sesudah impor ke Klaviyo.

## Yang sudah disambungkan
PDP (buybox, router, close lewat `pdp3-copy`/`pdp4-copy`), testimoni
MainProductDetail, total beranda (FeaturedComment), why-capsules, oil guide,
LP menopause (hero, ulasan, final CTA), io-hero/io-reviews/io-final-cta,
founder letter (intro + checklist), MoringaGuide (tak dipakai, default ikut).

`/pages/reviews` (rv-hub, sejak 30 Nov sore): rata-rata & jumlah lewat proof;
sebaran bintang = metafield toko `treelogy.reviews_summary` (persen) dari
`claudedocs/klaviyo-reviews/sync-metafields.mjs`; kartu marketplace hanya skor
toko (tanpa jumlah); per produk = metafield `reviews.*`. reviews_hub tinggal
untuk daftar ulasan tertulis, topik Tokopedia, moderasi.
JSON-LD produk (`structured-data-product`) = `reviews.*` produk (keputusan
pemilik: ikut Klaviyo, termasuk impor marketplace — risiko rich result diterima).

## llms.txt / llms-full.txt / agents.md
Template teks ini HANYA bisa membaca `settings` dan `request` (diuji 30 Nov:
`shop`, metafield toko, `collections`, `all_products`, `metaobjects` kosong).
Setting bertipe resource tetap jalan, lengkap dengan metafield-nya. Maka:
- produk ← setting tema `proof_collection` = "all" (proof & reviews-hub-facts
  memakainya bila `collections.all` kosong) → rating/ulasan tetap Klaviyo, live;
- pelanggan ← setting `unique_buyers` (Theme settings > Pembeli Unik),
  dibulatkan jadi 24,900+; diperbarui otomatis oleh treelogy-proof-sync (VPS).

## Otomatis
**Utama — VPS, tiap menit** (`treelogy-vps`, systemd `treelogy-proof-sync.timer`,
kode `/opt/treelogy-proof-sync`, env `/etc/treelogy-proof-sync/env` disalin dari
env wa-popup-sync, state `/var/lib/treelogy-proof-sync/state.json`):
`daily-sync.mjs --watch`
1. Begitu app Klaviyo menulis `reviews.*` (sesudah ulasan masuk/diimpor dan
   terbit), sebaran bintang /pages/reviews dihitung ulang dari Klaviyo API
   (~80 detik). Tanpa perubahan: 1 panggilan Shopify, Klaviyo tidak disentuh.
2. Setting tema `unique_buyers` ← metafield `treelogy.unique_buyers` bila
   ratusannya naik; checksum dicek ulang sebelum menulis; tidak pernah turun.
Gagal → 1 pesan Telegram per gangguan + 1 saat pulih.
Perbarui kode: `rsync -a claudedocs/proof/daily-sync.mjs claudedocs/proof/vps claudedocs/klaviyo-reviews/sync-metafields.mjs treelogy-vps:/tmp/treelogy-proof-src/`
lalu `ssh treelogy-vps 'sudo bash /tmp/treelogy-proof-src/vps/install.sh'`.
Log: `ssh treelogy-vps 'journalctl -u treelogy-proof-sync -n 50'`.

**Cadangan — GitHub Actions tiap malam 03:30 WIB** (`.github/workflows/proof-sync.yml`
di `main`, skrip dari `staging`; secrets `SHOPIFY_ADMIN_API_KEY`,
`KLAVIYO_PRIVATE_API_KEY`). Idempoten, aman berjalan berdampingan.

Manual: `node --env-file=.env claudedocs/proof/daily-sync.mjs [--dry] [--theme <id>]`.

## Sesudah impor ulasan ke Klaviyo (manual, opsional)
`node --env-file=.env claudedocs/klaviyo-reviews/sync-metafields.mjs --dry`
(cek), lalu `--summary-only` untuk memperbarui sebaran bintang /pages/reviews
(tanpa `--summary-only` skrip juga menghapus metafield produk 0 ulasan).

## Pengecualian statis (tidak bisa Liquid)
- `locales/en.default.json` `shopify.checkout...or` (string checkout): "Rated 4.96/5 | 24,900+ customers" — perbarui manual kalau rating berubah.
- Deskripsi koleksi `shop-app` (Shop App): "trusted by 24,900+ customers" — cadangan lama di `backup-shop-app-description-20261130.html`.

## Pengaman
`claudedocs/proof/scan.mjs` = lapis **BUKTI** di `new-page-qa/predeploy.mjs`,
nol toleransi. Menolak "X.000+", "X.000 orang/ulasan", "4,x/5", "Dinilai 4,x",
setting rating statis. Komentar/doc dilewati.

## Fakta knowledge base
Metaobject 660067516658 (shopify--knowledge-base-fact) ditulis ulang tanpa
angka: menunjuk ke /pages/reviews, supaya tidak ada angka basi.

## Cadangan
`backup-local-20261130/` = versi working tree lokal sebelum ditimpa versi live+tambalan.
