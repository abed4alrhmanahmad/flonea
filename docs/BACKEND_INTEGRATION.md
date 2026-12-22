# FLONEA — Backend integration: feature inventory, database map and plan

Source of truth: the running website (inspected 2026-11-15 in headless Chrome at desktop 1280×800 and
mobile 390×844, every route in `frontend/src/App.jsx` and `frontend/src/admin/AdminApp.jsx`, plus scripted
customer and admin journeys). Database: Supabase project `your-project-ref` (10 migrations, verified).

## 1. What the inspection found

* 21 storefront routes and 12 admin routes render with no console errors, no failed requests, no
  broken images and no horizontal overflow on mobile.
* Everything the site shows comes from one client-side store (`frontend/src/store/store.js`) seeded from
  `src/data/*` and saved in **localStorage** (`flonea.store.v1`, demo orders `flonea.orders.v1`, activity
  `flonea.adminActivity.v1`). The Admin uses a **demo login** with credentials in the JS bundle.
* Checkout is simulated ("Place Demo Order"), the newsletter form stores nothing, the Account page shows
  the last demo order from this browser.
* Journeys verified on the original site: Bamboo / King / qty 2 → $218.00; Signature Bedding Set →
  $106.20 (10 % saving); Build a Set (Mulberry Silk Pillowcase + Signature Duvet Cover) → $148.00 (no
  saving); cart totals and free shipping; checkout validation (6 errors, invalid email); Standard / Express /
  Studio Pick-up (demo) delivery; search "linen" (6 results); sort; wishlist; newsletter validation; admin
  guard, wrong-password error, stock edit, demo order list.

## 2. Feature inventory → backend → database

Legend for "Today": **LS** = localStorage store seeded from bundled data, **Static** = bundled code/content,
**Demo** = simulated. "Test" says how the integrated feature is verified.

### Storefront

| # | Page / component | What the user can do | Today | Data | Backend operation | Tables / functions | Test |
|---|---|---|---|---|---|---|---|
| 1 | Announcement bar | Read rotating messages, prev/next, follow links | LS | `content.announcement` | `GET /api/storefront` | `site_content` | live API test + browser |
| 2 | Header, mobile menu, Build a Set link | Navigate | LS | `content.navigation` | `GET /api/storefront` | `site_content` | browser |
| 3 | Search dialog | Search products by text | LS (client search) | catalog | none (client search over loaded catalog) | products | browser journey |
| 4 | Homepage: hero slider, category cards, Popular tabs (Best Sellers / New / Featured + manual order), materials, Shop by Color, builder promo, story, testimonials, newsletter | Browse, switch tabs/slides, follow links | LS | `content.home`, product flags | `GET /api/storefront` | `site_content`, `products` | live API equality test + browser |
| 5 | Shop / collection listing, filters, sort, grid toggle | Filter (category, size, material, colour, price), sort, open products | LS (client) | catalog, collections | `GET /api/storefront` (filtering stays client-side) | `products`, options, `collections`, `collection_products` | browser journey |
| 6 | Product page: gallery, option pills/swatches, restrictions, availability, low-stock label, quantity, Add to Cart, wishlist, tabs, related products | Choose variant, add to cart | LS | product, variants, `settings.inventory` | `GET /api/storefront` | products + materials/colors/sizes/variant settings/restrictions/related | live API test + browser journey |
| 7 | Quick Add dialog | Add from a card | LS | product | same as 6 | same | browser |
| 8 | Ready-made sets (Full Set) | Buy a set at its saving | LS | bundle contents + discount | storefront data; price checked by `quote_order` | `bundle_components`, `products.bundle_discount_percent` | quote test (live) |
| 9 | Build a Set | Pick pillow product + duvet cover, add as one line, reset, mode toggle | LS | `setBuilder` roles, `setEligible` | storefront data; price checked by `quote_order` | `set_builder_roles`, `products.set_eligible`, `categories.set_role` | quote test + browser journey |
| 10 | Cart | Change quantity, remove, unavailable items, totals, free-shipping progress | LS cart (stays local) | cart lines (ids only) | none until checkout (lines re-priced client-side for display) | — | browser journey |
| 11 | Checkout: details, validation, countries, delivery methods, payment, review, place order, confirmation | Place a guest order | **Demo** | settings, shipping, cart | `POST /api/checkout/quote` (review totals), `POST /api/orders` (backend → `place_order`, service role) | `quote_order`, `place_order`, `orders*`, `payment_methods`, `shipping_methods` | backend tests (mocked RPC) + live quote/validation; real order placement **not run** (see §5) |
| 12 | Wishlist | Save / remove | LS (stays local, no accounts) | product ids | none | — | browser journey |
| 13 | Account page | See cart/wishlist counts, last order | LS / Demo | last order in this browser | none (last order summary kept locally after a real order) | — | browser |
| 14 | About page | Read | LS | `content.about` | `GET /api/storefront` | `site_content` | live API equality test |
| 15 | Help pages (FAQ, Shipping & Returns, Care, Contact, Privacy, Terms) | Read | Static + generated from settings | `HELP_PAGES`, shipping methods, contact | storefront settings | `store_settings`, `shipping_methods` | browser |
| 16 | Footer: columns, contact, social links | Navigate | LS | `content.footer`, settings | `GET /api/storefront` | `site_content`, `store_settings` | browser |
| 17 | Newsletter forms (home, footer) | Subscribe | **Demo** (nothing stored) | e-mail | `POST /api/newsletter` (service role) | `newsletter_subscribers` | backend tests (mocked); live: validation only (no real address stored) |
| 18 | Logo, page titles, currency display | — | LS | `settings.storeName/logoUrl/currency` | `GET /api/storefront` | `store_settings` | live API test |
| 19 | 404 page | — | Static | — | none | — | browser |

