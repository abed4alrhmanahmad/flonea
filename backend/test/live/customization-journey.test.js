/**
 * LIVE, WRITING end-to-end test of AI customization order persistence, against the real FLONEA
 * project, through the real API, the real database and real private Storage.
 *
 * OPT-IN: runs only with SUPABASE_SECRET_KEY set and LIVE_WRITE_TESTS=1:
 *   LIVE_WRITE_TESTS=1 npm run test:live
 *   (PowerShell: $env:LIVE_WRITE_TESTS='1'; npm run test:live)
 *
 * ONLY AI IMAGE GENERATION IS MOCKED. No Cloudflare or Gemini request is ever made: the provider is
 * a stub that returns a real (tiny) PNG. Everything else is real - the customizations row, the
 * private preview object, price_cart, place_order, order_items and the Admin read.
 *
 * It creates two confirmed test customers and one temporary admin with the Auth admin API (no
 * e-mail is sent), writes an aiStudio surcharge into site_content, places real orders, and then
 * removes everything it created and restores site_content and the touched stock rows. Order numbers
 * are never reused, so a few are used up.
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import sharp from 'sharp'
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
import { createCustomizationService } from '../../src/services/customizationService.js'
import { createPreviewStore, PREVIEW_BUCKET } from '../../src/lib/previewStorage.js'

const enabled = process.env.LIVE_WRITE_TESTS === '1' && Boolean(String(process.env.SUPABASE_SECRET_KEY ?? '').trim())
const skip = !enabled && 'opt-in: set LIVE_WRITE_TESTS=1 (needs SUPABASE_SECRET_KEY)'

const PRODUCT = 'cloud-pillow'
const SELECTION = { material: 'down-alternative', color: 'white', size: 'standard' }
const LINE = { type: 'product', productId: PRODUCT, selection: SELECTION, quantity: 1 }
const VARIANT = { product_id: PRODUCT, material_id: SELECTION.material, color_id: SELECTION.color, size_id: SELECTION.size }
const SURCHARGE = 12

describe('LIVE AI customization → order persistence (writes, cleans up after itself)', { skip }, () => {
  let server, base, service, previews, stockBefore, navBefore
  const users = []
  const orders = []
  const customizations = []
  const previewPaths = []

  const api = async (p, { method = 'GET', body, token, headers } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(headers ?? {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => null) }
  }

  const login = async (email, password) => {
    const res = await api('/api/account/session', { method: 'POST', body: { email, password } })
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.session
  }

  async function createCustomer(name) {
    const email = `cz-${randomUUID().slice(0, 8)}@flonea-test.invalid`
    const password = `Linen${randomUUID().slice(0, 6)}9`
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } })
    assert.ifError(error)
    users.push(data.user.id)
    return { id: data.user.id, email, password }
  }

  /** Runs one guest design to approval. The provider is stubbed: nothing external is called. */
  async function designAsGuest(message = 'embroider initials AA in gold on the chest') {
    const started = await api('/api/customization/sessions', { method: 'POST', body: { productId: PRODUCT, selection: SELECTION } })
    assert.equal(started.status, 201, JSON.stringify(started.body))
    const { sessionId, secret } = started.body
    const sent = await api(`/api/customization/sessions/${sessionId}/messages`, { method: 'POST', body: { message }, headers: { 'X-Customization-Secret': secret } })
    assert.equal(sent.status, 200, JSON.stringify(sent.body))
    const approved = await api(`/api/customization/sessions/${sessionId}/approve`, { method: 'POST', headers: { 'X-Customization-Secret': secret } })
    assert.equal(approved.status, 200, JSON.stringify(approved.body))
    customizations.push(approved.body.customizationId)
    return approved.body
  }

  /**
   * Places an order the way the real checkout does: quote first, then send that exact total.
   * The API requires expectedTotal, and place_order compares it BEFORE the per-line customization
   * checks run - so a negative test must send the right total, or it fails on the wrong thing.
   */
  async function placeOrder(session, lines, customer) {
    const quote = await api('/api/checkout/quote', { method: 'POST', body: { lines, shippingMethodId: 'standard' } })
    const expectedTotal = quote.status === 200 ? quote.body.totals.total : 0
    return api('/api/orders', { method: 'POST', token: session.accessToken, body: orderBody({ expectedTotal, ...(customer ? { customer } : {}) }, lines) })
  }

  const orderBody = (overrides = {}, lines = [LINE]) => ({
    checkoutToken: randomUUID(),
    customer: { email: 'cz@flonea-test.invalid', phone: '+961 70 000 000', firstName: 'Cz', lastName: 'Tester' },
    shippingAddress: { address: '1 Test Street', city: 'Beirut', country: 'Lebanon' },
    shippingMethodId: 'standard',
    paymentMethodId: 'cash_on_delivery',
    lines,
    ...overrides,
  })

  before(async () => {
    const config = loadConfig()
    const logger = { info() {}, warn() {}, error() {} }
    const gateway = createGateway(config.supabase)
    service = gateway.service
    assert.ok(service, 'SUPABASE_SECRET_KEY is required for this test')
    previews = createPreviewStore({ gateway, logger })

    // A stub provider: a real tiny PNG, so sharp runs exactly as in production, with no network.
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#d8c9b4' } }).png().toBuffer()
    const provider = {
      id: 'stub', name: 'stub', model: 'stub-model', isConfigured: true, calls: 0,
      async editImage() {
        this.calls += 1
        return { image: { mimeType: 'image/png', dataBase64: png.toString('base64') }, model: 'stub-model', ms: 1, usage: null }
      },
      async refineImage() {
        return this.editImage()
      },
    }

    const sf = createStorefrontService({ gateway, cacheMs: 0 })
    const authApi = createAuthApi(config.supabase)
    const services = {
      storefront: sf,
      checkout: createCheckoutService({ gateway, storefront: sf }),
      newsletter: createNewsletterService({ gateway }),
      auth: createAuthService({ authApi, gateway }),
      admin: createAdminService({ storefront: sf, logger, previews }),
      account: createAccountService({ authApi, gateway, allowedOrigins: config.allowedOrigins }),
      customization: createCustomizationService({
        provider,
        storefront: sf,
        loadReference: async () => ({ buffer: png, dims: { width: 1200, height: 1600 }, ref: 'pillowStack' }),
        gateway,
        previews,
        // Enables the product without writing enablement to the database.
        forceProducts: [PRODUCT],
        logger,
      }),
    }
    server = createApp({ config, services, logger, rateLimits: createRateLimits({ disabled: true }) }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    base = `http://127.0.0.1:${server.address().port}`

    // The authoritative surcharge comes from store settings, so put one there for the test.
    const { data: nav, error } = await service.from('site_content').select('content').eq('section', 'navigation').single()
    assert.ifError(error)
    navBefore = nav.content
    await service.from('site_content').update({
      content: { ...navBefore, aiStudio: { ...(navBefore.aiStudio ?? {}), products: { ...(navBefore.aiStudio?.products ?? {}), [PRODUCT]: { enabled: true, surcharge: SURCHARGE } } } },
    }).eq('section', 'navigation')

    const { data: stock } = await service.from('product_variant_settings').select('*').match(VARIANT)
    stockBefore = stock
  })

  after(async () => {
    // Remove everything this test created, even when an assertion failed.
    for (const id of orders) {
      const { data: o } = await service.from('orders').select('status').eq('id', id).maybeSingle()
      if (o && o.status !== 'cancelled') await service.rpc('update_order_status', { p_order_id: id, p_status: 'cancelled', p_note: 'Automated test order (removed)' })
      await service.from('admin_activity').delete().eq('target_kind', 'order').eq('target_id', id)
      await service.from('orders').delete().eq('id', id)
    }
    // order_items.customization_id is ON DELETE RESTRICT, so the rows go after the orders.
    for (const id of customizations) await service.from('customizations').delete().eq('id', id)
    if (previewPaths.length) await service.storage.from(PREVIEW_BUCKET).remove(previewPaths)
    if (navBefore) await service.from('site_content').update({ content: navBefore }).eq('section', 'navigation')
    if (stockBefore) {
      await service.from('product_variant_settings').delete().match(VARIANT)
      if (stockBefore.length) await service.from('product_variant_settings').insert(stockBefore)
    }
    for (const id of users) await service.auth.admin.deleteUser(id)
    server?.close()
  })

  // ───────────────────────────────────────────────────────────────────────────
  test('a guest designs and approves without an account; the design is SAVED, the token is not', async () => {
    const approved = await designAsGuest()
    assert.match(approved.customizationId, /^[0-9a-f-]{36}$/)
    assert.ok(approved.guestToken?.length >= 20, 'the raw token is returned exactly once')
    assert.equal(approved.approved, true)

    const { data: row, error } = await service.from('customizations').select('*').eq('id', approved.customizationId).single()
    assert.ifError(error)
    previewPaths.push(row.preview_path)

    assert.equal(row.product_id, PRODUCT)
    assert.equal(row.product_name.length > 0, true, 'the product name is snapshotted')
    assert.equal(row.customer_id, null, 'a guest design has no account yet')
    assert.ok(row.approved_at, 'approval is recorded')
    assert.ok(row.expires_at, 'an unclaimed guest design expires')
    const days = (new Date(row.expires_at) - new Date(row.created_at)) / 86400000
    assert.ok(days > 29 && days < 31, `expiry should be ~30 days, got ${days}`)

    // The raw token must NEVER be stored: only its SHA-256 digest.
    assert.equal(row.guest_token_hash, createHash('sha256').update(approved.guestToken).digest('hex'))
    assert.ok(!JSON.stringify(row).includes(approved.guestToken), 'the raw token appears nowhere in the row')

    // Variant and structured spec persisted.
    assert.equal(row.material_id, SELECTION.material)
    assert.equal(row.size_id, SELECTION.size)
    assert.ok(row.summary.includes('AA'), `the design summary should mention the initials: ${row.summary}`)
    assert.equal(typeof row.spec, 'object')
    assert.ok(Array.isArray(row.transcript) && row.transcript.length > 0, 'the conversation is kept')

    // A storage KEY, never a URL, and no image bytes in the database.
    assert.match(row.preview_path, /^customizations\//)
    assert.ok(!/^[a-z]+:\/\//.test(row.preview_path))
    assert.ok(!JSON.stringify(row).includes('base64'))
  })

  test('the preview is in the PRIVATE bucket: no public URL works, a signed URL does', async () => {
    const approved = await designAsGuest('monogram SJ in silver')
    const { data: row } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(row.preview_path)

    const config = loadConfig()
    const publicUrl = `${config.supabase.url}/storage/v1/object/public/${PREVIEW_BUCKET}/${row.preview_path}`
    const publicRes = await fetch(publicUrl)
    assert.ok(!publicRes.ok, `a public URL must not serve a private preview (got ${publicRes.status})`)

    // The owner gets a short-lived signed URL through the API, using the guest token.
    const signed = await api(`/api/customization/${approved.customizationId}/preview-url`, { headers: { 'X-Customization-Token': approved.guestToken } })
    assert.equal(signed.status, 200, JSON.stringify(signed.body))
    assert.match(signed.body.url, /token=/)
    const fetched = await fetch(signed.body.url)
    assert.equal(fetched.ok, true, 'the signed URL serves the image')
    assert.ok(Number(fetched.headers.get('content-length')) > 0)
  })

  test('a saved design survives a "refresh": it is readable again by id + token', async () => {
    const approved = await designAsGuest('initials MK, navy thread')
    const { data: row } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(row.preview_path)

    // A brand-new request with no session state at all - exactly what a refresh does.
    const again = await api(`/api/customization/${approved.customizationId}/preview-url`, { headers: { 'X-Customization-Token': approved.guestToken } })
    assert.equal(again.status, 200)
    assert.equal(again.body.approved, true)
    assert.ok(again.body.summary.includes('MK'))
  })

  test('an unauthorized reader cannot reach a private preview', async () => {
    const approved = await designAsGuest('initials ZZ')
    const { data: row } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(row.preview_path)

    assert.equal((await api(`/api/customization/${approved.customizationId}/preview-url`)).status, 403, 'no token at all')
    const wrong = await api(`/api/customization/${approved.customizationId}/preview-url`, { headers: { 'X-Customization-Token': 'not-the-token' } })
    assert.equal(wrong.status, 403, 'a wrong guest token')

    // Another signed-in customer must not be able to read it either.
    const other = await createCustomer('Other Reader')
    const session = await login(other.email, other.password)
    const asOther = await api(`/api/customization/${approved.customizationId}/preview-url`, { token: session.accessToken })
    assert.equal(asOther.status, 403)
  })

  test('claiming is atomic, moves ownership, and cannot be replayed', async () => {
    const approved = await designAsGuest('initials BK in cream')
    const { data: before } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(before.preview_path)

    const a = await createCustomer('Claimer A')
    const b = await createCustomer('Claimer B')
    const sa = await login(a.email, a.password)
    const sb = await login(b.email, b.password)

    // B holds no token, so B cannot claim it.
    const bTries = await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: 'wrong-token-value-padding' }, token: sb.accessToken })
    assert.equal(bTries.status, 403, JSON.stringify(bTries.body))

    // Claiming needs a session: a guest cannot claim to nobody.
    assert.equal((await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: approved.guestToken } })).status, 401)

    const claimed = await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: approved.guestToken }, token: sa.accessToken })
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body))

    const { data: row } = await service.from('customizations').select('*').eq('id', approved.customizationId).single()
    assert.equal(row.customer_id, a.id, 'ownership transferred')
    assert.equal(row.guest_token_hash, null, 'the digest is cleared, so the token is dead')
    assert.ok(row.claimed_at)
    assert.equal(row.expires_at, null, 'a claimed design no longer expires')

    // REPLAY: the same raw token must not transfer the design to a second account.
    const replay = await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: approved.guestToken }, token: sb.accessToken })
    assert.equal(replay.status, 403, 'a replayed token must not claim the design')
    const { data: still } = await service.from('customizations').select('customer_id').eq('id', approved.customizationId).single()
    assert.equal(still.customer_id, a.id, 'still owned by A')

    // Idempotent for the rightful owner (a double-submitted sign-in).
    const again = await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: approved.guestToken }, token: sa.accessToken })
    assert.equal(again.status, 200, 'the owner re-claiming is a no-op success')
  })

  test('the surcharge is server-side: the quote adds it, and a forged price is ignored', async () => {
    const approved = await designAsGuest('initials CC')
    const { data: row } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(row.preview_path)

    const plain = await api('/api/checkout/quote', { method: 'POST', body: { lines: [LINE], shippingMethodId: 'standard' } })
    assert.equal(plain.status, 200, JSON.stringify(plain.body))

    const customized = await api('/api/checkout/quote', {
      method: 'POST',
      body: { lines: [{ ...LINE, customizationId: approved.customizationId }], shippingMethodId: 'standard' },
    })
    assert.equal(customized.status, 200, JSON.stringify(customized.body))
    const delta = customized.body.totals.merchandise - plain.body.totals.merchandise
    assert.equal(delta, SURCHARGE, `the server must add exactly the configured surcharge (got ${delta})`)
    assert.equal(customized.body.items[0].customizationSurcharge, SURCHARGE)

    // A guest can still quote a customized cart: no account needed to see the price.
    assert.equal(customized.body.items[0].customizationId, approved.customizationId)

    // Forged prices and surcharges in the request body must change nothing.
    const forged = await api('/api/checkout/quote', {
      method: 'POST',
      body: {
        lines: [{ ...LINE, customizationId: approved.customizationId, unitPrice: 1, customizationSurcharge: 999, price: 1 }],
        shippingMethodId: 'standard',
      },
    })
    assert.equal(forged.status, 200, JSON.stringify(forged.body))
    assert.equal(forged.body.totals.total, customized.body.totals.total, 'browser-sent prices are ignored')
  })

  test('personalisation is refused on a set line', async () => {
    const approved = await designAsGuest('initials DD')
    const { data: row } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(row.preview_path)
    const res = await api('/api/checkout/quote', {
      method: 'POST',
      body: { lines: [{ type: 'set', productId: 'serene-sleep-set', selection: SELECTION, quantity: 1, customizationId: approved.customizationId }], shippingMethodId: 'standard' },
    })
    assert.ok(res.status >= 400, 'a set must not silently ignore a customization')
  })

  // ═══ THE MAIN EVENT: a real order, retrieved from the database and the Admin ═══
  test('END TO END: guest designs → signs in → claims → orders → persisted → Admin sees it', async () => {
    // 1-3. Guest designs and approves, with no account.
    const approved = await designAsGuest('embroider initials AA in gold thread on the chest, large')
    const { data: saved } = await service.from('customizations').select('preview_path').eq('id', approved.customizationId).single()
    previewPaths.push(saved.preview_path)

    // 4. Signs in at checkout (the existing account-required checkout rule) and claims the design.
    const buyer = await createCustomer('End To End Buyer')
    const session = await login(buyer.email, buyer.password)
    const claim = await api(`/api/customization/${approved.customizationId}/claim`, { method: 'POST', body: { guestToken: approved.guestToken }, token: session.accessToken })
    assert.equal(claim.status, 200, JSON.stringify(claim.body))

    // 5. Quote, then place a REAL order with the customized line.
    const line = { ...LINE, customizationId: approved.customizationId }
    const quote = await api('/api/checkout/quote', { method: 'POST', body: { lines: [line], shippingMethodId: 'standard' } })
    assert.equal(quote.status, 200, JSON.stringify(quote.body))

    const placed = await api('/api/orders', {
      method: 'POST',
      token: session.accessToken,
      body: orderBody({ customer: { email: buyer.email, phone: '+961 70 000 000', firstName: 'End', lastName: 'Buyer' }, expectedTotal: quote.body.totals.total }, [line]),
    })
    assert.equal(placed.status, 201, JSON.stringify(placed.body))
    const orderId = placed.body.order.orderId
    orders.push(orderId)

    // 6. RETRIEVE IT FROM THE DATABASE - this, not the HTTP response, is the proof.
    const { data: item, error } = await service
      .from('order_items')
      .select('*, customizations(*)')
      .eq('order_id', orderId)
      .single()
    assert.ifError(error)
    assert.equal(item.customization_id, approved.customizationId, 'the order line links to the design')
    assert.equal(item.product_id, PRODUCT, 'original product persisted')
    assert.equal(item.material_id, SELECTION.material, 'variant persisted')
    assert.equal(item.color_id, SELECTION.color)
    assert.equal(item.size_id, SELECTION.size)
    assert.ok(item.product_name.length > 0, 'product name snapshot persisted')

    const design = Array.isArray(item.customizations) ? item.customizations[0] : item.customizations
    assert.ok(design, 'the customization row is reachable from the order line')
    assert.equal(design.customer_id, buyer.id, 'ownership persisted')
    assert.ok(design.claimed_at, 'the claim is recorded')
    assert.ok(design.approved_at, 'approval is recorded')
    assert.ok(design.consumed_at, 'the design is marked as ordered, so it cannot be reused')
    assert.ok(design.summary.includes('AA'), `the customer's text persisted: ${design.summary}`)
    assert.equal(typeof design.spec, 'object', 'the structured specification persisted')
    assert.match(design.preview_path, /^customizations\//, 'the private preview reference persisted')

    // The surcharge is on the money that was actually charged.
    const { data: order } = await service.from('orders').select('merchandise_total, total').eq('id', orderId).single()
    const plain = await api('/api/checkout/quote', { method: 'POST', body: { lines: [LINE], shippingMethodId: 'standard' } })
    assert.equal(Number(order.merchandise_total) - plain.body.totals.merchandise, SURCHARGE, 'the surcharge is in the order total')

    // 7. ADMIN: the real Admin API must show the design and a signed preview URL.
    const adminUser = await createCustomer('Temp Admin')
    const { error: adminErr } = await service.from('admin_users').insert({ user_id: adminUser.id, display_name: 'Temp Admin' })
    assert.ifError(adminErr)
    const adminSession = await api('/api/admin/session', { method: 'POST', body: { email: adminUser.email, password: adminUser.password } })
    assert.equal(adminSession.status, 200, JSON.stringify(adminSession.body))

    const adminOrders = await api('/api/admin/orders', { token: adminSession.body.session.accessToken })
    assert.equal(adminOrders.status, 200, JSON.stringify(adminOrders.body))
    const adminOrder = adminOrders.body.orders.find((o) => o.id === orderId)
    assert.ok(adminOrder, 'the Admin can see the order')
    const adminItem = adminOrder.items[0]
    assert.ok(adminItem.customization, 'the Admin sees which line is personalised')
    assert.equal(adminItem.customization.id, approved.customizationId)
    assert.equal(adminItem.customization.surcharge, SURCHARGE, 'the Admin sees the surcharge')
    assert.ok(adminItem.customization.instructions.length > 0, 'the Admin sees the customer instructions')
    assert.ok(adminItem.customization.summary.includes('AA'))
    assert.equal(adminItem.customization.variant.materialId, SELECTION.material)
    assert.ok(adminItem.customization.approvedAt, 'approval status shown')
    assert.ok(adminItem.customization.orderedAt, 'persistence status shown')
    assert.equal(typeof adminItem.customization.design, 'object', 'structured design options shown')

    // The preview is a short-lived signed URL that really works, and the storage key never leaks.
    assert.ok(adminItem.customization.previewUrl, 'the Admin gets a preview URL')
    assert.match(adminItem.customization.previewUrl, /token=/, 'signed, not public')
    // A signed URL necessarily contains the object path - that is how signing works, and it is
    // time-limited. What must NOT be exposed is a raw, reusable storage-key FIELD.
    assert.equal(adminItem.customization.preview_path, undefined)
    assert.equal(adminItem.customization.previewPath, undefined)
    assert.ok(!adminItem.customization.previewUrl.includes('/object/public/'), 'never a public URL')
    const adminFetch = await fetch(adminItem.customization.previewUrl)
    assert.equal(adminFetch.ok, true, 'the Admin preview URL serves the image')

    // 8. The design cannot be ordered twice.
    const reuse = await placeOrder(session, [line], { email: buyer.email, phone: '+961 70 000 000', firstName: 'End', lastName: 'Buyer' })
    assert.ok(reuse.status >= 400, 'a design already on an order must be refused')
    assert.equal(reuse.body.error.code, 'customization_already_ordered', JSON.stringify(reuse.body))
  })

  test('an unapproved design cannot be ordered', async () => {
    const buyer = await createCustomer('Unapproved Buyer')
    const session = await login(buyer.email, buyer.password)
    const id = randomUUID()
    const { error } = await service.from('customizations').insert({
      id, product_id: PRODUCT, product_name: 'Cloud Pillow', customer_id: buyer.id,
      material_id: SELECTION.material, color_id: SELECTION.color, size_id: SELECTION.size,
      preview_path: `customizations/${id}/${'b'.repeat(32)}.webp`, approved_at: null,
    })
    assert.ifError(error)
    customizations.push(id)

    const res = await placeOrder(session, [{ ...LINE, customizationId: id }])
    assert.ok(res.status >= 400)
    assert.equal(res.body.error.code, 'customization_not_approved', JSON.stringify(res.body))
  })

  test('an expired design cannot be ordered', async () => {
    const buyer = await createCustomer('Expired Buyer')
    const session = await login(buyer.email, buyer.password)
    const id = randomUUID()
    await service.from('customizations').insert({
      id, product_id: PRODUCT, product_name: 'Cloud Pillow', customer_id: buyer.id,
      material_id: SELECTION.material, color_id: SELECTION.color, size_id: SELECTION.size,
      preview_path: `customizations/${id}/${'c'.repeat(32)}.webp`,
      approved_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: new Date(Date.now() - 1000).toISOString(),
    })
    customizations.push(id)

    const res = await placeOrder(session, [{ ...LINE, customizationId: id }])
    assert.ok(res.status >= 400)
    assert.equal(res.body.error.code, 'customization_expired', JSON.stringify(res.body))
  })

  test('one customer cannot order another customer\'s design', async () => {
    const owner = await createCustomer('Design Owner')
    const thief = await createCustomer('Design Thief')
    const stolenSession = await login(thief.email, thief.password)

    const id = randomUUID()
    await service.from('customizations').insert({
      id, product_id: PRODUCT, product_name: 'Cloud Pillow', customer_id: owner.id,
      material_id: SELECTION.material, color_id: SELECTION.color, size_id: SELECTION.size,
      preview_path: `customizations/${id}/${'d'.repeat(32)}.webp`,
      approved_at: new Date().toISOString(),
    })
    customizations.push(id)

    const res = await placeOrder(stolenSession, [{ ...LINE, customizationId: id }])
    assert.ok(res.status >= 400)
    assert.equal(res.body.error.code, 'customization_forbidden', JSON.stringify(res.body))
  })

  test('a forged customization id is refused', async () => {
    const buyer = await createCustomer('Forger')
    const session = await login(buyer.email, buyer.password)
    const res = await placeOrder(session, [{ ...LINE, customizationId: randomUUID() }])
    assert.ok(res.status >= 400)
    assert.equal(res.body.error.code, 'customization_not_found', JSON.stringify(res.body))
  })

  test('REGRESSION: an ordinary order with no personalisation still works', async () => {
    const buyer = await createCustomer('Ordinary Buyer')
    const session = await login(buyer.email, buyer.password)
    const quote = await api('/api/checkout/quote', { method: 'POST', body: { lines: [LINE], shippingMethodId: 'standard' } })
    assert.equal(quote.status, 200)

    const placed = await api('/api/orders', {
      method: 'POST',
      token: session.accessToken,
      body: orderBody({ customer: { email: buyer.email, phone: '+961 70 000 000', firstName: 'Ordinary', lastName: 'Buyer' }, expectedTotal: quote.body.totals.total }),
    })
    assert.equal(placed.status, 201, JSON.stringify(placed.body))
    orders.push(placed.body.order.orderId)

    const { data: item } = await service.from('order_items').select('customization_id').eq('order_id', placed.body.order.orderId).single()
    assert.equal(item.customization_id, null, 'an ordinary line carries no customization')
  })

  test('REGRESSION: existing orders and products are still readable', async () => {
    const { data: orderCount, error: e1 } = await service.from('orders').select('id', { count: 'exact', head: true })
    assert.ifError(e1)
    assert.ok(orderCount !== undefined)
    const sf = await api('/api/storefront')
    assert.equal(sf.status, 200)
    assert.ok(sf.body.products.length >= 20, 'the catalog still loads')
    assert.equal(sf.body.aiStudio, undefined, 'admin AI settings are never in the public payload')
  })

  test('the expiry sweep removes only unclaimed, unordered designs', async () => {
    // One expired and unclaimed (should go), one expired but claimed (must stay).
    const expiredId = randomUUID()
    await service.from('customizations').insert({
      id: expiredId, product_id: PRODUCT, product_name: 'Cloud Pillow',
      guest_token_hash: createHash('sha256').update('sweep-me').digest('hex'),
      preview_path: `customizations/${expiredId}/${'e'.repeat(32)}.webp`,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    })
    const keeper = await createCustomer('Keeper')
    const keptId = randomUUID()
    await service.from('customizations').insert({
      id: keptId, product_id: PRODUCT, product_name: 'Cloud Pillow', customer_id: keeper.id,
      preview_path: `customizations/${keptId}/${'f'.repeat(32)}.webp`,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    })
    customizations.push(keptId)

    const { data, error: sweepError } = await service.rpc('purge_expired_customizations')
    assert.ifError(sweepError)
    const removedIds = (data ?? []).map((r) => r.id)
    assert.ok(removedIds.includes(expiredId), 'the expired unclaimed design is swept')
    assert.ok(!removedIds.includes(keptId), 'a claimed design is never swept')

    const { data: gone } = await service.from('customizations').select('id').eq('id', expiredId).maybeSingle()
    assert.equal(gone, null)
    const { data: kept } = await service.from('customizations').select('id').eq('id', keptId).maybeSingle()
    assert.ok(kept, 'the claimed design is still there')
  })
})
