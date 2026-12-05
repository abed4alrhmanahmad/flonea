/**
 * LIVE, WRITING end-to-end test of customer accounts against the real FLONEA project, through the real API.
 * OPT-IN: runs only with SUPABASE_SECRET_KEY set and LIVE_WRITE_TESTS=1:
 *
 *   LIVE_WRITE_TESTS=1 npm run test:live        (PowerShell: $env:LIVE_WRITE_TESTS='1'; npm run test:live)
 *
 * It creates two CONFIRMED test customers with the Auth admin API (no e-mail is sent), places one real
 * Cash on Delivery order, and then removes everything it created: the order is cancelled (stock returned),
 * the touched stock rows are restored exactly, and the test order, its activity entry and both users are
 * deleted. One order number is used up (order numbers are never reused).
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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

const enabled = process.env.LIVE_WRITE_TESTS === '1' && Boolean(String(process.env.SUPABASE_SECRET_KEY ?? '').trim())
const skip = !enabled && 'opt-in: set LIVE_WRITE_TESTS=1 (needs SUPABASE_SECRET_KEY)'

const LINE = { type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 1 }
const VARIANT = { product_id: LINE.productId, material_id: LINE.selection.material, color_id: LINE.selection.color, size_id: LINE.selection.size }

describe('LIVE customer journey (writes, cleans up after itself)', { skip }, () => {
  let server, base, service, stockBefore
  const users = []
  const orders = []
  const api = async (p, { method = 'GET', body, token } = {}) => {
    const res = await fetch(base + p, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, body: res.status === 204 ? null : await res.json() }
  }
  const login = async (email, password) => {
    const res = await api('/api/account/session', { method: 'POST', body: { email, password } })
    assert.equal(res.status, 200, JSON.stringify(res.body))
    return res.body.session
  }
  async function createCustomer(name) {
    const email = `journey-${randomUUID().slice(0, 8)}@flonea-test.invalid`
    const password = `Linen${randomUUID().slice(0, 6)}9`
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } })
    assert.ifError(error)
    users.push(data.user.id)
    return { id: data.user.id, email, password }
  }

  before(async () => {
    const config = loadConfig()
    const logger = { info() {}, warn() {}, error() {} }
    const gateway = createGateway(config.supabase)
    service = gateway.service
    const sf = createStorefrontService({ gateway, cacheMs: 0 })
    const authApi = createAuthApi(config.supabase)
    const services = {
      storefront: sf,
      checkout: createCheckoutService({ gateway }),
      newsletter: createNewsletterService({ gateway }),
      auth: createAuthService({ authApi, gateway }),
      admin: createAdminService({ storefront: sf, logger }),
      account: createAccountService({ authApi, gateway, allowedOrigins: config.allowedOrigins }),
    }
    server = createApp({ config, services, logger, rateLimits: createRateLimits({ disabled: true }) }).listen(0, '127.0.0.1')
    await new Promise((resolve) => server.once('listening', resolve))
    base = `http://127.0.0.1:${server.address().port}`
    const { data, error } = await service.from('product_variant_settings').select('*').match(VARIANT)
    assert.ifError(error)
    stockBefore = data
  })

  after(async () => {
    // Remove everything this test created, even when an assertion failed.
    for (const id of orders) {
      const { data: o } = await service.from('orders').select('status').eq('id', id).maybeSingle()
      if (o && o.status !== 'cancelled') await service.rpc('update_order_status', { p_order_id: id, p_status: 'cancelled', p_note: 'Automated test order (removed)' })
      await service.from('admin_activity').delete().eq('target_kind', 'order').eq('target_id', id)
      await service.from('orders').delete().eq('id', id)
    }
    if (service && stockBefore) {
      await service.from('product_variant_settings').delete().match(VARIANT)
      if (stockBefore.length) await service.from('product_variant_settings').insert(stockBefore)
    }
    for (const id of users) await service.auth.admin.deleteUser(id)
    server?.close()
  })

  test('signed-in customer orders (COD), sees only their own orders, follows status changes, manages profile and password', async () => {
    const a = await createCustomer('Journey Customer A')
    const b = await createCustomer('Journey Customer B')
    let sa = await login(a.email, a.password)
    const sb = await login(b.email, b.password)
    assert.equal(sa.user.fullName, 'Journey Customer A')

    // Price check is open to everyone; placing the order needs the session.
    const q = await api('/api/checkout/quote', { method: 'POST', body: { lines: [LINE], shippingMethodId: 'standard' } })
    assert.equal(q.status, 200, JSON.stringify(q.body))
    const order = {
      checkoutToken: randomUUID(),
      customer: { email: a.email, phone: '+961 70 000 000', firstName: 'Journey', lastName: 'A' },
      shippingAddress: { address: '1 Test Street', city: 'Beirut', country: 'Lebanon' },
      shippingMethodId: 'standard',
      paymentMethodId: 'cash_on_delivery',
      expectedTotal: q.body.totals.total,
      lines: [LINE],
      customerId: b.id, // a forged owner in the body must be ignored
    }
    assert.equal((await api('/api/orders', { method: 'POST', body: order })).status, 401)
    const placed = await api('/api/orders', { method: 'POST', body: order, token: sa.accessToken })
    assert.equal(placed.status, 201, JSON.stringify(placed.body))
    const orderId = placed.body.order.orderId
    orders.push(orderId)
    assert.equal(placed.body.order.paymentMethod.id, 'cash_on_delivery')
    const { data: row } = await service.from('orders').select('customer_id, total').eq('id', orderId).single()
    assert.equal(row.customer_id, a.id, 'the order belongs to the signed-in customer, not the forged id')
    // Retrying the same checkout returns the same order; another customer can't reuse the token.
    assert.equal((await api('/api/orders', { method: 'POST', body: order, token: sa.accessToken })).body.order.duplicate, true)
    assert.equal((await api('/api/orders', { method: 'POST', body: order, token: sb.accessToken })).body.error.code, 'invalid_checkout_token')

    // My Orders: own order visible, nobody else's.
    const mine = await api('/api/account/orders', { token: sa.accessToken })
    assert.deepEqual(mine.body.orders.map((o) => o.id), [orderId])
    assert.equal((await api('/api/account/orders', { token: sb.accessToken })).body.orders.length, 0)
    assert.equal((await api(`/api/account/orders/${orderId}`, { token: sb.accessToken })).status, 404)
    const detail = await api(`/api/account/orders/${orderId}`, { token: sa.accessToken })
    assert.equal(detail.body.order.status, 'placed')
    assert.equal(detail.body.order.items[0].productId, LINE.productId)

    // The store changes the status (same database function the Admin uses); the customer sees it, without notes.
    const changed = await service.rpc('update_order_status', { p_order_id: orderId, p_status: 'shipped', p_note: 'INTERNAL NOTE' })
    assert.ifError(changed.error)
    const after = await api(`/api/account/orders/${orderId}`, { token: sa.accessToken })
    assert.equal(after.body.order.status, 'shipped')
    assert.deepEqual(after.body.order.history.map((h) => h.status), ['placed', 'shipped'])
    assert.ok(!JSON.stringify(after.body).includes('INTERNAL NOTE'))

    // Profile.
    const prof = await api('/api/account/profile', { method: 'PUT', token: sa.accessToken, body: { fullName: 'Journey A Updated', phone: '+961 71 111 111', address: { address: '2 New Street', city: 'Jounieh', country: 'Lebanon' } } })
    assert.equal(prof.status, 200, JSON.stringify(prof.body))
    assert.equal((await api('/api/account/me', { token: sa.accessToken })).body.user.address.city, 'Jounieh')

    // Password: the current one is checked; afterwards only the new one works.
    assert.equal((await api('/api/account/password', { method: 'PUT', token: sa.accessToken, body: { currentPassword: 'wrong-pass1', newPassword: 'Cotton20269' } })).body.error.code, 'wrong_password')
    const pw = await api('/api/account/password', { method: 'PUT', token: sa.accessToken, body: { currentPassword: a.password, newPassword: 'Cotton20269' } })
    assert.equal(pw.status, 200, JSON.stringify(pw.body))
    assert.equal((await api('/api/account/session', { method: 'POST', body: { email: a.email, password: a.password } })).status, 401)
    sa = await login(a.email, 'Cotton20269')

    // Logout ends the session on the server.
    assert.equal((await api('/api/account/session', { method: 'DELETE', token: sa.accessToken })).status, 204)
    assert.equal((await api('/api/account/me', { token: sa.accessToken })).status, 401)

    // A customer session never opens the Admin.
    assert.equal((await api('/api/admin/store', { token: sb.accessToken })).status, 403)
  })
})
