# FLONEA — Performance report (2026-11-19)

Scope: speed only. No design, content, feature, business-rule, authentication, database schema, RLS or
production-data changes. No new dependencies.

## How it was measured

- **Tool:** Lighthouse 13.6 (Node API), Chrome 155 headless, performance category only.
- **What:** the production build (`vite build`, served by `vite preview`), with `/api` proxied to the real
  backend and the real FLONEA Supabase project. The baseline build was saved and served unchanged for the
  "before" numbers and the visual comparison.
- **Conditions:** Lighthouse's default **mobile** preset (simulated slow 4G, 4× CPU slowdown,
  412 × 823 px at DPR 2.625) and **desktop** preset. Each page is measured **3 times**, each time in a fresh
  Chrome profile (first visit, empty cache); tables show **medians**.
- **Pages:** home `/`, shop `/shop`, product `/products/signature-duvet-cover`, category
  `/collections/pillows` (there is no "Accessories" category), sign-in `/login`, checkout `/checkout` and
  account dashboard `/account`. Checkout uses a fixture customer session and cart in `localStorage`; the
  account dashboard additionally uses fixture answers for `/api/account/*` (no real customer account
  exists). Nothing was written to the database.
- **Host caveat:** this machine's Lighthouse CPU benchmark index is ~1 100 and it had < 1 GB free memory.
  With the default 4× slowdown that simulates a *slower* phone than Lighthouse's reference device, so the
  absolute mobile numbers are pessimistic. Before and after use identical settings, so the comparison holds.
- **Lab vs field:** these are lab numbers. INP needs real-user (field) data and was not measured; TBT is
  the lab proxy. No field data (CrUX) exists because the site is not deployed.

Scripts (session scratchpad, not part of the project): `lh_run.mjs`, `make_tables.mjs`, plus browser
checks for layout shifts and regressions.

## Bottlenecks found (by user impact)

1. **First visitors saw the bundled catalog, then a different live one.** The page rendered from the
   catalog/content bundled with the site, then replaced it when the API answered. The live homepage hero is
   switched off in the Admin, so the bundled hero appeared and vanished: **CLS 0.734 on mobile / 0.489 on
   desktop**, a second full render (a 330–440 ms long task) and briefly outdated products, prices and
   sections. The announcement bar, footer, About page and product list (21 live vs 18 bundled) also differed.
2. **`index.html` always preloaded the hero image** on `/` — a wasted high-priority download while the hero
   is off.
3. **Images bigger than their slots.** The smallest copy was 700 px. Homepage category cards are 120 px
   squares on phones but `sizes` said `100vw`, so phones fetched the **1100 px** file (e.g. 87 KB for a 120 px
   thumbnail). Desktop product galleries fetched 1100 px for a ~512 px slot; desktop grids 700 px for ~290 px
   cards. Two `sizes` values under-estimated their slot (tablet product grid, About materials, Build a Set)
   — harmless only because nothing smaller than 700 px existed.