### Admin

| # | Page | What the admin can do | Today | Backend operation | Tables / functions | Test |
|---|---|---|---|---|---|---|
| 20 | Login, session, sign out, route guard | Sign in / out | **Demo** credentials in bundle | `POST /api/admin/session`, `POST /api/admin/session/refresh`, `GET /api/admin/session`, `DELETE /api/admin/session` | Supabase Auth + `admin_users` | backend tests (mocked Auth) + live: wrong credentials rejected, protected routes 401 |
| 21 | Layout (nav, user menu) | Navigate | Demo badge | — | — | browser |
| 22 | Dashboard | Stats, stock health, recent products / activity | LS | `GET /api/admin/store` (+ orders, activity) | all catalog tables, `orders`, `admin_activity` | backend tests |
| 23 | Products list | Search, filter, sort, status, Featured/New/Best seller flags, duplicate, delete, preview | LS | `PATCH /api/admin/products/:id`, `POST /api/admin/products`, `DELETE /api/admin/products/:id` | products + children | backend tests (mocked DB) |
| 24 | Product editor | Everything about a product: options, restriction rules, variant matrix (offered / price / stock), images & colour images (library keys or URLs), specs, care, related, collections, set contents & discount | LS | `POST/PUT /api/admin/products[/:id]` | products, materials, colors, sizes, variant settings, restrictions, bundle components, related, collection products | backend tests |
| 25 | Collections | Add / edit (title, slug, subtitle, banner, enabled, listed, ordered products), delete non-core | LS | `POST/PUT/DELETE /api/admin/collections[/:id]` | `collections`, `collection_products`, `site_content.home` | backend tests |
| 26 | Inventory | Stock per variant, offered on/off, product available on/off, low-stock threshold | LS | `PATCH /api/admin/products/:id/variant`, `PATCH /api/admin/products/:id`, `PUT /api/admin/settings` | `product_variant_settings`, `products`, `store_settings` | backend tests |
| 27 | Orders | List, search/filter, details, status change + note, cancel, delete | LS demo orders + sample orders | `GET /api/admin/orders`, `POST /api/admin/orders/:id/status`, `DELETE /api/admin/orders/:id` | `orders*`, `update_order_status` | backend tests |
| 28 | Build a Set settings | Step hints, pillow limit, eligible products | LS | `PUT /api/admin/set-builder`, `PATCH /api/admin/products/:id` | `set_builder_roles`, `products.set_eligible` | backend tests |
| 29 | Content | Announcement, hero, Featured/New/Best Sellers, homepage sections, navigation, footer, About; restore tab defaults | LS | `PUT /api/admin/content/:section`, `PATCH /api/admin/products/:id` (flags) | `site_content`, `products` | backend tests |
| 30 | Settings | The signed-in admin's own sign-in email and password (current password re-checked); identity, contact, social, currency, delivery methods & free-shipping threshold, low-stock threshold, checkout countries, storefront visibility, JSON export, restore defaults, clear activity | LS (sign-in details: new) | `GET /api/admin/account`, `PUT /api/admin/account/email`, `PUT /api/admin/account/password`, `PUT /api/admin/settings`, `PUT /api/admin/content/:section`, `DELETE /api/admin/activity` | Supabase Auth (the admin's own user), `store_settings`, `shipping_methods`, `site_content`, `admin_activity` | backend tests + frontend tests + live: account routes refuse missing and forged sessions |
| 31 | Activity | Search, filter, clear | LS | `GET /api/admin/activity`, `DELETE /api/admin/activity` (entries written server-side by every admin change) | `admin_activity` | backend tests |

