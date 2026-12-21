import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../../src/app.js'
import { createRateLimits } from '../../src/middleware/rateLimits.js'
import { forbidden, HttpError, unauthorized, unavailable } from '../../src/lib/errors.js'

const config = { trustProxy: 0, allowedOrigins: ['http://localhost:5173'], checkoutEnabled: false }
const logger = { info() {}, warn() {}, error() {} }
const ADMIN_TOKEN = 'admin-token-aaaaaaaaaaaaaaaaaaaa'
const USER_TOKEN = 'user-token-bbbbbbbbbbbbbbbbbbbbbb'
const CUSTOMER_TOKEN = 'customer-token-cccccccccccccccccccc'
const VIDEO_URL = 'https://p.supabase.co/storage/v1/object/public/site-videos/uploads/2026/12/0b6a1c1e-7d39-4f7e-9c4a-2d1f5e8a9b10/video.mp4'
const line = { type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 2 }

function fakeServices(calls) {
  const record = (name) => async (...args) => {
    calls.push([name, ...args])
    return { ok: name }
  }
  return {
    storefront: { getStorefront: async () => ({ products: [], collections: [], content: {}, settings: {}, setBuilder: {}, paymentMethods: [] }), invalidate() {} },
    checkout: {
      quote: async (body) => {
        calls.push(['quote', body])
        if (body.lines[0].productId === 'gone') throw new HttpError(422, 'product_unavailable', 'This product is no longer available.', { line: 1 })
        return { totals: { total: 98 } }
      },
      placeOrder: async () => {
        throw unavailable('checkout_unavailable', 'Ordering is not available right now. Please try again later.')
      },
    },
    newsletter: { subscribe: record('subscribe') },
    auth: {
      login: async (email) => {
        if (email !== 'admin@flonea.test') throw unauthorized('invalid_credentials', 'Incorrect email or password.')
        return { accessToken: ADMIN_TOKEN, refreshToken: 'r', expiresAt: 1, user: { id: 'u1', email, name: 'Admin' } }
      },
      refresh: async () => {
        throw unauthorized('session_expired', 'Your session has expired. Please sign in again.')
      },
      verify: async (token) => {
        if (token === ADMIN_TOKEN) return { id: 'u1', email: 'admin@flonea.test', name: 'Admin', db: { fake: true } }
        if (token === USER_TOKEN) throw forbidden('not_admin', 'This account does not have access to the FLONEA Admin.')
        throw unauthorized('session_expired', 'Your session has expired. Please sign in again.')
      },
      logout: record('logout'),
    },
    admin: new Proxy({}, { get: (_t, name) => record(name) }),
    uploads: {
      uploadFromRequest: async (admin, req) => {
        let n = 0
        for await (const chunk of req) n += chunk.length
        calls.push(['upload', admin.id, n])
        return { url: 'https://p.supabase.co/storage/v1/object/public/site-images/uploads/x.png' }
      },
      removeImage: async (admin, url) => (calls.push(['remove', admin.id, url]), { removed: 6 }),
      uploadVideoFromRequest: async (admin, req) => {
        let n = 0
        for await (const chunk of req) n += chunk.length
        calls.push(['uploadVideo', admin.id, n])
        return { url: VIDEO_URL, path: 'uploads/x/video.mp4', type: 'video/mp4', bytes: n, sha256: '' }
      },
      isVideoUrl: (url) => url === VIDEO_URL,
    },
    account: new Proxy(
      {
        verify: async (token) => {
          if (token === CUSTOMER_TOKEN || token === USER_TOKEN) return { id: 'c1', email: 'c@flonea.test', token }
          throw unauthorized('session_expired', 'Your session has expired. Please sign in again.')
        },
      },
      { get: (t, name) => t[name] ?? record(`account.${String(name)}`) },
    ),
  }
}

let server
let base
const calls = []

