# FLONEA — Frontend

Skin-friendly bedding & pillow collection. A React storefront and Admin Dashboard with a cart, wishlist, Bedding Set Builder and guest checkout (Cash on Delivery), connected to the FLONEA API (`../backend`, Express) and its Supabase database.

> The catalog, content, settings, orders and every Admin change live in the database behind the API. Only per-visitor conveniences stay in the browser's `localStorage`: cart, wishlist, the set being built, the last catalog received (for an instant first paint) and the last order number. No payment details are ever collected.

## Admin Dashboard

Start the backend and the dev server (below), then open **/admin** — you are sent to `/admin/login`. Sign in with a Supabase Auth account that is listed in the database's `admin_users` table (see `../backend/README.md` → "The first administrator"). There are no built-in credentials.

| Admin route | What it manages |
| --- | --- |
| `/admin` | Dashboard: active products, collections, low-stock / sold-out products, orders and their value, stock health, recent products and activity, quick actions |
| `/admin/products` (`/new`, `/:id`) | Search, filter, sort, add, edit, duplicate, preview, draft / archive, delete; Featured / New / Best Seller flags. The editor manages each product's **own** sizes, colours (hex + live swatch + colour images) and materials, restriction rules, and a variant matrix (offered on/off, price override, stock per variant) |
| `/admin/collections` | Collection pages: name, slug, description, banner, enabled, listed, and an explicit, ordered product list |
| `/admin/inventory` | Stock per variant (no negatives), available on/off per variant or product, low-stock threshold, stock filters |
| `/admin/orders` | Orders from the checkout: details (incl. grouped custom sets), search / filters, status changes with notes, cancel (returns stock), delete cancelled orders |
| `/admin/build-a-set` | Which Pillows & Pillowcases products and duvet covers can be chosen, step hints, pillow quantity limit, live price check |
| `/admin/content` | Announcement bar, hero slides, Featured / New Arrivals / Best Sellers (selection + order), homepage sections, Shop by Color, brand story, demo testimonials, newsletter text, header navigation, footer, About page |
| `/admin/settings` | Store name, logo URL, contact, social links, display currency, shipping methods & free-shipping threshold, low-stock threshold, checkout countries, section visibility, JSON export, restore default settings |
| `/admin/activity` | History of Admin changes (per admin) and orders placed |

**How sign-in works.** The login form sends the email and password to the API, which checks them with Supabase Auth and requires the account to be in `admin_users`. The returned session (access + refresh token, never the password) is kept in `sessionStorage`, or `localStorage` with *Remember me*, and refreshed automatically. Hiding Admin pages in React is not the security boundary: the API verifies the session with Supabase on every Admin request, and the database's RLS policies check every write again.