4. **All hero slides and every card's hover photo downloaded with the first view**, competing with the main
   image (hidden slides sit inside the viewport, so `loading="lazy"` doesn't defer them).
5. **Late discovery.** The storefront API request only started after the JavaScript ran; page chunks
   (shop, product, account…) and their main images only after the main bundle ran and rendered.
6. **Storefront API: 21 PostgREST requests per cache miss** (five duplicated reads), ~400 ms warm and
   0.7–4.2 s in the Lighthouse runs (the 15 s cache had always expired between runs; idle connections close
   after ~4 s).
7. **The header logo** was a 25 KB file where 9 KB carries every pixel shown.

JavaScript itself is mostly framework code (react-dom, react-router); the app's own start-up data work is
~10 ms. It was not a safe place for large cuts.

## What was changed

### Frontend

| Change | Where |
|---|---|
| **Early start**: the storefront request begins in `index.html`, in parallel with the JavaScript (api.js takes it over; any problem falls back to a normal request). | `src/boot/earlyStart.js` (inlined by `vite.config.js`), `src/lib/api.js` |
| **Main-image preload** for the current page as soon as it is known: home hero (only when shown) or first category card, shop listing photo (immediately), collection photo, product photo (products without colour-specific photos). Same files and `sizes` as the page, enforced by tests. | `src/boot/earlyStart.js`, `src/lib/earlyLoad.test.js` |
| **First visit waits for live data** (max 2.5 s, then falls back to the bundled catalog as before); returning visitors still render instantly from their saved copy. The FLONEA page loader is shown meanwhile (static, in `index.html`). | `src/main.jsx`, `index.html` |
| **Route preloading**: each page's chunk and CSS are preloaded for the current URL (built from the real bundle; code splitting unchanged). | `vite.config.js` (`ROUTE_MODULES`) |
| **360 px and 540 px WebP copies** of every photo (from the original 1600 px JPGs, same quality 82; originals and existing copies untouched) added to every `srcset`. | `scripts/make-webp.py`, `public/images/*-360.webp`, `*-540.webp`, `src/data/images.js` |
| **Correct `sizes`**: product grids, wishlist, category cards (120 px on phones), product gallery, quick add, About, Build a Set, Admin image picker — each checked against the CSS so it is never smaller than the slot. | components/pages listed in the diff |
| **Category cards load first** (eager, high priority) when no hero is shown above them. | `src/pages/HomePage.jsx` |
| **Deferred secondary images**: other hero slides load after the first slide's photo and the first view; card hover photos after the first view or on hover/focus. Switching slides still shows the photo. | `src/lib/firstView.js`, `HomePage.jsx`, `ProductCard.jsx` |
| **Small lossless logo** (543 px, 9 KB) via `srcset`, with display widths per place. | `src/components/layout/Logo.jsx`, `logoSizes.js`, `make-webp.py` |
| **`content-visibility: auto`** on the lower homepage sections only (layout and paint skipped until they come near the screen). | `src/styles/home.css` |

### Backend

| Change | Where |
|---|---|
| **Embedded queries**: products with all their option/variant/set/related rows in one request, collections with their members in one, Store Attributes built from rows already loaded — **21 → 9 requests**, output proven identical to the old code on the live database. | `backend/src/db/catalogRepo.js`, `services/storefrontService.js` |
| **Cache refresh-ahead** (renewed in the background before it expires) and **serve-while-refreshing** for up to `STOREFRONT_STALE_SECONDS` (default 60) after expiry. | `services/storefrontService.js`, `config.js` |
| **Cache cleared on new orders** (stock changed) in addition to Admin changes and cancellations; a load started before an Admin change is never handed out afterwards. | `services/checkoutService.js`, `storefrontService.js` |

Freshness: everything changed through the API (Admin edits, orders, cancellations) is visible on the next
load as before. Only edits made outside the API (e.g. directly in the SQL editor) can now appear up to
cache + stale seconds (75 s) late instead of 15 s. Checkout prices, totals and stock are always re-checked by
the database.

## Results

### Mobile (Lighthouse mobile preset, medians of 3 runs)

| Page | Score | FCP | LCP | TBT | CLS | Speed Index | JS | Images | Requests |
|---|---|---|---|---|---|---|---|---|---|
| Home | 54 → **87** | 0.77 s → 0.77 s | 3.86 s → **3.25 s** | 420 ms → 269 ms | 0.734 → **0.000** | 4.44 s → 1.30 s | 139 KB → 139 KB | 756 KB → **248 KB** (−67 %) | 36 → 30 |
| Shop | 75 → **83** | 0.77 s → 0.77 s | 4.49 s → **4.01 s** | 375 ms → 227 ms | 0.008 → **0.000** | 1.07 s → 1.14 s | 150 KB → 150 KB | 291 KB → **210 KB** (−28 %) | 42 → 44 |
| Product | 78 → **78** | 0.77 s → 0.77 s | 4.11 s → **3.86 s** | 373 ms → 416 ms | 0.001 → **0.000** | 1.06 s → 1.31 s | 149 KB → 150 KB | 238 KB → **127 KB** (−46 %) | 39 → 41 |
| Category (pillows) | 81 → **86** | 0.76 s → 1.81 s | 3.71 s → **3.78 s** | 352 ms → 153 ms | 0.008 → **0.000** | 1.04 s → 1.81 s | 150 KB → 150 KB | 194 KB → **133 KB** (−31 %) | 40 → 42 |
| Sign in | 89 → **91** | 0.77 s → 0.78 s | 2.94 s → **3.04 s** | 279 ms → 189 ms | 0.001 → **0.000** | 0.91 s → 0.99 s | 143 KB → 144 KB | 25 KB → **10 KB** (−62 %) | 26 → 27 |
| Checkout | 91 → **91** | 0.77 s → 0.78 s | 2.96 s → **3.11 s** | 214 ms → 175 ms | 0.039 → **0.000** | 0.86 s → 1.05 s | 147 KB → 148 KB | 69 KB → **27 KB** (−60 %) | 29 → 30 |
| Account dashboard | 89 → **91** | 0.76 s → 0.77 s | 2.95 s → **3.04 s** | 287 ms → 227 ms | 0.001 → **0.000** | 0.85 s → 0.94 s | 145 KB → 146 KB | 51 KB → **20 KB** (−60 %) | 32 → 34 |

### Desktop (Lighthouse desktop preset, medians of 3 runs)

| Page | Score | FCP | LCP | TBT | CLS | Speed Index | JS | Images | Requests |
|---|---|---|---|---|---|---|---|---|---|
| Home | 79 → **100** | 0.22 s → 0.22 s | 0.82 s → **0.73 s** | 21 ms → 14 ms | 0.489 → **0.000** | 0.38 s → 0.29 s | 139 KB → 139 KB | 956 KB → **478 KB** (−50 %) | 37 → 33 |
| Shop | 98 → **99** | 0.22 s → 0.22 s | 1.07 s → **0.93 s** | 7 ms → 5 ms | 0.000 → **0.000** | 0.47 s → 0.49 s | 150 KB → 150 KB | 537 KB → **255 KB** (−53 %) | 48 → 50 |
| Product | 99 → **99** | 0.22 s → 0.22 s | 0.96 s → **0.87 s** | 12 ms → 3 ms | 0.000 → **0.000** | 0.41 s → 0.38 s | 149 KB → 150 KB | 301 KB → **110 KB** (−63 %) | 41 → 43 |
| Category (pillows) | 99 → **99** | 0.22 s → 0.22 s | 0.93 s → **0.83 s** | 7 ms → 6 ms | 0.000 → **0.000** | 0.44 s → 0.50 s | 150 KB → 150 KB | 347 KB → **154 KB** (−56 %) | 43 → 45 |
| Sign in | 100 → **100** | 0.22 s → 0.22 s | 0.68 s → **0.68 s** | 6 ms → 2 ms | 0.034 → **0.034** | 0.26 s → 0.29 s | 143 KB → 144 KB | 25 KB → **10 KB** (−62 %) | 26 → 27 |
| Checkout | 100 → **100** | 0.21 s → 0.22 s | 0.71 s → **0.71 s** | 3 ms → 5 ms | 0.000 → **0.000** | 0.31 s → 0.32 s | 147 KB → 148 KB | 69 KB → **27 KB** (−60 %) | 29 → 30 |
| Account dashboard | 100 → **100** | 0.21 s → 0.21 s | 0.74 s → **0.75 s** | 2 ms → 4 ms | 0.000 → **0.000** | 0.31 s → 0.35 s | 145 KB → 146 KB | 51 KB → **20 KB** (−60 %) | 32 → 34 |

### Storefront API in the Lighthouse runs (first run of each page, browser-observed)

| Page | Before | After |
|---|---|---|
| Home | 4201 ms | 699 ms |
| Shop | 3765 ms | 74 ms |
| Product | 693 ms | 57 ms |
| Category (pillows) | 711 ms | 68 ms |
| Sign in | 632 ms | 58 ms |
| Checkout | 680 ms | 89 ms |
| Account dashboard | 3811 ms | 73 ms |

### Run-to-run spread (mobile, 3 runs each)

This machine is noisy (low free memory, slow CPU); single runs differ a lot. Ranges, not just medians:

| Page | Score before | Score after | TBT before | TBT after |
|---|---|---|---|---|
| Home | 52–74 | 85–90 | 401–449 ms | 141–418 ms |
| Shop | 74–75 | 83–86 | 374–412 ms | 136–239 ms |
| Product | 77–78 | 77–85 | 365–390 ms | 206–435 ms |
| Category (pillows) | 77–82 | 86 | 339–486 ms | 139–189 ms |
| Sign in | 88–90 | 91 | 216–297 ms | 164–216 ms |
| Checkout | 85–91 | 91–92 | 208–327 ms | 119–184 ms |
| Account dashboard | 88–90 | 88–94 | 282–293 ms | 200–284 ms |

An earlier complete "after" run of nearly the same build (loader logo at normal priority) gave, on mobile:
home 90, shop 84, product 84, category 86, sign-in 92, checkout 91, account 86.

### Reading the results

- **CLS is 0.000 on every page** (home was 0.734 mobile / 0.489 desktop): first visitors no longer see
  content replaced after loading.
- **Images: −28 % to −67 % bytes** per page at the same displayed size and sharpness.
- **Storefront API: 0.6–4.2 s → ~40–90 ms** as seen by the browser (one cold-cache answer of 0.7 s on the
  first page of the run). Directly against the database a full load now takes a median **131 ms instead of
  ~400 ms** (9 requests instead of 21).
- **LCP** improved on home, shop and product (mobile −0.25 to −0.6 s; desktop −0.09 to −0.14 s). On
  category, sign-in, checkout and account it is 0.07–0.15 s higher on mobile: on a first visit those pages
  now wait for the live data (usually tens of ms) instead of rendering the bundled copy first.
- **FCP:** the page loader in `index.html` is painted early in reality (observed 0.15–0.3 s on all pages).
  Lighthouse *simulates* FCP from everything that started before that paint; when the loader's logo arrives
  just after the JavaScript starts, the simulation counts the script too (category: 1.81 s simulated in
  this run, 0.77 s in a separate test of the same build).
- **TBT** went down on most pages; where it didn't (product median) the ranges overlap with the baseline.
  The earlier loader paint also moves the start of the TBT window earlier, so more of the same start-up
  script is counted.

### Against the targets

| Target | Result |
|---|---|
| Desktop score 95+ | **Met on all 7 pages** (99–100; home was 79) |
| Mobile score 90+ | Met: sign-in, checkout, account (91). Not met: home 87, category 86, shop 83, product 78 |
| CLS ≤ 0.1 | **Met on all pages, mobile and desktop** (0.000; sign-in desktop 0.034 as before) |
| LCP ≤ 2.5 s | Met on desktop (0.68–0.93 s). Not met on mobile (3.0–4.0 s simulated on this host) |
| TBT ≤ 200 ms (mobile) | Met: category, sign-in, checkout. Not met: home, shop, product, account (227–416 ms, noisy) |
| INP ≤ 200 ms | Not measurable in the lab (no field data); TBT is the proxy |

What remains on mobile is mostly the framework JavaScript (react-dom, react-router: ~100 KB of the 140 KB
gzipped) being evaluated under a 4× slowdown of an already slow CPU on simulated slow 4G. Removing that
would need a framework change or server rendering, which were out of scope.

## Tests run (after the changes)

| Suite | Result |
|---|---|
| Backend unit + HTTP tests | 59 / 59 |
| Backend live tests (real database, read-only) | 10 / 10 |
| Frontend unit tests | 64 / 64 |
| ESLint | clean |
| Production build | OK |
| Loading behaviour (hero preload = shown file, one storefront request, deferred slides/hover photos, returning visit instant, slow-API fallback, route preload, image widths) | 22 / 22 |
| Storefront + accounts against the real backend | 30 / 30 |
| Customer journey (account endpoints simulated) | 43 / 43 |
| Admin incl. Store Attributes, product editor, filters (API simulated) | 43 / 43 |
| Visual comparison before/after, 8 pages × desktop + mobile | identical page sizes; differences only in image resampling and sub-pixel text anti-aliasing |

No real orders were created and no production data was changed.

## Remaining issues and trade-offs

- **First visits show the loader until live data arrives** (usually tens of ms from cache; at most 2.5 s).
  On pages whose main content is text (sign-in, checkout, account) this costs ~0.1 s of simulated LCP
  compared with rendering the bundled copy immediately — the price of never showing outdated content.
- **TBT accounting:** the loader paints earlier, so Lighthouse counts more of the (unchanged) start-up script
  as "blocking". Real main-thread work went down (one render instead of two).
- **Full-page screenshot tools** that capture without scrolling may show the lower homepage sections blank
  (`content-visibility`); real scrolling, printing and search engines render them normally.
- **Mobile lab targets** (90+, LCP ≤ 2.5 s) are not reached on this host for most pages: what remains is
  framework JavaScript evaluation under 4× slowdown of an already slow CPU and simulated slow 4G.
- Product pages with colour-specific photos (16 of 21) don't get the early image preload: which colour is
  shown first depends on availability rules that would have to be duplicated.

## Skipped on purpose

- **AVIF**: extra encoder and decode cost for a modest gain over WebP at equal quality.
- **Removing or replacing react-router / react-dom**, server-side rendering or prerendering: framework
  changes are out of scope.
- **Splitting the shared store / seed data**: risky refactor of the data layer for a few KB.
- **Keep-alive tuning for Supabase connections**: needs an extra dependency (`undici`); the stale-while-
  refreshing cache removes the user-facing wait instead.

## Recommendations needing infrastructure (not done)

- Hosting: `Cache-Control: public, max-age=31536000, immutable` for `/assets/*` (hashed names) and
  `/images/*` (stable per file, or use versioned names when replacing photos), `no-cache` for `index.html`;
  Brotli/gzip and HTTP/2 or HTTP/3 on the static host / CDN.
- Run the API close to the Supabase region; with several API instances, use a shared cache or lower
  `STOREFRONT_STALE_SECONDS` (each instance clears only its own cache on Admin changes).
- Collect field Core Web Vitals (e.g. the `web-vitals` library or CrUX once public) to measure INP.
- Optional DB change (needs approval): a read-only `storefront_snapshot()` function would return the whole
  catalog in one request (~1 round trip instead of 9).
