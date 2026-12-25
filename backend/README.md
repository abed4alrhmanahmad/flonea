# FLONEA API (backend)

Express API between the React storefront/Admin (`../frontend`) and the FLONEA Supabase database
(`../supabase`). Every endpoint exists because a feature of the current website needs it — see
[`../docs/BACKEND_INTEGRATION.md`](../docs/BACKEND_INTEGRATION.md) for the feature → endpoint → table map.

```
browser ──/api──▶ Express ──▶ Supabase (Postgres + Auth)
                   │  public reads ........ publishable key, RLS: active catalog only
                   │  quote_order ......... publishable key (read-only function)
                   │  place_order, newsletter  secret key (server only)
                   └  Admin .............. the admin's own JWT → RLS + private.is_admin()
```

The browser never receives a Supabase key. The database stays the authority: prices, set discounts,
stock and totals are computed by `quote_order` / `place_order`, and Admin writes run as the signed-in
admin so the existing RLS policies check every statement.

## Requirements

Node.js 22.12 or newer. The database schema in `../supabase/migrations` (already applied to the project).

## Setup

```bash
cd backend
npm install
cp .env.example .env        # then fill it in (see below)
npm run dev                 # http://127.0.0.1:4000/api — restarts on code changes
```

In another terminal run the frontend (`cd frontend && npm run dev`); Vite forwards `/api` to the
backend, so open the URL Vite prints (e.g. http://127.0.0.1:5173).

| Variable | Required | What it is |
|---|---|---|
| `SUPABASE_URL` | yes | `https://your-project-ref.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | yes | Publishable (anon) key — Supabase Dashboard → Project Settings → API Keys. Public data only. |
| `SUPABASE_SECRET_KEY` | for ordering | Secret (service_role) key. **Server only.** Without it the site, Admin and price checks work, but placing orders and newsletter sign-ups answer "not available right now". |
| `PORT` | no | Default 4000 |
| `HOST` | no | Default `127.0.0.1`, or `0.0.0.0` when `NODE_ENV=production` |
| `NODE_ENV` | no | `production` on a server |
| `ALLOWED_ORIGINS` | in production | Comma-separated storefront origins allowed to call the API cross-origin, e.g. `https://flonea.com,https://www.flonea.com`. Not needed in development (Vite proxy). |
| `PUBLIC_SITE_URL` | in production | The storefront's public origin, e.g. `https://flonea.com`. Links in account e-mails (confirm email, reset password, confirm new email) return there; it must also be listed in Supabase → Authentication → URL Configuration → Redirect URLs. In development the Vite origins are used. |
| `TRUST_PROXY` | behind a proxy | Number of proxies in front of the API, so rate limits count each visitor's own IP. Render: `3` (measured on the live service; with a lower number all visitors share one limit). Forged `X-Forwarded-For` values are ignored |
| `STOREFRONT_CACHE_SECONDS` | no | Public catalog cache, default 15. Admin changes, new orders and cancellations clear it immediately. |
| `STOREFRONT_STALE_SECONDS` | no | After the cache time, the previous copy is still served instantly for this long (default 60) while a fresh one loads in the background, so visitors don't wait for the database. Only changes made outside the API (e.g. in the SQL editor) can appear up to cache + stale seconds late. `0` turns it off. |

The server refuses to start with a missing URL/key, and refuses a **secret** key placed in the
publishable-key variable (that would give every visitor full database access).

**Never** put the secret key in the frontend, in a `VITE_*` variable, in git or in a chat/log.

## Scripts

| Script | |
|---|---|
| `npm run dev` | Start with auto-restart |
| `npm start` | Start |
| `npm test` | Unit + HTTP tests (no network, no database) |
| `npm run storage:setup` | Creates the `site-images` Storage bucket for Admin image uploads (safe to run again) |
| `npm run storage:setup-videos -- --project <ref>` | Creates the `site-videos` Storage bucket for the homepage hero video. Refuses to run unless `<ref>` matches the project in `SUPABASE_URL`; `--dry-run` only prints the plan; does nothing if the bucket exists |
| `npm run test:live` | Read-only tests against the real project (needs `.env`) — see below |
| `LIVE_WRITE_TESTS=1 npm run test:live` | Also runs `test/live/customer-journey.test.js`: two confirmed test customers (Auth admin API, no e-mail), one real Cash on Delivery order, My Orders, another customer's access, a status change, profile, password, logout — then removes everything it created. Needs `SUPABASE_SECRET_KEY`. |

## The first administrator

There are no admin accounts yet, and none can be created through the API (by design: `admin_users` has
no write policy for API users). Create the first one manually:

1. Supabase Dashboard → **Authentication → Users → Add user → Create new user**. Enter the admin's email
   and a strong password, and tick **Auto Confirm User**.
2. Copy the new user's **UID** from the users list.
3. Supabase Dashboard → **SQL Editor**:
   ```sql
   insert into public.admin_users (user_id, display_name)
   values ('<UID>', 'Your Name');
   ```
4. Open the storefront's `/admin`, sign in with that email and password.

To remove an admin: `delete from public.admin_users where user_id = '<UID>';` (their next request is refused).

Public sign-ups must stay **on** (Authentication → Sign In / Providers): customers create their accounts
on the storefront. That never grants Admin access — Admin rights come only from `admin_users`.

## API

All responses are JSON. Errors: `{ "error": { "code", "message", "line"?, "fields"? } }` — `message` is
safe to show to people; database internals are never returned.

### Storefront (no sign-in)

| Method & path | Purpose |
|---|---|
| `GET /api/health` | `{ status, checkoutEnabled }` |
| `GET /api/storefront` | Everything the storefront renders: `products` (active, in catalog order), `collections` (enabled), `content` (5 sections), `settings` (enabled delivery methods), `setBuilder`, `paymentMethods` (enabled). Same shapes as `frontend/src/store`. |
| `POST /api/checkout/quote` | `{ lines, shippingMethodId? }` → validated items, set savings, shipping and totals from `quote_order`. Lines carry identifiers only. |
| `POST /api/orders` | **Signed-in customer only** (`Authorization: Bearer <customer access token>`, otherwise `401 auth_required`; the order's owner is the verified session's user). `{ checkoutToken (uuid), customer, shippingAddress, shippingMethodId, paymentMethodId?, notes?, expectedTotal, lines }` → `201 { order }` from `place_order` (service role). A repeated `checkoutToken` returns the same order (`200`, `duplicate: true`); a changed total answers `422 price_changed`. |
| `POST /api/newsletter` | `{ email }` → `201`. Already-subscribed addresses get the same answer. |

Checkout errors keep the database's code, a customer-friendly message and the cart line, e.g.
`{ "code": "insufficient_stock", "message": "Only 2 of … left in this option.", "line": 1 }`.

### Customer accounts (Supabase Auth — separate from the Admin)

| Method & path | Purpose |
| --- | --- |
| `POST /api/account/register` | `{ fullName, email, password, redirectTo? }` → `201 { confirmationRequired, email }` (a confirmation e-mail was sent) or `{ session }` when confirmation is off. Existing address → `409 email_taken`. |
| `POST /api/account/session` | `{ email, password }` → `{ session: { accessToken, refreshToken, expiresAt, user } }`; unconfirmed → `403 email_not_confirmed` |
| `POST /api/account/session/refresh` · `DELETE /api/account/session` | Refresh · sign out (revokes the session) |
| `POST /api/account/password/forgot` | `{ email, redirectTo? }` → `202` (same answer whether or not the account exists) |
| `POST /api/account/password/reset` | `{ password }` with the recovery token from the e-mail link as bearer |
| `GET /api/account/me` · `PUT /api/account/profile` | Profile (name, phone, delivery address — stored in the user's Auth metadata) |
| `PUT /api/account/email` · `PUT /api/account/password` | Change e-mail (confirmation link) · change password (`currentPassword` is checked) |
| `GET /api/account/orders` · `GET /api/account/orders/:id` | The customer's own orders (RLS `customer_id = auth.uid()`); someone else's order is `404` |

`redirectTo` is only used when its origin is in `ALLOWED_ORIGINS` / `PUBLIC_SITE_URL` and its path is
`/login`, `/reset-password` or `/account/settings`; otherwise Supabase's Site URL is used.

### Admin session (Supabase Auth)

| Method & path | Purpose |
|---|---|
| `POST /api/admin/session` | `{ email, password }` → `{ session: { accessToken, refreshToken, expiresAt, user } }`. Wrong credentials → `401 invalid_credentials`; a valid account that is not in `admin_users` → `403 not_admin` (its new session is revoked at once). |
| `POST /api/admin/session/refresh` | `{ refreshToken }` → new session |
| `GET /api/admin/session` | Current admin (Bearer token) |
| `DELETE /api/admin/session` | Signs out (revokes the session's refresh token) |

### Admin account (the signed-in admin's own email and password; Admin → Settings)

Same `Authorization: Bearer <accessToken>` and `admin_users` check as every Admin route. Both changes
re-check the current password with Supabase Auth first (wrong → `400 wrong_password`); at most 10
attempts per 15 minutes per IP (`429`). Admin rights follow the user id (`admin_users.user_id`), so
they stay when the email changes.

| Method & path | Purpose |
|---|---|
| `GET /api/admin/account` | `{ account: { email, pendingEmail } }`, read fresh from Supabase Auth |
| `PUT /api/admin/account/email` | `{ email, confirmEmail, currentPassword, redirectTo? }` → `{ account, confirmationRequired }`. With email confirmation off in Supabase the change applies at once; with it on, Supabase emails confirmation links and `pendingEmail` is set until they are opened. `redirectTo` is used only when it is an allowed origin + `/admin/settings` (Supabase must also list it under Redirect URLs). An address in use → `409 email_taken`. |
| `PUT /api/admin/account/password` | `{ currentPassword, newPassword, confirmPassword }` → `{ session }`. New password: 12–72 characters (at most 72 bytes) with upper- and lowercase letters, a number and a symbol, different from the current one. Supabase then signs out every other session of this admin, including the one that made the request; the response carries the browser's new session. |

### Admin (header `Authorization: Bearer <accessToken>` on every request)

The token is checked with Supabase Auth on every request (valid, not expired, session not signed out)
and the user must be in `admin_users`; otherwise `401` / `403`.

| Method & path | Purpose |
|---|---|
| `GET /api/admin/store` | All products (any status), all collections, content, settings (all delivery methods), Build a Set |
| `GET /api/admin/orders` | Latest 500 orders with lines, set contents and status history |
| `GET /api/admin/activity` | Latest 200 activity entries |
| `POST /api/admin/products` | Create `{ product, collectionIds, message? }` |
| `PUT /api/admin/products/:id` | Save `{ product, base: { variantSettings }, collectionIds?, message? }` — only variant settings changed since `base` are written, so stock reserved by orders meanwhile is kept |
| `PATCH /api/admin/products/:id` | Status / Featured / New / Best seller / Build a Set eligibility `{ patch, message? }` |
| `DELETE /api/admin/products/:id` | Delete (refused while the product is in a ready-made set) |
| `PATCH /api/admin/products/:id/variant` | One variant's stock / availability `{ selection, stock?, available? }` |
| `POST /api/admin/collections`, `PUT /api/admin/collections/:id`, `DELETE /api/admin/collections/:id` | Collections and their ordered products (core collections can't be renamed or deleted) |
| `PUT /api/admin/content/:section` | `announcement`, `navigation`, `home`, `footer` or `about` |
| `PUT /api/admin/settings` | Store settings and delivery methods |
| `PUT /api/admin/set-builder` | Build a Set step hints and pillow limit (one duvet per set is fixed) |
| `POST /api/admin/orders/:id/status` | `{ status, note? }` via `update_order_status` (cancelling returns stock; cancelled orders can't be reopened) |
| `DELETE /api/admin/orders/:id` | Delete a **cancelled** order |
| `DELETE /api/admin/activity` | Clear the activity history |

Every Admin change records an activity entry (`admin_activity`, attributed to the signed-in admin).

## Security

- Keys: publishable key for public reads and the read-only quote; secret key only for `place_order`
  and newsletter inserts; Admin requests use the admin's JWT, never the secret key.
- Request validation (zod) mirrors the database constraints; unknown fields are dropped; prices sent by
  a browser are ignored.
- Rate limits per IP (in memory, one instance): API 600 / 5 min, price checks 60 / min, orders 10 /
  10 min, newsletter 5 / 10 min, sign-in 10 / 15 min, refresh 60 / 15 min, Admin email/password
  changes 10 / 15 min.
- `helmet` security headers, CORS restricted to `ALLOWED_ORIGINS`, JSON bodies up to 512 KB,
  `Cache-Control: no-store` on Admin and checkout responses.
- Logs: one line per request (method, path, status, time). Bodies, tokens, keys and customer details
  are never logged.

## Tests

- `npm test` — config validation, error translation (no database internals leak), DB ⇄ frontend
  mappers, the 3-way stock merge, request validators (all 18 real products, settings and content must
  pass), auth/checkout/newsletter services, and the full HTTP stack (routing, admin guard, CORS,
  headers, rate limits, error format) with fake services.
- `npm run test:live` — the real app against the real project, **read-only**: the storefront data is
  compared field by field with the website's own catalog, every in-stock variant (sets included) is
  priced by `quote_order` and compared with the website's pricing engine, invalid carts are refused, and
  Admin access without valid credentials is refused. No orders, sign-ups, users or admins are created.
- Order placement against the database is covered by `../supabase/tests/rollback_suite.sql` (run it in
  the SQL Editor; it rolls back).

## Notes

- Product saves write several tables through PostgREST. Input is validated first and the writes are
  ordered so a failure leaves a consistent product; a failed *new* product is removed again. A single
  database function (`admin_save_product`) would make saves fully atomic — it needs your approval.
- The catalog order is creation order; the 18 original products share one creation time, so their
  original order is listed in `src/mappers/catalog.js`. A `products.sort_order` column would replace it
  (needs your approval).
- No e-mails are sent (no e-mail provider is configured).

## Admin image uploads

Admins add images in two ways: **upload from device** or **paste an image URL**. Uploads go through the API
(never from the browser to Supabase), so the secret key stays on the server.

| Method & path | Purpose |
| --- | --- |
| `POST /api/admin/uploads` | The raw image file is the request body (`Content-Type: image/*`), up to **50 MB**. Answers `201 { image: { url, path, type, bytes, width, height, variants } }`. The saved reference is `url`. |
| `DELETE /api/admin/uploads` | `{ url }` → removes that uploaded image and its copies. Only paths under `uploads/` in the bucket can be removed. |

What the server does with an upload:

1. Streams the body to a temporary file (never into memory) and stops as soon as it passes 50 MB (`413`).
2. Reads the **real** type from the file's first bytes — the file name and `Content-Type` are never trusted.
   JPG, PNG, WebP, GIF and AVIF are accepted; HEIC gets its own explanation (`415`).
3. Stores, under `uploads/<year>/<month>/<uuid>/` in the public `site-images` bucket:
   `original.<ext>` (the file exactly as uploaded) and `<width>w.webp` copies at 360, 540, 700, 1100 and
   1600 px — never wider than the original, orientation applied, camera metadata (e.g. GPS) removed.
   Animated GIFs are kept as uploaded. Nothing is ever overwritten; a failed upload is cleaned up and
   leaves the previously saved image untouched.
4. Returns the public URL of the largest copy. The storefront builds a `srcset` from it (see
   `uploadedSrcSet` in `frontend/src/data/images.js`), so phones download a small file.

**Bucket:** `site-images`, created by `npm run storage:setup` — public to read (the storefront shows the
images), 50 MB per file, image types only. Only this API writes to it, with the secret key, so it needs no
Storage policies; the publishable key cannot upload. Images referenced by URL are not copied: only their
address is saved, exactly as before.

## Homepage hero video (Hero Display Mode)

Admin → Content → Hero holds the whole hero: **Hero Display Mode** (Image Slideshow or Video Hero), the
video, and the slides. It is stored in `site_content` (section `home`) as `hero.mode` and `hero.video` next
to the existing `hero.slides` — no migration. Missing or unknown `mode` means `slideshow`, so existing
installations are unchanged until an Admin chooses Video Hero and saves.

| Endpoint | What it does |
| --- | --- |
| `POST /api/admin/uploads/video` | The raw video file is the request body (`Content-Type: video/mp4` or `video/webm`), up to **50 MB**, Admin session required. The type is read from the file's bytes (MP4 `ftyp` brands, WebM); QuickTime `.mov` and anything else is refused with 415, over 50 MB with 413. Stores `uploads/<year>/<month>/<uuid>/video.<ext>` in the public `site-videos` bucket (never overwritten; a failed upload is removed) and answers `201 { video: { url, path, type, bytes, sha256 } }`. |

`PUT /api/admin/content/home` checks the hero: `mode` must be `slideshow` or `video`, Video Hero needs a
video, and `hero.video.src` must be the address of a video uploaded to this project's `site-videos` bucket
(400 `invalid_hero_video` otherwise). Replacing or removing the video only changes the saved address; the
files stay in the bucket, so nothing is lost. There is no API to delete videos.

**Bucket:** `site-videos`, created by `npm run storage:setup-videos -- --project <ref>` — public to read
(the homepage plays the video), 50 MB per file, `video/mp4` and `video/webm` only, no Storage policies (only
this API writes to it, with the secret key).