**How Admin changes reach the storefront.** `src/store/` holds one shared store. The storefront loads it from `GET /api/storefront`; the Admin loads everything (including drafts, orders and activity) from the Admin API after sign-in. Every Admin action is saved through the API first and only then shown as saved; customers get the change on their next page load (the API's short catalog cache is cleared by every Admin change). If the API can't be reached, the storefront keeps working from the last catalog it received, and checkout explains that ordering is unavailable.

Business rules kept by the Admin: every product owns its options (adding a colour to a duvet cover never adds it to pillows); each Pillows & Pillowcases product is one item with one price, stock level and cart line; custom sets pair one pillow product and one duvet cover with independent sizes, are priced at the sum of regular prices (no bundle discount) and go to the cart as one grouped line; carts never reserve stock — placing an order does, and cancelling it returns the stock.

## Getting started

Requires Node.js 20+.

```bash
# 1. The API (first time: npm install, and create backend/.env — see backend/README.md)
cd backend
npm run dev        # http://127.0.0.1:4000/api

# 2. The website, in a second terminal
cd frontend
npm install        # first time only
npm run dev        # then open the URL Vite prints, e.g. http://127.0.0.1:5173
```

Vite forwards every `/api` request to the backend (`vite.config.js`; set `FLONEA_API_ORIGIN` if the API runs elsewhere), so the browser only ever talks to one address. Keep both terminals running while you use the site. Press `Ctrl + C` to stop them.

**"localhost refused to connect" (ERR_CONNECTION_REFUSED)?**
1. Make sure `npm run dev` is running in a terminal opened in `frontend/` and shows `VITE … ready`.
2. Open the exact URL Vite prints under `Local:`. If port 5173 is busy, Vite picks the next free port (5174, …).
3. The dev server listens on `127.0.0.1` (see `vite.config.js`), so both `localhost` and `127.0.0.1` work.

| Script            | What it does                                                  |
| ----------------- | ------------------------------------------------------------- |
| `npm run dev`     | Start the Vite dev server                                      |
| `npm run build`   | Production build into `dist/`                                  |
| `npm run preview` | Serve the production build locally                             |
| `npm run lint`    | ESLint                                                         |
| `npm test`        | Unit tests: pricing, variants, cart, filters, validation, the shared store (API loading and Admin saves, with a fake API), Admin rules |
| `npm run images`  | Re-download product photography into `public/images`           |
| `npm run images:webp` | Generate the WebP copies the site serves (needs Python 3 + Pillow) |

## Deploying to Vercel

The website is a static Vite build; it needs the FLONEA API running somewhere (see `../backend/README.md`). Set **`VITE_API_URL`** (build-time) to the API's public origin, e.g. `https://api.flonea.example`, and add the website's origin to the API's `ALLOWED_ORIGINS`. `VITE_API_URL` is not a secret; never put Supabase keys in `VITE_*` variables.

| Vercel setting   | Value                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------- |
| Root Directory   | `frontend` (if the Git repository root is the `Flonea` folder); leave empty if the repository root is `frontend` itself |
| Framework Preset | Vite                                                                                    |
| Build Command    | `npm run build`                                                                         |
| Output Directory | `dist`                                                                                  |
| Install Command  | `npm install` (npm, because of `package-lock.json`)                                     |
| Node.js Version  | 22.x or newer (Vite 8 needs Node `^20.19` or `>=22.12`)                                  |

`vercel.json` rewrites every path that isn't a real file to `index.html`, so refreshing or deep-linking a React Router page (e.g. `/shop` or `/products/cloud-pillow`) works instead of returning a 404.

## Routes

| Path                         | Page                                             |
| ---------------------------- | ------------------------------------------------ |
| `/`                          | Homepage                                         |
| `/shop`                      | All products — search, filters, sort, pagination |
| `/collections/duvet-covers`  | Duvet covers collection                          |
| `/collections/pillows`       | Pillows & pillowcases collection                 |
| `/collections/bedding-sets`  | Ready-made bedding sets                          |
| `/products/:slug`            | Product details                                  |
| `/bedding-sets/builder`      | Bedding Set Builder (Full Set / Individual Items) |
| `/cart`                      | Cart                                             |
| `/checkout`                  | Checkout → review (server price check) → order confirmation |
| `/wishlist`                  | Wishlist                                         |
| `/about`                     | Brand story                                      |
| `/account`, `/help/:topic`   | Guest account summary, help & policy pages       |
| `/admin/*`                   | Admin Dashboard (Supabase Auth, see above)       |
| `*`                          | 404                                              |

Filters, search and sorting live in the URL (e.g. `/shop?material=linen&color=sage&sort=price-asc`), so results can be shared and survive a refresh.

## Project structure

```
src/
  data/          Factory defaults the store starts from
    catalog.js     Option presets (materials, colours, sizes), default collections & shipping, currencies
    products.js    Seed products (documented schema at the top of the file)
    setBuilder.js  Build a Set roles (limits are read from the store)
    images.js      Central image registry (swap photos here); image refs may also be URLs
    content.js     Default site copy, navigation, sample reviews, help pages
  store/         Shared store used by storefront + Admin (API loading, sanitising, saving, hooks)
  admin/         Admin app: Supabase Auth sign-in, layout, pages, editors (lazy-loaded at /admin)
  lib/           Pure logic (unit-tested in lib/logic.test.js)
    variants.js    Expands products into variants, bundle pricing, option compatibility
    pricing.js     Cart line pricing & totals (shared by cart and checkout)
    cart.js        Add / merge / update / sanitise cart lines
    filters.js     Search, filters and sorting
    validation.js  Checkout & email/phone validation
    api.js         FLONEA API client (storefront, checkout, Admin with session refresh)
  context/       Cart, Wishlist and Toast providers (localStorage-backed)
  hooks/         useVariantSelection, useProductFilters, useShopActions, …
  components/    layout/, product/, shop/, cart/, ui/
  pages/         One component per route (lazy-loaded)
  styles/        Design tokens + global and page styles (plain CSS)
```

## How the catalog works

- In the store, each product owns its `materials`, `colors` and `sizes` (with names, hex values, dimensions, size prices and material surcharges, each enabled or disabled), the combinations that are **not produced** (`unavailable` rules), per-variant settings (`variantSettings`: offered, stock, price override) and a `defaultStock`. `src/store/seed.js` converts the seed products into this model.
- `buildCatalog()` expands these into concrete `variants`, an `inventory` map and `availableMaterials`, `availableColors` and `availableSizes`; only active products with at least one variant are shown to customers.
- **Bedding sets** define `bundle.components` and `discountPercent`. Set variants exist only when every component variant exists. A set's price is the sum of its components minus the configured discount, and its stock is limited by the scarcest component.
- Pillowcases and pillows inside sets are sized from the bed size using `PILLOW_SIZE_FOR_BED`.
- The cart stores only identifiers. Prices are always recalculated from the catalog, so the product page, builder, cart and checkout always match.
- Adding the same variant again increases its quantity, capped at stock and at 10 per line. Different variants of the same product stay as separate lines.

## Images

Photography is free-licence Unsplash imagery, downloaded into `public/images/` (`<key>-sm.jpg` at 700px and `<key>-lg.jpg` at 1600px). Browsers are served WebP copies through `srcset` (`<key>-360.webp`, `<key>-540.webp`, `<key>-sm.webp` 700px, `<key>-md.webp` 1100px, `<key>-lg.webp` 1600px — the browser picks the smallest copy that is sharp for the slot's `sizes` and the screen's density), generated from the JPGs by `npm run images:webp` (`scripts/make-webp.py`, Python 3 + Pillow). Admins add images in the Admin Dashboard by **uploading from their device** (stored in Supabase Storage
through the API, with optimized WebP copies made server-side — see `../backend/README.md`) or by **pasting
an image URL**. Both are saved as a URL, so `getImage()` handles them like any other image reference; the
built-in library below is still used by the bundled catalog and keeps working.

To use real FLONEA photography in the bundled catalog, replace the two JPG files **and run `npm run images:webp`** (otherwise the old WebP copies keep being shown), or add a key to `src/data/images.js` and reference it from a product's `images` or `colorImages`.

## Brand

Logo: `src/assets/brand/flonea-logo.png`, the original file, unmodified (2172 × 724 PNG with a transparent background). The site serves lossless copies made from it by `npm run images:webp`: `flonea-logo.webp` (half size, ~25 KB) and `flonea-logo-sm.webp` (quarter size, ~9 KB, picked through `srcset` wherever its pixels are enough; display widths per place are in `components/layout/logoSizes.js`) — re-run that script if the PNG is replaced. It's rendered by `components/layout/Logo.jsx` in the header, mobile menu, footer and page loader. Size it with the `--logo-h` CSS variable (see `.logo` in `styles/layout.css`). The favicon is a separate square mark (`public/favicon.svg`), because the wide wordmark isn't legible at favicon sizes.

Palette: White `#FFFFFF`, Champagne Gold `#C9AB78`, Warm Taupe `#B8AEA4`, Soft Beige `#DDC9BA`, Forest Green `#4D644F`, Black `#000000`. They are defined in `src/styles/tokens.css`. Headings use Cormorant Garamond and body text uses Jost — the Google Fonts files, self-hosted in `public/fonts` and declared in `src/styles/fonts.css` (SIL Open Font License), so no third-party stylesheet blocks rendering.

## Loading performance

What makes pages appear quickly — keep these in mind when changing pages (details in `docs/PERFORMANCE.md`):

- **Early start** (`src/boot/earlyStart.js`, inlined into `index.html` at build): requests `/api/storefront` and preloads the page's main image while the JavaScript is still downloading. Its `sizes` must match the components (`src/lib/earlyLoad.test.js` checks this).
- **First visit**: `main.jsx` waits up to 2.5 s for the live data before rendering (the page loader in `index.html` shows meanwhile), so visitors never see the bundled catalog swapped for different live content. Returning visitors render immediately from the copy saved last time.
- **Route preloading**: `vite.config.js` (`ROUTE_MODULES`) preloads the current page's chunk and CSS. Add new lazy routes there.
- **Images**: give every `<Img>` a `sizes` that is never smaller than its real slot; secondary images (other hero slides, hover photos) wait for `useFirstViewDone()` (`src/lib/firstView.js`).

