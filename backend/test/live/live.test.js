/**
 * LIVE, READ-ONLY integration tests: the real Express app against the real Supabase project.
 * Run with `npm run test:live` (needs backend/.env). Nothing is written: catalog reads, price checks
 * (quote_order is read-only), and requests that the API or database refuse before any change.
 * No orders, newsletter sign-ups, users, customer accounts or admins are created.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../../src/config.js'
import { createApp } from '../../src/app.js'
import { createGateway } from '../../src/lib/supabase.js'
import { createAuthApi } from '../../src/lib/authApi.js'
import { createRateLimits } from '../../src/middleware/rateLimits.js'
import { createStorefrontService } from '../../src/services/storefrontService.js'
import { createCheckoutService } from '../../src/services/checkoutService.js'
import { createNewsletterService } from '../../src/services/newsletterService.js'
import { createAuthService } from '../../src/services/authService.js'
import { createAdminService } from '../../src/services/adminService.js'
import { createAccountService } from '../../src/services/accountService.js'

const configured = Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY))
const frontend = (file) => import(pathToFileURL(path.resolve(import.meta.dirname, '../../../frontend/src', file)))

let server
let base
let config
let storefront
const api = async (p, { method = 'GET', body, token } = {}) => {
  const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  return { status: res.status, body: res.status === 204 ? null : await res.json() }
}
const quote = (lines, shippingMethodId) => api('/api/checkout/quote', { method: 'POST', body: { lines, ...(shippingMethodId ? { shippingMethodId } : {}) } })

describe('live API against the FLONEA database (read-only)', { skip: !configured && 'backend/.env not configured' }, () => {
  before(async () => {
    config = loadConfig()
    const logger = { info() {}, warn() {}, error() {} }
    const gateway = createGateway(config.supabase)
    const sf = createStorefrontService({ gateway, cacheMs: 0 })
    const services = {
      storefront: sf,
      checkout: createCheckoutService({ gateway }),
      newsletter: createNewsletterService({ gateway }),
      auth: createAuthService({ authApi: createAuthApi(config.supabase), gateway }),
      account: createAccountService({ authApi: createAuthApi(config.supabase), gateway, allowedOrigins: config.allowedOrigins }),
      admin: createAdminService({ storefront: sf, logger }),
    }
    const app = createApp({ config, services, logger, rateLimits: createRateLimits({ disabled: true }) })
    server = app.listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    storefront = (await api('/api/storefront')).body
  })
  after(() => server?.close())

  test('the storefront data is exactly the website’s catalog, content and settings', async () => {
    const { createSeedData } = await frontend('store/seed.js')
    const seed = createSeedData()
    // The 18 original products are all there, in their original catalog order. Products created in the
    // Admin since then (the live store has more) are allowed; they come after them.
    const liveIds = storefront.products.map((p) => p.id)
    assert.ok(storefront.products.length >= seed.products.length, `at least ${seed.products.length} products`)
    assert.deepEqual(liveIds.slice(0, seed.products.length), seed.products.map((p) => p.id), 'original catalog order')
    // Original products nobody has edited since seeding are exactly as on the website.
    for (const product of seed.products) {
      const live = storefront.products.find((p) => p.id === product.id)
      // Stock levels are live data (orders reserve stock, cancellations return it): compared without them.
      const withoutStock = (p) => ({ ...p, variantSettings: Object.fromEntries(Object.entries(p.variantSettings ?? {}).map(([k, { stock: _stock, ...rest }]) => [k, rest]).filter(([, v]) => Object.keys(v).length)) })
      if (live.updatedAt === null) assert.ok(isDeepStrictEqual(withoutStock(product), withoutStock(live)), `product ${product.id}`)
    }
    // Collections are edited in the Admin: the original ones exist and list only real, visible products.
    const visible = new Set(liveIds)
    for (const c of seed.collections) {
      const live = storefront.collections.find((x) => x.id === c.id)
      assert.ok(live, `collection ${c.id}`)
      assert.ok(live.productIds.every((id) => visible.has(id)), `collection ${c.id} lists only visible products`)
    }
    // Site content is edited in the Admin: every section is served.
    for (const section of Object.keys(seed.content)) assert.ok(storefront.content[section], `content section ${section}`)
    assert.ok(isDeepStrictEqual(seed.setBuilder, storefront.setBuilder), 'Build a Set settings')
    // Settings: the database is authoritative — Studio Pick-up is switched off, so visitors don't get it.
    const { shipping, ...rest } = seed.settings
    const { shipping: liveShipping, ...liveRest } = storefront.settings
    // Settings are edited in the Admin: the same settings exist (values are the store's own).
    assert.deepEqual(Object.keys(liveRest).sort(), Object.keys(rest).sort(), 'store settings')
    assert.deepEqual(liveShipping.methods.map((m) => m.id), ['standard', 'express'])
    assert.deepEqual(storefront.paymentMethods.map((m) => m.id), ['cash_on_delivery'])
  })

  test('Store Attributes come from the database, and every product option and category refers to one', async () => {
    const { attributes } = storefront
    assert.ok(attributes, 'the storefront payload includes attributes (migrations 11–12 applied)')
    for (const kind of ['categories', 'sizes', 'colors', 'materials']) assert.ok(attributes[kind].length > 0, kind)
    const ids = (kind) => new Set(attributes[kind].map((a) => a.id))
    const [categories, sizes, colors, materials] = ['categories', 'sizes', 'colors', 'materials'].map(ids)
    for (const p of storefront.products) {
      assert.ok(categories.has(p.category), `${p.id} category`)
      for (const s of p.sizes) assert.ok(sizes.has(s.id), `${p.id} size ${s.id}`)
      for (const c of p.colors) assert.ok(colors.has(c.id), `${p.id} colour ${c.id}`)
      for (const m of p.materials) assert.ok(materials.has(m.id), `${p.id} material ${m.id}`)
    }
    const sage = attributes.colors.find((c) => c.id === 'sage')
    assert.ok(storefront.products.filter((p) => p.colors.some((c) => c.id === 'sage')).every((p) => p.colors.find((c) => c.id === 'sage').hex === sage.hex), 'product swatches = the shared colour')
  })

  test('every image the storefront references is a library key or a site/https URL (no broken references)', async () => {
    const { isImageRef } = await frontend('data/images.js')
    const refs = new Set()
    for (const p of storefront.products) {
      p.images.forEach((r) => refs.add(r))
      Object.values(p.colorImages).flat().forEach((r) => refs.add(r))
    }
    for (const c of storefront.collections) if (c.image) refs.add(c.image)
    const visit = (v) => (Array.isArray(v) ? v.forEach(visit) : v && typeof v === 'object' ? Object.entries(v).forEach(([k, x]) => (/^image$|Image$/.test(k) && typeof x === 'string' && x ? refs.add(x) : visit(x))) : null)
    visit(storefront.content)
    assert.ok(refs.size >= 30)
    for (const ref of refs) assert.ok(isImageRef(ref), ref)
  })

  test('the customer journey cart is priced exactly as on the website (Full Set 10 %, custom set without discount)', async () => {
    const lines = [
      { type: 'product', productId: 'signature-duvet-cover', selection: { material: 'bamboo', color: 'white', size: 'king' }, quantity: 2 },
      { type: 'set', productId: 'signature-bedding-set', selection: { material: 'organic-cotton', color: 'white', size: 'queen' }, quantity: 1 },
      {
        type: 'custom-set',
        quantity: 1,
        components: [
          { role: 'pillow', productId: 'silk-pillowcase', selection: { material: 'mulberry-silk', color: 'white', size: 'standard' }, quantity: 1 },
          { role: 'duvet', productId: 'signature-duvet-cover', selection: { material: 'organic-cotton', color: 'white', size: 'queen' }, quantity: 1 },
        ],
      },
    ]
    const res = await quote(lines)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    assert.deepEqual(res.body.items.map((i) => [i.unitPrice, i.compareAtUnitPrice]), [[109, null], [106.2, 118], [148, null]])
    assert.deepEqual(res.body.totals, { subtotal: 484, savings: 11.8, merchandise: 472.2, shipping: 0, total: 472.2, itemCount: 4, amountToFreeShipping: 0 })
    const express = await quote(lines, 'express')
    assert.equal(express.body.totals.total, 490.2)
    const pickup = await quote(lines, 'pickup')
    assert.equal(pickup.status, 422)
    assert.equal(pickup.body.error.code, 'shipping_method_unavailable')
  })

  test('the database prices every in-stock variant (sets included) exactly like the website', async () => {
    const { buildCatalog } = await frontend('lib/variants.js')
    const catalog = buildCatalog(storefront.products)
    const singles = []
    const sets = []
    for (const product of catalog) {
      for (const v of product.variants) {
        if (v.stock <= 0) continue
        const line = { type: product.isBundle ? 'set' : 'product', productId: product.id, selection: { material: v.material, color: v.color, size: v.size }, quantity: 1 }
        ;(product.isBundle ? sets : singles).push({ line, price: v.price, compare: v.compareAtPrice ?? null })
      }
    }
    assert.ok(singles.length > 150 && sets.length > 50, `${singles.length} singles, ${sets.length} set variants`)
    // Distinct single variants can share one quote; set variants share components, so one at a time.
    const checks = []
    for (let i = 0; i < singles.length; i += 50) checks.push({ batch: singles.slice(i, i + 50) })
    for (const s of sets) checks.push({ batch: [s] })
    let compared = 0
    for (let i = 0; i < checks.length; i += 8) {
      const results = await Promise.all(checks.slice(i, i + 8).map(({ batch }) => quote(batch.map((b) => b.line)).then((res) => ({ batch, res }))))
      for (const { batch, res } of results) {
        assert.equal(res.status, 200, JSON.stringify(res.body))
        batch.forEach((b, j) => {
          assert.equal(res.body.items[j].unitPrice, b.price, `${b.line.productId} ${JSON.stringify(b.line.selection)}`)
          assert.equal(res.body.items[j].compareAtUnitPrice, b.compare, `${b.line.productId} compare-at`)
          compared += 1
        })
      }
    }
    assert.equal(compared, singles.length + sets.length)
  })

  test('the database refuses unavailable, sold-out, oversized and wrongly built carts', async () => {
    const bad = async (lines) => (await quote(lines)).body.error
    assert.deepEqual(await bad([{ type: 'product', productId: 'no-such-product', selection: { material: 'a', color: 'b', size: 'c' }, quantity: 1 }]), { code: 'product_unavailable', message: 'This product is no longer available.', line: 1 })
    assert.equal((await bad([{ type: 'product', productId: 'signature-duvet-cover', selection: { material: 'organic-cotton', color: 'sage', size: 'king' }, quantity: 1 }])).code, 'insufficient_stock')
    assert.equal((await bad([{ type: 'product', productId: 'signature-duvet-cover', selection: { material: 'linen', color: 'black', size: 'queen' }, quantity: 1 }])).code, 'variant_unavailable')
    assert.equal((await bad([{ type: 'set', productId: 'signature-duvet-cover', selection: { material: 'organic-cotton', color: 'white', size: 'queen' }, quantity: 1 }])).code, 'invalid_line')
    assert.equal(
      (await bad([{ type: 'custom-set', quantity: 1, components: [{ role: 'duvet', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 1 }, { role: 'pillow', productId: 'silk-pillowcase', selection: { material: 'mulberry-silk', color: 'white', size: 'standard' }, quantity: 1 }] }])).code,
      'invalid_set',
    )
    assert.equal((await quote([{ type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 11 }])).status, 400)
  })

  test('orders: guests are refused; a signed-in customer gets 503 without the secret key, or invalid details refused before anything is written', async () => {
    const order = {
      checkoutToken: '00000000-0000-4000-8000-00000000f1e5',
      customer: { email: 'not-an-email', phone: '+961 70 000 000', firstName: 'Live', lastName: 'Test' },
      shippingAddress: { address: '1 Test Street', city: 'Beirut', country: 'Lebanon' },
      shippingMethodId: 'standard',
      expectedTotal: 49,
      lines: [{ type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 1 }],
    }
    // No guest checkout: without a customer session the API refuses before reaching the database.
    const guest = await api('/api/orders', { method: 'POST', body: order })
    assert.equal(guest.status, 401)
    assert.equal(guest.body.error.code, 'auth_required')
    const forged = await api('/api/orders', { method: 'POST', body: order, token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl' })
    assert.equal(forged.status, 401)
    if (!process.env.LIVE_CUSTOMER_TOKEN) return
    const res = await api('/api/orders', { method: 'POST', body: order, token: process.env.LIVE_CUSTOMER_TOKEN })
    if (!config.checkoutEnabled) {
      assert.equal(res.status, 503)
      assert.equal(res.body.error.code, 'checkout_unavailable')
    } else {
      // place_order validates the e-mail before it prices, locks, inserts or reserves anything.
      assert.equal(res.status, 422)
      assert.equal(res.body.error.code, 'invalid_email')
    }
    assert.equal((await api('/api/newsletter', { method: 'POST', body: { email: 'not-an-email' } })).status, 400)
  })

  test('the Admin API refuses missing, forged and wrong credentials', async () => {
    assert.equal((await api('/api/admin/store')).status, 401)
    const forged = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTAwMDAtMDAwMC0wMDAwMDAwMDAwMDAiLCJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl'
    const res = await api('/api/admin/store', { token: forged })
    assert.equal(res.status, 401)
    assert.equal(res.body.error.code, 'session_expired')
    const login = await api('/api/admin/session', { method: 'POST', body: { email: 'nobody@example.com', password: 'not-the-password' } })
    assert.equal(login.status, 401)
    assert.deepEqual(login.body.error, { code: 'invalid_credentials', message: 'Incorrect email or password.' })
  })

  test('the admin’s own email and password routes refuse missing and forged sessions (nothing is changed)', async () => {
    const forged = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTAwMDAtMDAwMC0wMDAwMDAwMDAwMDAiLCJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl'
    const email = { email: 'new-owner@example.com', confirmEmail: 'new-owner@example.com', currentPassword: 'not-the-password' }
    const password = { currentPassword: 'not-the-password', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026!' }
    for (const [method, p, body] of [['GET', '/api/admin/account'], ['PUT', '/api/admin/account/email', email], ['PUT', '/api/admin/account/password', password]]) {
      assert.equal((await api(p, { method, body })).status, 401, `${method} ${p} without a session`)
      const res = await api(p, { method, body, token: forged })
      assert.equal(res.status, 401, `${method} ${p} with a forged token`)
      assert.equal(res.body.error.code, 'session_expired')
    }
  })

  test('customer accounts: account routes need a real session; sign-in and registration refuse bad input without creating anything', async () => {
    for (const p of ['/api/account/me', '/api/account/orders', '/api/account/orders/00000000-0000-4000-8000-000000000000']) {
      assert.equal((await api(p)).status, 401, p)
    }
    const forged = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.c2lnbmF0dXJl'
    assert.equal((await api('/api/account/orders', { token: forged })).status, 401)
    const login = await api('/api/account/session', { method: 'POST', body: { email: 'nobody@example.com', password: 'not-the-password1' } })
    assert.equal(login.status, 401)
    assert.equal(login.body.error.code, 'invalid_credentials')
    const weak = await api('/api/account/register', { method: 'POST', body: { fullName: 'Live Test', email: 'live-test@example.com', password: 'short' } })
    assert.equal(weak.status, 400)
    assert.equal((await api('/api/account/password/reset', { method: 'POST', body: { password: 'linen2026' } })).status, 401)
  })

  test('customer accounts: the database API itself gives visitors no access to orders or the order functions', async () => {
    const rest = (p, init = {}) => fetch(`${config.supabase.url}/rest/v1${p}`, { ...init, headers: { apikey: config.supabase.publishableKey, 'Content-Type': 'application/json', ...(init.headers ?? {}) } })
    for (const table of ['orders', 'order_items', 'order_item_components', 'order_status_history']) {
      const res = await rest(`/${table}?select=*&limit=1`)
      assert.ok([401, 403].includes(res.status), `${table}: ${res.status}`)
    }
    const place = await rest('/rpc/place_order', { method: 'POST', body: JSON.stringify({ p_order: { customerId: '00000000-0000-4000-8000-000000000000' } }) })
    assert.ok([401, 403, 404].includes(place.status), `place_order: ${place.status}`)
    const history = await rest('/rpc/customer_order_history', { method: 'POST', body: JSON.stringify({ p_order_id: '00000000-0000-4000-8000-000000000000' }) })
    assert.ok([401, 403, 404].includes(history.status), `customer_order_history: ${history.status}`)
  })
})