All features above are **already supported by the existing database** (tables, RLS, functions). No
table, column, function, policy or bucket needs to be added for them.

## 3. Mismatches (reported, not invented)

| Mismatch | Website | Database | Decision |
|---|---|---|---|
| Product order | Catalog order = original data order, new products appended | No order column; all 18 seeded rows share one `created_at` | Backend orders by `created_at`, then by the original catalog order for the 18 seeded ids. **Optional migration for approval:** `products.sort_order`. |
| Payment methods admin | No admin control | `payment_methods` admin-updatable | Checkout shows enabled methods (Cash on Delivery). No new admin module; enabling/disabling stays SQL-only until you decide. |
| Payment status of orders | Not shown in Admin | `orders.payment_status` (pending/paid/refunded) | Not added to the UI; reported. |
| Order e-mails | E-mail hint says "for your order confirmation" | No e-mail provider configured | No e-mails are sent; reported. |
| Newsletter subscribers in Admin | No admin page | Admin can read/delete | Not added; reported. |
| Deleting orders | Any demo order can be deleted | Only **cancelled** orders can be deleted (stock safety) | Admin shows the database rule as an error message. |
| Studio Pick-up | Enabled in bundled demo settings | Disabled in database | Database wins: not offered at checkout. |
| Sample orders, "Reset catalog / content / everything" | Demo-only localStorage tools | Would write fake orders / wipe the live catalog | Removed from the connected Admin (reported). Settings "Restore defaults" and per-tab content defaults remain (they save normally). |
| Product save atomicity | One local commit | Several tables, no save RPC | Express writes in a safe order with full validation first; a partial failure is reported to the admin. **Optional RPC for approval:** `admin_save_product(jsonb)`. |
| Concurrent stock changes | — | Orders change stock while an admin edits a product | Product saves only write variant settings the admin actually changed (3-way merge), so stock reserved by new orders is never overwritten. |

## 4. Architecture

```
React (Vite, unchanged design) ──/api──▶ Express (backend/) ──▶ Supabase
  storefront: GET /api/storefront            public reads: publishable key (RLS: active catalog only)
  checkout:   quote / orders                 orders + newsletter: service role key (server only)
  admin:      Bearer <Supabase JWT>          admin data: per-request client with the admin's JWT (RLS + is_admin())
```

* The browser never sees a Supabase key. In development Vite proxies `/api` to the backend; in production
  set `VITE_API_URL` and the backend's `ALLOWED_ORIGINS`.
* Admin login is real Supabase Auth through Express; the backend verifies the token with Supabase Auth on
  every admin request and checks `admin_users`. Admin writes run with the admin's own JWT, so the
  database's RLS policies enforce authorisation again.
* The storefront renders instantly from the last catalog it received (or the bundled data on a first
  visit) and is replaced by live data as soon as `/api/storefront` answers. Prices are always re-checked by
  the database at checkout.

## 5. Safety limits during this phase

* No migrations, no RLS/grant/function changes, no Storage buckets.
* No real orders, newsletter sign-ups, users or admins are created in the live project. Order placement is
  tested against a mocked database; the database-level order tests are `supabase/tests/rollback_suite.sql`
  (to run in the SQL editor).

## 6. Implementation (done)