before(async () => {
  const app = createApp({ config, services: fakeServices(calls), logger, rateLimits: createRateLimits() })
  server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const request = (path, { method = 'GET', body, token, headers = {} } = {}) =>
  fetch(base + path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('public API', () => {
  test('health and storefront answer with security headers and no framework fingerprint', async () => {
    const res = await request('/api/health')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { status: 'ok', checkoutEnabled: false })
    assert.equal(res.headers.get('x-powered-by'), null)
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.ok(res.headers.get('content-security-policy'))
    const store = await request('/api/storefront')
    assert.equal(store.status, 200)
    assert.equal(store.headers.get('cache-control'), 'no-cache')
  })

  test('CORS allows the configured storefront origin only', async () => {
    const ok = await request('/api/storefront', { headers: { Origin: 'http://localhost:5173' } })
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    const bad = await request('/api/storefront', { headers: { Origin: 'https://evil.example' } })
    assert.equal(bad.headers.get('access-control-allow-origin'), null)
  })

  test('quote validates input, passes identifiers only, and returns database errors with their line', async () => {
    const invalid = await request('/api/checkout/quote', { method: 'POST', body: { lines: [{ ...line, quantity: 0 }] } })
    assert.equal(invalid.status, 400)
    const err = (await invalid.json()).error
    assert.equal(err.code, 'invalid_request')
    assert.ok(err.fields.some((f) => f.path.startsWith('lines.0')))
    const ok = await request('/api/checkout/quote', { method: 'POST', body: { lines: [{ ...line, unitPrice: 0.01 }] } })
    assert.equal(ok.status, 200)
    assert.equal(calls.findLast((c) => c[0] === 'quote')[1].lines[0].unitPrice, undefined)
    const rejected = await request('/api/checkout/quote', { method: 'POST', body: { lines: [{ ...line, productId: 'gone' }] } })
    assert.equal(rejected.status, 422)
    assert.deepEqual((await rejected.json()).error, { code: 'product_unavailable', message: 'This product is no longer available.', line: 1 })
  })

  test('orders need a signed-in customer and a checkout token, and answer 503 while checkout is not configured', async () => {
    const order = { checkoutToken: '3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b', customer: { email: 'a@b.co', phone: '+961 70 000 000', firstName: 'A', lastName: 'B' }, shippingAddress: { address: '1 Street', city: 'Beirut', country: 'Lebanon' }, shippingMethodId: 'standard', expectedTotal: 98, lines: [line] }
    const anonymous = await request('/api/orders', { method: 'POST', body: order })
    assert.equal(anonymous.status, 401)
    assert.equal((await anonymous.json()).error.code, 'auth_required')
    assert.equal((await request('/api/orders', { method: 'POST', body: order, token: 'not-a-real-session-token-xxxxxxxx' })).status, 401)
    assert.equal((await request('/api/orders', { method: 'POST', body: { ...order, checkoutToken: undefined }, token: CUSTOMER_TOKEN })).status, 400)
    const res = await request('/api/orders', { method: 'POST', body: order, token: CUSTOMER_TOKEN })
    assert.equal(res.status, 503)
    assert.equal((await res.json()).error.code, 'checkout_unavailable')
  })

  test('newsletter validates and normalises the address', async () => {
    assert.equal((await request('/api/newsletter', { method: 'POST', body: { email: 'nope' } })).status, 400)
    const res = await request('/api/newsletter', { method: 'POST', body: { email: ' Someone@Example.com ' } })
    assert.equal(res.status, 201)
    assert.deepEqual(calls.findLast((c) => c[0] === 'subscribe'), ['subscribe', 'someone@example.com'])
  })

  test('malformed JSON, oversized bodies and unknown routes get clean JSON errors', async () => {
    const bad = await request('/api/checkout/quote', { method: 'POST', body: '{"lines": [' })
    assert.equal(bad.status, 400)
    assert.equal((await bad.json()).error.code, 'invalid_json')
    const big = await request('/api/newsletter', { method: 'POST', body: JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(600 * 1024) }) })
    assert.equal(big.status, 413)
    const missing = await request('/api/nothing-here')
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error.code, 'not_found')
  })
})

