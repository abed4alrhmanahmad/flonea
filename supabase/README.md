# FLONEA — Supabase database

Project ref `your-project-ref`. The schema backs the existing React storefront and Admin
(`frontend/`) and mirrors their data model (`frontend/src/store`, `frontend/src/lib`).
`migrations/` holds every migration exactly as applied, named `<version>_<name>.sql` to match
`supabase_migrations.schema_migrations`.

| Version | Migration | What it does |
| --- | --- | --- |
| 20261113203253 | harden_rls_auto_enable_grants | Security fix: only `postgres` / `service_role` may execute `public.rls_auto_enable()` |
| 20261113205322 | create_admin_users_and_security_helpers | `private` schema, `admin_users` allow-list, `private.is_admin()` |
| 20261113205711 | create_catalog | Categories, products, per-product options, variant overrides, restrictions, ready-made set contents, related products, collections, `product_variant_offers` view |
| 20261113205931 | create_store_configuration | Store settings, delivery methods, payment methods, Build a Set steps, site content |
| 20261113210154 | create_orders | Orders, lines, set components, status history, restock-on-cancel, `update_order_status()` |
| 20261113210228 | create_admin_activity_and_newsletter | Admin activity history, newsletter sign-ups |
| 20261113210448 | add_bundle_color_images | Per-colour galleries for ready-made sets |
| 20261113210857 | create_checkout_functions | `quote_order()` and `place_order()` (server-side pricing, stock, totals) |
| 20261113210915 | seed_reference_data | Categories, core collections, settings, delivery methods, Cash on Delivery, Build a Set steps |
| 20261115190313 | seed_catalog_and_site_content | The 18 storefront products (options, prices, stock overrides, restrictions, set contents, related products, galleries), collection order and the 5 `site_content` sections, generated from `frontend/src/store/seed.js` `createSeedData()`. Idempotent (`on conflict do nothing`) |
| 20261118193221 | customer_accounts | `orders.customer_id` (→ `auth.users`, on delete set null), customers read their own orders/lines (RLS), `customer_order_history()`, `place_order()` requires `customerId` (no guest checkout) |

## Who can do what

| Caller | Access |
| --- | --- |
| `anon` (publishable key, visitors) | Read active catalog, enabled collections, settings, enabled delivery/payment methods, site content. Call `quote_order`. **No access** to orders, customers, activity or newsletter data. |
| `authenticated`, not in `admin_users` (customers) | Same as anon, plus **read** their own orders, order lines and set contents (`customer_id = auth.uid()`) and their own status timeline via `customer_order_history(order_id)` (status + time; Admin notes stay hidden). No order writes: status/notes/owner changes, deletes and history inserts are refused. |
| `authenticated` **and** in `admin_users` | Manage catalog, collections, inventory, settings, content, Build a Set; read orders; change order `status` / `payment_status` only; delete cancelled orders; read/clear activity; read/remove subscribers. |
| `service_role` (backend only — never ship this key to the browser) | Everything, including `place_order` and adding newsletter subscribers. |

Every table has RLS enabled and explicit grants (independent of the project's Data API defaults).
Hiding Admin pages in React is not a security boundary — the database checks `admin_users` on every write.

**Add an admin:** create the user in Supabase Auth, then in the SQL editor:
`insert into public.admin_users (user_id, display_name) values ('<auth user id>', 'Name');`
Admins cannot grant admin rights through the API.

## Used by the API

The Express API in [`../backend`](../backend/README.md) is the only client: public reads and
`quote_order` with the publishable key, `place_order` and newsletter sign-ups with the secret key, and
every Admin action with the signed-in admin's own JWT (so the policies below apply to it).

## Checkout contract

Cart lines are sent exactly as the frontend stores them (identifiers only, never prices):

```json
{ "type": "product" | "set", "productId": "…", "selection": { "material": "…", "color": "…", "size": "…" }, "quantity": 1 }
{ "type": "custom-set", "quantity": 1, "components": [ { "role": "pillow" | "duvet", "productId": "…", "selection": { … }, "quantity": 1 } ] }
```

* `rpc('quote_order', { p_order: { lines, shippingMethodId? } })` — read-only, safe from the browser.
  Returns validated items and totals; show these on the Review step.
* `rpc('place_order', { p_order: { customerId, checkoutToken, customer, shippingAddress, shippingMethodId, paymentMethodId?, notes?, expectedTotal, lines } })`
  — **service role only** (call it from the backend). `customerId` is the signed-in customer's id taken
  by the backend from the verified session (never from the browser); without it the order is refused
  (`auth_required`). Re-prices everything, rejects the order if
  `expectedTotal` no longer matches (`price_changed`), reserves stock atomically and returns the
  order number and totals. A repeated `checkoutToken` returns the existing order.
* Errors: SQLSTATE `P0001`, `message` = code (`insufficient_stock`, `variant_unavailable`,
  `product_unavailable`, `invalid_email`, `price_changed`, …), `detail` = customer-friendly text,
  `hint` = `line N`.
* Stock is reserved when an order is placed and returned when it is cancelled
  (`update_order_status(order_id, 'cancelled', note)`). Cancelled orders cannot be reopened.

## Images

Every image value in the database (`products.images`, `product_colors.images`, `bundle_color_images`,
`categories.image_ref`, `collections.image_ref`, `site_content`) is a library key from
`frontend/src/data/images.js`, served from `frontend/public/images/<key>-{sm,md,lg}.{jpg,webp}`.
Admins can also **upload** images (Admin → any image field → Upload from device). Those go through the
API into the public Storage bucket `site-images` (`uploads/<year>/<month>/<uuid>/original.<ext>` plus
optimized `<width>w.webp` copies); what is saved in the database is the public URL of the largest copy.
The bucket is created by `cd backend && npm run storage:setup`. Only the API writes to it (secret key), so
it has no Storage policies; `anon` cannot upload. Library keys and external URLs keep working unchanged.

## Tests

`tests/customer_accounts_rls_test.sql` (customer accounts) creates two temporary customers, their orders
and a guest order, checks what each role can read and change, and always ends with
`RESULT: PASS — 0 failure(s)` (or `FAIL …`) so nothing is kept.

`tests/rollback_suite_no_orders.sql` (44 checks, never calls `place_order`) ends with
`SUITE DONE (rolled back) :: N passed, M failed :: …`.


`tests/rollback_suite.sql` exercises pricing, stock, RLS and admin rules as anon, a signed-in user,
an admin and the service role. It creates temporary products, two temporary `auth.users` rows and
test orders inside one transaction that always ends with the error
`ALL TESTS PASSED (rolled back) :: …` (or `FAIL …`), so nothing is kept; it also restores sequence
counters. Run it in the Supabase SQL editor. Run the Security and Performance advisors after any
schema change.