| Part | Where |
|---|---|
| Express API: config, Supabase clients, Auth REST client, routes → controllers → services → data access, validators, middleware, mappers | `backend/src/` |
| Feature → endpoint reference, first-admin procedure, security notes | `backend/README.md` |
| API client, Supabase Auth provider for the Admin | `frontend/src/lib/api.js`, `frontend/src/admin/auth/apiAuthProvider.js` |
| Store loads the API (storefront + Admin), saves every Admin change through it | `frontend/src/store/store.js` |
| Real checkout (server price check, Cash on Delivery, idempotent order), newsletter, account | `frontend/src/pages/CheckoutPage.jsx`, `components/ui/NewsletterForm.jsx`, `pages/AccountPage.jsx` |
| Removed demo-only parts | demo login and its bundled credentials, sample orders, "Reset catalog / content / everything", "saved in this browser" notes |

## 7. Verification (2026-11-15)

| Check | Result |
|---|---|
| Backend unit + HTTP tests (`npm test`) | 41 / 41 passed |
| Backend live read-only tests against the project (`npm run test:live`) | 7 / 7 passed — API data identical to the website's catalog, content and settings; every in-stock variant (sets included) priced identically by the database and the website |
| Frontend unit tests (`npm test`) | 47 / 47 passed |
| Frontend lint | clean |
| Production build | built; bundle contains no Supabase key and no demo credentials |
| Browser journeys on the integrated site (headless Chrome) | same results as the original site: $218.00 variant, $106.20 Full Set, $148.00 Build a Set, cart $472.20 / $620.20, 6 checkout validation errors, server-quoted review total $638.20 |
| Full crawl, desktop + mobile, 21 storefront routes | identical headings and images to the original; no broken images, no overflow, no script errors |
| Admin in the browser with the Admin API stubbed (no admin account exists) | 27 / 27 checks: sign-in refusals, dashboard, products, editor (sends the base snapshot), inventory, orders, collections, Build a Set, content, settings, activity, sign-out and access denied afterwards |
| Production build served by `vite preview` | storefront loads `/api/storefront`, no console errors, no broken images |
| Supabase Security Advisor | 0 findings |
| Database after all tests | unchanged (same hashes as the pre-test baseline; 0 orders, 0 sign-ups, 0 users, 0 admins) |

Not executed (would write to the live database or needs your input): placing a real order, a successful
newsletter sign-up, and signing in to the Admin (no admin account exists yet).

## 8. Store Attributes (2026-11-18)

Central management of categories, sizes, colours and materials (Admin → **Store Attributes**). Products only *assign* them.

**Requires database migrations 11 and 12** (`supabase/proposals/A_store_attributes.sql`, `B_admin_save_product.sql`; dry runs in `supabase/proposals/dry_run/`, rollback in `rollback_A_B.sql`). Apply them **before** running this backend/frontend: the API reads the `attribute_*` tables and saves products through `public.admin_save_product`.

| Concern | Where it lives |
|---|---|
| Names, short labels, descriptions, dimensions (width × length + unit), HEX, active flag, display order | `categories` (+ `is_active`), `attribute_sizes`, `attribute_colors`, `attribute_materials`, `attribute_size_categories` |
| Size price, material surcharge, colour images, per-product on/off and order | `product_sizes`, `product_materials`, `product_colors` (now assignment tables, FK to the libraries) |
| Material default surcharge | `attribute_materials.default_surcharge` — only pre-fills a new assignment, never changes existing prices |

Endpoints (admin only, RLS-checked):

| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/admin/attributes/:kind` | kind = `categories` \| `sizes` \| `colors` \| `materials`; returns all attributes |
| `PUT` | `/api/admin/attributes/:kind/:id` | id never changes; activate/deactivate via `active`; category deactivation refused while active products use it |
| `DELETE` | `/api/admin/attributes/:kind/:id` | refused when used by products or past orders, and for Build a Set / Bedding Sets categories |
| `POST` | `/api/admin/attributes/:kind/reorder` | `{ ids }` → `admin_reorder_attributes` |
| `GET` | `/api/storefront`, `/api/admin/store` | now include `attributes`; product option labels are resolved from them |
| `POST`/`PUT` | `/api/admin/products[/:id]` | one call to `admin_save_product` (single transaction, same row locks as checkout, variant fields applied field by field) |
| `PATCH` | `/api/admin/products/:id/variant` | single-column upsert, so a concurrent stock reservation is never overwritten |

Frontend: `src/lib/attributes.js` holds the live attributes (`setAttributes` from the store); labels, swatches, filters, category names and Build a Set categories (`categories.set_role`) read from it. `data/catalog.js` presets are only the bundled first-paint fallback.