describe('admin API', () => {
  test('every admin route requires a valid admin session', async () => {
    for (const [method, path] of [['GET', '/api/admin/store'], ['GET', '/api/admin/orders'], ['PATCH', '/api/admin/products/cloud-pillow'], ['DELETE', '/api/admin/activity'], ['GET', '/api/admin/session']]) {
      const anonymous = await request(path, { method })
      assert.equal(anonymous.status, 401, `${method} ${path}`)
      assert.equal(anonymous.headers.get('cache-control'), 'no-store')
      assert.equal((await request(path, { method, token: 'expired-token-ccccccccccccccccc' })).status, 401)
      assert.equal((await request(path, { method, token: USER_TOKEN })).status, 403, `${method} ${path} as non-admin`)
    }
  })

  test('an admin reaches the services, acting as themselves', async () => {
    const res = await request('/api/admin/store', { token: ADMIN_TOKEN })
    assert.equal(res.status, 200)
    const [name, adminArg] = calls.findLast((c) => c[0] === 'loadStore')
    assert.equal(name, 'loadStore')
    assert.deepEqual(adminArg.db, { fake: true })
    const me = await request('/api/admin/session', { token: ADMIN_TOKEN })
    assert.deepEqual(await me.json(), { user: { id: 'u1', email: 'admin@flonea.test', name: 'Admin' } })
  })

  test('invalid admin input is refused before any service call', async () => {
    const before = calls.length
    assert.equal((await request('/api/admin/products/cloud-pillow', { method: 'PATCH', token: ADMIN_TOKEN, body: { patch: { name: 'Hacked' } } })).status, 400)
    assert.equal((await request('/api/admin/products/Bad%20Id', { method: 'PATCH', token: ADMIN_TOKEN, body: { patch: { featured: true } } })).status, 400)
    assert.equal((await request('/api/admin/orders/FL100001/status', { method: 'POST', token: ADMIN_TOKEN, body: { status: 'shipped' } })).status, 400)
    assert.equal((await request('/api/admin/content/secrets', { method: 'PUT', token: ADMIN_TOKEN, body: { value: {} } })).status, 400)
    assert.equal(calls.length, before)
    const ok = await request('/api/admin/products/cloud-pillow', { method: 'PATCH', token: ADMIN_TOKEN, body: { patch: { featured: true }, message: 'Marked as Featured.' } })
    assert.equal(ok.status, 200)
    assert.deepEqual(calls.at(-1).slice(0, 3).map((x, i) => (i === 1 ? x.id : x)), ['patchProduct', 'u1', 'cloud-pillow'])
  })

  test('Store Attributes routes: admins only, known kinds and slug ids only, then the right service call', async () => {
    for (const [method, path] of [['POST', '/api/admin/attributes/colors'], ['PUT', '/api/admin/attributes/colors/white'], ['DELETE', '/api/admin/attributes/colors/white'], ['POST', '/api/admin/attributes/colors/reorder']]) {
      assert.equal((await request(path, { method, body: {} })).status, 401, `${method} ${path}`)
      assert.equal((await request(path, { method, token: USER_TOKEN, body: {} })).status, 403, `${method} ${path} as non-admin`)
    }
    const before = calls.length
    assert.equal((await request('/api/admin/attributes/fabrics', { method: 'POST', token: ADMIN_TOKEN, body: { attribute: { id: 'x' } } })).status, 400)
    assert.equal((await request('/api/admin/attributes/colors/Not%20A%20Slug', { method: 'PUT', token: ADMIN_TOKEN, body: { attribute: {} } })).status, 400)
    assert.equal((await request('/api/admin/attributes/colors/reorder', { method: 'POST', token: ADMIN_TOKEN, body: { ids: ['white', 'white'] } })).status, 400)
    assert.equal(calls.length, before)
    const created = await request('/api/admin/attributes/colors', { method: 'POST', token: ADMIN_TOKEN, body: { attribute: { id: 'terracotta', name: 'Terracotta', hex: '#C66B4E' } } })
    assert.equal(created.status, 201)
    assert.deepEqual(calls.at(-1).slice(0, 3).map((x, i) => (i === 1 ? x.id : x)), ['createAttribute', 'u1', 'colors'])
    await request('/api/admin/attributes/sizes/reorder', { method: 'POST', token: ADMIN_TOKEN, body: { ids: ['single', 'double'] } })
    assert.deepEqual([calls.at(-1)[0], calls.at(-1)[2], calls.at(-1)[3].ids], ['reorderAttributes', 'sizes', ['single', 'double']])
    await request('/api/admin/attributes/materials/linen', { method: 'DELETE', token: ADMIN_TOKEN })
    assert.deepEqual([calls.at(-1)[0], calls.at(-1)[2], calls.at(-1)[3]], ['deleteAttribute', 'materials', 'linen'])
  })

  test('sign-in: wrong credentials are refused with one generic message; sign-out always succeeds', async () => {
    const wrong = await request('/api/admin/session', { method: 'POST', body: { email: 'someone@example.com', password: 'nope' } })
    assert.equal(wrong.status, 401)
    assert.deepEqual((await wrong.json()).error, { code: 'invalid_credentials', message: 'Incorrect email or password.' })
    const ok = await request('/api/admin/session', { method: 'POST', body: { email: 'ADMIN@flonea.test', password: 'secret' } })
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).session.user.email, 'admin@flonea.test')
    assert.equal((await request('/api/admin/session/refresh', { method: 'POST', body: { refreshToken: 'revoked-token-123' } })).status, 401)
    assert.equal((await request('/api/admin/session', { method: 'DELETE', token: ADMIN_TOKEN })).status, 204)
    assert.deepEqual(calls.findLast((c) => c[0] === 'logout'), ['logout', ADMIN_TOKEN])
  })

  test('sign-in attempts are rate limited', async () => {
    let last
    for (let i = 0; i < 12; i++) last = await request('/api/admin/session', { method: 'POST', body: { email: 'x@example.com', password: 'nope' } })
    assert.equal(last.status, 429)
    assert.equal((await last.json()).error.code, 'rate_limited')
  })
})

describe('customer accounts API', () => {
  test('registration and sign-in validate their fields before anything reaches Supabase', async () => {
    const weak = await request('/api/account/register', { method: 'POST', body: { fullName: 'A', email: 'nope', password: 'short' } })
    assert.equal(weak.status, 400)
    const paths = (await weak.json()).error.fields.map((f) => f.path)
    assert.deepEqual([...new Set(paths)].sort(), ['email', 'fullName', 'password'])
    const ok = await request('/api/account/register', { method: 'POST', body: { fullName: 'Nour Haddad', email: ' Nour@Example.com ', password: 'linen2026' } })
    assert.equal(ok.status, 201)
    assert.equal(calls.findLast((c) => c[0] === 'account.register')[1].email, 'nour@example.com')
    assert.equal((await request('/api/account/session', { method: 'POST', body: { email: 'a@b.co' } })).status, 400)
  })

  test('profile, orders and password changes need a valid customer session', async () => {
    for (const [method, path] of [['GET', '/api/account/me'], ['GET', '/api/account/orders'], ['PUT', '/api/account/profile'], ['PUT', '/api/account/password'], ['PUT', '/api/account/email']]) {
      const res = await request(path, { method, body: method === 'PUT' ? {} : undefined })
      assert.equal(res.status, 401, path)
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.equal((await request('/api/account/orders', { token: CUSTOMER_TOKEN })).status, 200)
    assert.deepEqual(calls.findLast((c) => c[0] === 'account.listOrders')[1].id, 'c1')
    assert.equal((await request('/api/account/orders/not-a-uuid', { token: CUSTOMER_TOKEN })).status, 400)
    const one = await request('/api/account/orders/3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b', { token: CUSTOMER_TOKEN })
    assert.equal(one.status, 200)
    assert.deepEqual(calls.findLast((c) => c[0] === 'account.getOrder').slice(2), ['3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b'])
  })

  test('a customer session never opens the Admin', async () => {
    const res = await request('/api/admin/store', { token: USER_TOKEN })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).error.code, 'not_admin')
  })

  test('a password reset needs the token from the e-mail link', async () => {
    assert.equal((await request('/api/account/password/reset', { method: 'POST', body: { password: 'linen2026' } })).status, 401)
    const forgot = await request('/api/account/password/forgot', { method: 'POST', body: { email: 'someone@example.com' } })
    assert.equal(forgot.status, 202)
  })

  test('sign-up limits: failed attempts never use up the accounts-created allowance, which is still enforced', async () => {
    for (let i = 0; i < 6; i++) {
      assert.equal((await request('/api/account/register', { method: 'POST', body: { fullName: 'A', email: 'bad', password: 'x' } })).status, 400)
    }
    const statuses = []
    for (let i = 0; i < 6; i++) {
      const res = await request('/api/account/register', { method: 'POST', body: { fullName: 'Nour Haddad', email: `n${i}@example.com`, password: 'linen2026' } })
      statuses.push(res.status)
      if (res.status === 429) {
        assert.match((await res.json()).error.message, /accounts were created/)
        break
      }
    }
    assert.ok(statuses.includes(201), statuses.join(','))
    assert.equal(statuses.at(-1), 429, statuses.join(','))
  })

  test('image uploads need an Admin session and arrive as the raw file', async () => {
    const body = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const post = (token) => fetch(base + '/api/admin/uploads', { method: 'POST', headers: { 'Content-Type': 'image/png', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body })
    assert.equal((await post()).status, 401)
    assert.equal((await post(USER_TOKEN)).status, 403)
    const ok = await post(ADMIN_TOKEN)
    assert.equal(ok.status, 201)
    assert.match((await ok.json()).image.url, /^https:/)
    assert.deepEqual(calls.findLast((c) => c[0] === 'upload'), ['upload', 'u1', 7])
  })

  test('hero video uploads need an Admin session; the homepage only accepts a video uploaded here', async () => {
    const body = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(8)])
    const post = (token) => fetch(base + '/api/admin/uploads/video', { method: 'POST', headers: { 'Content-Type': 'video/mp4', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body })
    const before = calls.length
    assert.equal((await post()).status, 401)
    assert.equal((await post(USER_TOKEN)).status, 403)
    assert.equal(calls.length, before, 'nothing received without an Admin session')
    const ok = await post(ADMIN_TOKEN)
    assert.equal(ok.status, 201)
    assert.equal((await ok.json()).video.url, VIDEO_URL)
    assert.deepEqual(calls.findLast((c) => c[0] === 'uploadVideo'), ['uploadVideo', 'u1', body.length])

    const save = (hero, token = ADMIN_TOKEN) => request('/api/admin/content/home', { method: 'PUT', token, body: { value: { hero: { enabled: true, slides: [], ...hero } } } })
    assert.equal((await save({ mode: 'video', video: { src: VIDEO_URL } }, null)).status, 401)
    const foreign = VIDEO_URL.replace('p.supabase.co', 'other.supabase.co')
    const refused = await save({ mode: 'video', video: { src: foreign } })
    assert.equal(refused.status, 400)
    assert.equal((await refused.json()).error.code, 'invalid_hero_video')
    assert.equal((await save({ mode: 'video', video: { src: VIDEO_URL } })).status, 200)
    assert.equal((await save({ mode: 'slideshow' })).status, 200)
  })
})
