import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAuthService } from '../../src/services/authService.js'
import { createCheckoutService } from '../../src/services/checkoutService.js'
import { createNewsletterService } from '../../src/services/newsletterService.js'
import { createStorefrontService } from '../../src/services/storefrontService.js'
import { createAuthApi } from '../../src/lib/authApi.js'

/** A tiny stand-in for a supabase-js client: `admin_users` lookups and rpc/insert results. */
function fakeGateway({ admins = [], rpc = {}, insertError = null } = {}) {
  const forUser = (token) => ({
    from: (table) => ({
      select: () => ({
        eq: (_col, userId) => ({
          maybeSingle: async () => ({ data: table === 'admin_users' && admins.includes(userId) && token.startsWith('valid') ? { user_id: userId, display_name: 'Store Owner' } : null, error: null }),
        }),
      }),
    }),
  })
  const rpcClient = { rpc: async (name, args) => ({ ...(rpc[name]?.(args) ?? { data: null, error: null }) }), from: () => ({ insert: async () => ({ error: insertError }) }) }
  return { public: rpcClient, service: rpc.place_order || insertError !== null ? rpcClient : null, forUser }
}

const session = (id) => ({ accessToken: `valid-${id}`, refreshToken: 'r', expiresAt: 1, user: { id, email: `${id}@example.com` } })

test('only users listed in admin_users can sign in; other sessions are revoked immediately', async () => {
  const revoked = []
  const authApi = { signIn: async (email) => (email === 'wrong@example.com' ? null : session(email.split('@')[0])), signOut: async (t) => revoked.push(t) }
  const auth = createAuthService({ authApi, gateway: fakeGateway({ admins: ['owner'] }) })
  const ok = await auth.login('owner@example.com', 'pw')
  assert.equal(ok.user.name, 'Store Owner')
  await assert.rejects(auth.login('customer@example.com', 'pw'), (e) => e.status === 403 && e.code === 'not_admin')
  assert.deepEqual(revoked, ['valid-customer'])
  await assert.rejects(auth.login('wrong@example.com', 'pw'), (e) => e.status === 401 && e.code === 'invalid_credentials')
})

test('every admin request re-checks the session with Supabase Auth and the allow-list', async () => {
  const authApi = { getUser: async (token) => (token.startsWith('valid-') ? { id: token.slice(6), email: 'x@example.com' } : null) }
  const auth = createAuthService({ authApi, gateway: fakeGateway({ admins: ['owner'] }) })
  const admin = await auth.verify('valid-owner')
  assert.equal(admin.id, 'owner')
  assert.ok(admin.db)
  await assert.rejects(auth.verify('valid-customer'), (e) => e.status === 403)
  await assert.rejects(auth.verify('signed-out-token'), (e) => e.status === 401 && e.code === 'session_expired')
})

/** Supabase Auth stand-in for the admin's own account: one admin, owner@example.com, password "Right-Pass-2026". */
function fakeAccountAuthApi({ email = 'owner@example.com', autoconfirm = true, updateError = null, otherUserFor = null } = {}) {
  const seen = { signIns: [], signedOut: [], updates: [] }
  const api = {
    seen,
    signInWithReason: async (address, password) => {
      seen.signIns.push(address)
      if (password !== 'Right-Pass-2026') return { error: 'invalid_credentials' }
      const id = address === otherUserFor ? 'someone-else' : 'owner'
      const n = seen.signIns.length
      return { session: { accessToken: `fresh-${n}`, refreshToken: `fresh-refresh-${n}`, expiresAt: 2000000000, user: { id, email: address } } }
    },
    signOut: async (token) => seen.signedOut.push(token),
    getFullUser: async (token) => (token === 'current' ? { id: 'owner', email, new_email: autoconfirm ? undefined : 'pending@example.com' } : null),
    updateUser: async (token, changes, redirectTo) => {
      seen.updates.push([token, changes, redirectTo])
      if (updateError) return { error: updateError }
      if (changes.email) return { user: autoconfirm ? { id: 'owner', email: changes.email } : { id: 'owner', email, new_email: changes.email } }
      return { user: { id: 'owner', email } }
    },
  }
  return api
}
const owner = { id: 'owner', email: 'owner@example.com', name: 'Store Owner' }

test('admin account: the current email and a pending change come fresh from Supabase Auth', async () => {
  const auth = createAuthService({ authApi: fakeAccountAuthApi({ autoconfirm: false }), gateway: fakeGateway() })
  assert.deepEqual(await auth.account('current'), { account: { email: 'owner@example.com', pendingEmail: 'pending@example.com' } })
  await assert.rejects(auth.account('signed-out'), (e) => e.status === 401 && e.code === 'session_expired')
})

test('admin account: changing the email re-checks the current password and uses Supabase’s email-change flow', async () => {
  const authApi = fakeAccountAuthApi()
  const auth = createAuthService({ authApi, gateway: fakeGateway(), allowedOrigins: ['https://flonea.example'] })
  // Same address, wrong password: refused before Supabase changes anything.
  await assert.rejects(auth.changeEmail(owner, 'current', { email: 'owner@example.com', currentPassword: 'Right-Pass-2026' }), (e) => e.status === 400 && e.code === 'same_email' && e.extra.fields[0].path === 'email')
  await assert.rejects(auth.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'wrong' }), (e) => e.status === 400 && e.code === 'wrong_password' && e.extra.fields[0].path === 'currentPassword')
  assert.equal(authApi.seen.updates.length, 0)
  assert.deepEqual(authApi.seen.signIns, ['owner@example.com'], 'the password is checked against the signed-in admin’s own address')

  // Email confirmation off (this project): the change applies at once; the extra check session is ended.
  const done = await auth.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026', redirectTo: 'https://flonea.example/admin/settings?x=1' })
  assert.deepEqual(done, { account: { email: 'new@example.com', pendingEmail: '' }, confirmationRequired: false })
  assert.deepEqual(authApi.seen.updates.at(-1), ['current', { email: 'new@example.com' }, 'https://flonea.example/admin/settings'])
  assert.deepEqual(authApi.seen.signedOut, ['fresh-2'])

  // Links may only return to an Admin page on an allowed origin.
  await auth.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026', redirectTo: 'https://evil.example/admin/settings' })
  assert.equal(authApi.seen.updates.at(-1)[2], undefined)
  await auth.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026', redirectTo: 'https://flonea.example/account/settings' })
  assert.equal(authApi.seen.updates.at(-1)[2], undefined)
})

test('admin account: with email confirmation on, the change waits for the link; Supabase refusals become clear messages', async () => {
  const pending = createAuthService({ authApi: fakeAccountAuthApi({ autoconfirm: false }), gateway: fakeGateway() })
  assert.deepEqual(await pending.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026' }), {
    account: { email: 'owner@example.com', pendingEmail: 'new@example.com' },
    confirmationRequired: true,
  })
  const taken = createAuthService({ authApi: fakeAccountAuthApi({ updateError: 'email_exists' }), gateway: fakeGateway() })
  await assert.rejects(taken.changeEmail(owner, 'current', { email: 'taken@example.com', currentPassword: 'Right-Pass-2026' }), (e) => e.status === 409 && e.code === 'email_taken' && e.extra.fields[0].path === 'email')
  const mailer = createAuthService({ authApi: fakeAccountAuthApi({ updateError: 'email_address_not_authorized' }), gateway: fakeGateway() })
  await assert.rejects(mailer.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026' }), (e) => e.code === 'email_unavailable' && /custom SMTP/.test(e.message))
})

test('admin account: a password change is made with a fresh session, which replaces this browser’s session', async () => {
  const authApi = fakeAccountAuthApi()
  const auth = createAuthService({ authApi, gateway: fakeGateway() })
  await assert.rejects(auth.changePassword(owner, { currentPassword: 'wrong', newPassword: 'New-Linen-Pass-9' }), (e) => e.status === 400 && e.code === 'wrong_password')
  assert.equal(authApi.seen.updates.length, 0, 'nothing is changed without the right current password')

  const { session } = await auth.changePassword(owner, { currentPassword: 'Right-Pass-2026', newPassword: 'New-Linen-Pass-9' })
  // Supabase keeps the session that made the change and signs out every other one, so the change is
  // made with the fresh session from the password check and that session is handed back.
  assert.deepEqual(authApi.seen.updates.at(-1), ['fresh-2', { password: 'New-Linen-Pass-9' }, undefined])
  assert.deepEqual(session, { accessToken: 'fresh-2', refreshToken: 'fresh-refresh-2', expiresAt: 2000000000, user: { id: 'owner', email: 'owner@example.com', name: 'Store Owner' } })
  assert.deepEqual(authApi.seen.signedOut, [], 'the new session is kept')
  assert.equal(JSON.stringify(session).includes('New-Linen-Pass-9'), false)

  // Refused by Supabase: the extra session is ended and the admin keeps the current one.
  for (const [code, expected] of [['weak_password', 'weak_password'], ['same_password', 'same_password'], ['reauthentication_needed', 'reauthentication_needed']]) {
    const refusing = fakeAccountAuthApi({ updateError: code })
    const service = createAuthService({ authApi: refusing, gateway: fakeGateway() })
    await assert.rejects(service.changePassword(owner, { currentPassword: 'Right-Pass-2026', newPassword: 'New-Linen-Pass-9' }), (e) => e.code === expected)
    assert.deepEqual(refusing.seen.signedOut, ['fresh-1'], code)
  }
})

test('admin account: a password check that signs in as another user is refused and that session ended', async () => {
  const authApi = fakeAccountAuthApi({ otherUserFor: 'owner@example.com' })
  const auth = createAuthService({ authApi, gateway: fakeGateway() })
  await assert.rejects(auth.changePassword(owner, { currentPassword: 'Right-Pass-2026', newPassword: 'New-Linen-Pass-9' }), (e) => e.status === 401 && e.code === 'session_expired')
  await assert.rejects(auth.changeEmail(owner, 'current', { email: 'new@example.com', currentPassword: 'Right-Pass-2026' }), (e) => e.status === 401)
  assert.equal(authApi.seen.updates.length, 0)
  assert.deepEqual(authApi.seen.signedOut, ['fresh-1', 'fresh-2'])
})

test('Supabase Auth REST client: wrong credentials → null, rate limits and outages → clear errors, no session kept', async () => {
  const replies = []
  const fetchImpl = async (url, init) => {
    replies.push([url, init.headers.apikey, init.headers.Authorization])
    const next = fetchImpl.next.shift()
    if (next === 'down') throw new Error('ECONNREFUSED')
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status })
  }
  fetchImpl.next = [
    { status: 400, body: { error: 'invalid_grant' } },
    { status: 200, body: { access_token: 'a', refresh_token: 'r', expires_at: 2000000000, user: { id: 'u', email: 'u@example.com' } } },
    { status: 429 },
    'down',
    { status: 401 },
  ]
  const api = createAuthApi({ url: 'https://p.supabase.co', publishableKey: 'sb_publishable_x', fetchImpl })
  assert.equal(await api.signIn('a@b.co', 'wrong'), null)
  assert.deepEqual(await api.signIn('a@b.co', 'right'), { accessToken: 'a', refreshToken: 'r', expiresAt: 2000000000, user: { id: 'u', email: 'u@example.com' } })
  await assert.rejects(api.refresh('r'), (e) => e.status === 429)
  await assert.rejects(api.getUser('t'), (e) => e.status === 503)
  assert.equal(await api.getUser('expired'), null)
  assert.equal(replies[0][0], 'https://p.supabase.co/auth/v1/token?grant_type=password')
  assert.equal(replies[0][1], 'sb_publishable_x')
  assert.equal(replies[4][2], 'Bearer expired')
})

test('checkout: orders need the service role; quotes and orders go to the database functions unchanged', async () => {
  const noSecret = createCheckoutService({ gateway: fakeGateway() })
  await assert.rejects(noSecret.placeOrder({}), (e) => e.status === 401 && e.code === 'auth_required')
  await assert.rejects(noSecret.placeOrder({}, { id: 'c1' }), (e) => e.status === 503 && e.code === 'checkout_unavailable')
  const seen = {}
  const gateway = fakeGateway({
    rpc: {
      quote_order: (args) => ((seen.quote = args), { data: { totals: { total: 98 } }, error: null }),
      place_order: (args) => ((seen.place = args), { data: { orderNumber: 'FL100001', duplicate: false }, error: null }),
    },
  })
  const checkout = createCheckoutService({ gateway })
  assert.deepEqual(await checkout.quote({ lines: [1], shippingMethodId: 'express' }), { totals: { total: 98 } })
  assert.deepEqual(seen.quote, { p_order: { lines: [1], shippingMethodId: 'express' } })
  // The owner always comes from the verified session, even if the body names someone else.
  assert.equal((await checkout.placeOrder({ checkoutToken: 't', customerId: 'someone-else' }, { id: 'c1' })).orderNumber, 'FL100001')
  assert.deepEqual(seen.place, { p_order: { checkoutToken: 't', customerId: 'c1' } })
  const failing = createCheckoutService({ gateway: fakeGateway({ rpc: { place_order: () => ({ data: null, error: { code: 'P0001', message: 'price_changed', details: 'Prices or availability changed while you were checking out. Your new total is 120.', hint: '' } }) } }) })
  await assert.rejects(failing.placeOrder({}, { id: 'c1' }), (e) => e.status === 422 && e.code === 'price_changed' && /new total/.test(e.message))
})

test('newsletter: duplicates are a quiet success, other failures are reported', async () => {
  assert.deepEqual(await createNewsletterService({ gateway: fakeGateway({ insertError: { code: '23505' } }) }).subscribe('a@b.co'), { subscribed: true })
  await assert.rejects(createNewsletterService({ gateway: fakeGateway({ insertError: { code: '42501' } }) }).subscribe('a@b.co'), (e) => e.status === 503)
  await assert.rejects(createNewsletterService({ gateway: fakeGateway() }).subscribe('a@b.co'), (e) => e.code === 'newsletter_unavailable')
})

test('the storefront cache is reused, shared between concurrent requests and cleared by Admin changes', async () => {
  let loads = 0
  const table = (rows) => {
    const q = { select: () => q, order: () => q, eq: () => q, range: async () => ({ data: rows, error: null, count: rows.length }), maybeSingle: async () => ({ data: null, error: null }), then: (r) => r({ data: rows, error: null }) }
    return q
  }
  const gateway = {
    public: {
      from: (name) => {
        if (name === 'collections') loads += 1
        return table([])
      },
    },
  }
  const sf = createStorefrontService({ gateway, cacheMs: 60_000 })
  const [a, b] = await Promise.all([sf.getStorefront(), sf.getStorefront()])
  assert.equal(a, b)
  assert.equal(loads, 1)
  await sf.getStorefront()
  assert.equal(loads, 1)
  sf.invalidate()
  await sf.getStorefront()
  assert.equal(loads, 2)
  assert.deepEqual(a.collections.map((c) => [c.id, c.enabled]), [['duvet-covers', false], ['pillows', false], ['bedding-sets', false]])
})

// ─── Store Attributes ─────────────────────────────────────────────────────────

test('Store Attributes: invalid input is refused before anything is read or written', async () => {
  const { createAdminService } = await import('../../src/services/adminService.js')
  const service = createAdminService({ storefront: { invalidate() {} }, logger: { warn() {} } })
  const admin = { id: 'u1', db: { from: () => assert.fail('no database access expected') } }
  await assert.rejects(service.updateAttribute(admin, 'colors', 'white', { attribute: { id: 'white', name: ' ', hex: 'white' } }), (e) => {
    const paths = e.extra.fields.map((f) => f.path)
    return e.status === 400 && paths.includes('attribute.name') && paths.includes('attribute.hex')
  })
  await assert.rejects(service.updateAttribute(admin, 'colors', 'white', { attribute: { id: 'black', name: 'Black', hex: '#000000' } }), (e) => e.status === 400 && e.code === 'id_mismatch')
  await assert.rejects(service.createAttribute(admin, 'sizes', { attribute: { id: 'xl', name: 'XL', width: 100 } }), (e) => e.status === 400 && e.extra.fields.some((f) => f.path === 'attribute.width'))
})

test('customer accounts: orders are read as the customer and filtered by the verified id', async () => {
  const { createAccountService, mapCustomerOrder } = await import('../../src/services/accountService.js')
  const filters = []
  const row = { id: 'o1', order_number: 'FL100001', created_at: '2026-11-18T10:00:00Z', status: 'shipped', customer_email: 'c@x.co', order_items: [], subtotal: 10, total: 10 }
  const query = {
    select: () => query,
    eq: (col, val) => (filters.push([col, val]), query),
    order: () => query,
    limit: async () => ({ data: [row], error: null }),
    maybeSingle: async () => ({ data: filters.some(([c, v]) => c === 'customer_id' && v === 'c1') ? row : null, error: null }),
  }
  const db = { from: () => query, rpc: async () => ({ data: [{ status: 'placed', created_at: '2026-11-18T10:00:00Z' }, { status: 'placed', created_at: '2026-11-18T10:05:00Z' }, { status: 'shipped', created_at: '2026-11-19T09:00:00Z' }], error: null }) }
  const service = createAccountService({ authApi: {}, gateway: {} })
  const { orders } = await service.listOrders({ id: 'c1', db })
  assert.deepEqual(filters[0], ['customer_id', 'c1'])
  assert.equal(orders[0].number, 'FL100001')
  const { order } = await service.getOrder({ id: 'c1', db }, 'o1')
  assert.deepEqual(order.history.map((h) => h.status), ['placed', 'shipped'])
  assert.equal(order.history[0].note, undefined)
  filters.length = 0
  await assert.rejects(service.getOrder({ id: 'intruder', db }, 'o1'), (e) => e.status === 404 && e.code === 'order_not_found')
  assert.equal(mapCustomerOrder(row).sample, undefined)
})

test('customer accounts: duplicates, unconfirmed e-mail, wrong current password and unsafe redirects', async () => {
  const { createAccountService } = await import('../../src/services/accountService.js')
  const seen = {}
  const authApi = {
    signUp: async (args) => ((seen.signUp = args), args.email === 'taken@x.co' ? { error: 'user_already_exists' } : { confirmationRequired: true }),
    signInWithReason: async (email, password) => (password === 'right1234' ? { session: { accessToken: 'tmp' } } : { error: email === 'new@x.co' ? 'email_not_confirmed' : 'invalid_credentials' }),
    signOut: async (t) => (seen.signedOut = t),
    updateUser: async (token, changes) => ((seen.update = [token, changes]), { user: { id: 'c1', email: 'c@x.co' } }),
    recover: async (email, redirectTo) => (seen.recover = redirectTo),
  }
  const service = createAccountService({ authApi, gateway: {}, allowedOrigins: ['https://flonea.example'] })
  await assert.rejects(service.register({ fullName: 'T', email: 'taken@x.co', password: 'x' }), (e) => e.status === 409 && e.code === 'email_taken')
  assert.deepEqual(await service.register({ fullName: 'N', email: 'n@x.co', password: 'x', redirectTo: 'https://evil.example/login' }), { confirmationRequired: true, email: 'n@x.co' })
  assert.equal(seen.signUp.redirectTo, undefined)
  assert.deepEqual(seen.signUp.data, { full_name: 'N' })
  await service.forgotPassword('a@x.co', 'https://flonea.example/reset-password?next=//evil')
  assert.equal(seen.recover, 'https://flonea.example/reset-password')
  await assert.rejects(service.login('new@x.co', 'nope'), (e) => e.status === 403 && e.code === 'email_not_confirmed')
  await assert.rejects(service.login('c@x.co', 'nope'), (e) => e.status === 401)
  const customer = { id: 'c1', email: 'c@x.co', token: 'session' }
  await assert.rejects(service.changePassword(customer, { currentPassword: 'wrong', newPassword: 'linen2026' }), (e) => e.code === 'wrong_password')
  assert.equal(seen.update, undefined)
  await service.changePassword(customer, { currentPassword: 'right1234', newPassword: 'linen2026' })
  assert.equal(seen.signedOut, 'tmp')
  assert.deepEqual(seen.update, ['session', { password: 'linen2026' }])
})

test('Supabase limits and refused addresses become clear messages (never a silent retry)', async () => {
  let calls = 0
  const reply = (status, body) => async () => (calls++, { ok: status < 400, status, json: async () => body })
  const emailLimit = createAuthApi({ url: 'https://p.supabase.co', publishableKey: 'k', fetchImpl: reply(429, { error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' }) })
  await assert.rejects(emailLimit.signUp({ email: 'a@b.co', password: 'x' }), (e) => e.status === 429 && e.code === 'email_rate_limited' && /about an hour/.test(e.message))
  assert.equal(calls, 1)
  const requestLimit = createAuthApi({ url: 'https://p.supabase.co', publishableKey: 'k', fetchImpl: reply(429, { error_code: 'over_request_rate_limit' }) })
  await assert.rejects(requestLimit.signUp({ email: 'a@b.co', password: 'x' }), (e) => e.code === 'too_many_attempts')
  const { createAccountService } = await import('../../src/services/accountService.js')
  const refused = createAccountService({ authApi: { signUp: async () => ({ error: 'email_address_invalid' }) }, gateway: {} })
  await assert.rejects(refused.register({ fullName: 'A', email: 'a@b.co', password: 'x' }), (e) => e.status === 400 && e.extra.fields[0].path === 'email')
})

test('storefront cache: refreshed in the background before it expires, never served past its lifetime', async () => {
  let loads = 0
  const table = (rows) => {
    const q = { select: () => q, order: () => q, eq: () => q, range: async () => ({ data: rows, error: null, count: rows.length }), maybeSingle: async () => ({ data: null, error: null }), then: (r) => r({ data: rows, error: null }) }
    return q
  }
  const gateway = { public: { from: (name) => ((loads += name === 'collections' ? 1 : 0), table([])) } }
  const sf = createStorefrontService({ gateway, cacheMs: 200 })
  const first = await sf.getStorefront()
  assert.equal(loads, 1)
  await new Promise((r) => setTimeout(r, 140)) // 70 % of the lifetime: served from cache, refresh starts
  assert.equal(await sf.getStorefront(), first)
  assert.equal(loads, 2)
  await new Promise((r) => setTimeout(r, 80)) // the first copy would have expired (>200 ms); the refreshed one is current
  const second = await sf.getStorefront()
  assert.notEqual(second, first)
  assert.equal(loads, 2)
})

test('storefront cache: a load that started before an Admin change is not handed to later requests', async () => {
  let release
  let loads = 0
  const gate = new Promise((r) => (release = r))
  const table = (rows) => {
    const q = { select: () => q, order: () => q, eq: () => q, range: async () => (await gate, { data: rows, error: null, count: rows.length }), maybeSingle: async () => ({ data: null, error: null }), then: (r) => r({ data: rows, error: null }) }
    return q
  }
  const gateway = { public: { from: (name) => ((loads += name === 'collections' ? 1 : 0), table([])) } }
  const sf = createStorefrontService({ gateway, cacheMs: 60_000 })
  const before = sf.getStorefront()
  sf.invalidate()
  const after = sf.getStorefront()
  assert.equal(loads, 2, 'a new load starts after the change')
  release()
  assert.notEqual(await before, await after)
})

test('a placed order clears the storefront cache (stock changed); a repeated submission does not', async () => {
  let cleared = 0
  const storefront = { invalidate: () => (cleared += 1) }
  let duplicate = false
  const gateway = fakeGateway({ rpc: { place_order: () => ({ data: { orderNumber: 'FL100001', duplicate }, error: null }) } })
  const checkout = createCheckoutService({ gateway, storefront })
  await checkout.placeOrder({ checkoutToken: 't' }, { id: 'c1' })
  assert.equal(cleared, 1)
  duplicate = true
  await checkout.placeOrder({ checkoutToken: 't' }, { id: 'c1' })
  assert.equal(cleared, 1)
})

test('catalog rows: products with embedded children become the same flat lists as separate reads', async () => {
  const { fetchCatalogRows, fetchCollectionRows } = await import('../../src/db/catalogRepo.js')
  const calls = []
  const result = (data) => {
    const q = { select: (s) => (calls.push(['select', s]), q), order: (c, o) => (calls.push(['order', c, o?.referencedTable ?? '']), q), eq: (c, v) => (calls.push(['eq', c, v]), q), range: async () => ({ data, error: null, count: data.length }) }
    return q
  }
  const products = [
    { id: 'a', name: 'A', materials: [{ product_id: 'a', id: 'cotton' }], colors: [{ product_id: 'a', id: 'white' }], sizes: [], variantSettings: [], restrictions: [], bundleComponents: [], related: [{ product_id: 'a', related_product_id: 'b', position: 0 }] },
    { id: 'b', name: 'B', materials: [{ product_id: 'b', id: 'linen' }], colors: [], sizes: [{ product_id: 'b', id: 'queen' }], variantSettings: [{ product_id: 'b', material_id: 'linen', color_id: 'sand', size_id: 'queen', stock: 3 }], restrictions: [], bundleComponents: [], related: [] },
  ]
  const rows = await fetchCatalogRows({ from: (t) => (calls.push(['from', t]), result(products)) }, { productId: 'b' })
  assert.deepEqual(rows.products, [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])
  assert.deepEqual(rows.materials.map((m) => m.id), ['cotton', 'linen'])
  assert.deepEqual(rows.variantSettings.map((v) => v.stock), [3])
  assert.equal(rows.related.length, 1)
  assert.ok(calls.some(([k, c, v]) => k === 'eq' && c === 'id' && v === 'b'), 'a single product is read by id')
  assert.ok(calls.find(([k]) => k === 'select')[1].includes('product_materials!product_materials_product_id_fkey(*)'))
  const cols = await fetchCollectionRows({ from: () => result([{ id: 'c1', name: 'C', collection_products: [{ collection_id: 'c1', product_id: 'a', position: 0 }] }]) })
  assert.deepEqual(cols, { collections: [{ id: 'c1', name: 'C' }], collectionProducts: [{ collection_id: 'c1', product_id: 'a', position: 0 }] })
})

test('storefront cache: an expired copy is served at once while a fresh one loads — never after an Admin change', async () => {
  let loads = 0
  let open = Promise.resolve()
  let release = () => {}
  const hold = () => (open = new Promise((r) => (release = r)))
  const table = (rows) => {
    const q = { select: () => q, order: () => q, eq: () => q, range: async () => (await open, { data: rows, error: null, count: rows.length }), maybeSingle: async () => ({ data: null, error: null }), then: (r) => r({ data: rows, error: null }) }
    return q
  }
  const gateway = { public: { from: (name) => ((loads += name === 'collections' ? 1 : 0), table([])) } }
  const sf = createStorefrontService({ gateway, cacheMs: 30, staleMs: 10_000 })
  const first = await sf.getStorefront()
  await new Promise((r) => setTimeout(r, 50)) // expired, but within the stale window
  hold() // the database is slow now
  const served = await sf.getStorefront()
  assert.equal(served, first, 'the previous copy is served without waiting')
  assert.equal(loads, 2, 'a background refresh started')
  sf.invalidate()
  const afterChange = sf.getStorefront()
  assert.equal(loads, 3, 'after an Admin change the next request loads fresh data instead of the old copy')
  release()
  assert.notEqual(await afterChange, first)
})

test('email confirmation off: signup returns a signed-in session and the profile right away', async () => {
  const user = { id: 'c9', email: 'new@x.co', user_metadata: { full_name: 'Nour Haddad' }, email_confirmed_at: '2026-11-19T10:00:00Z', identities: [{ id: 'i' }] }
  const reply = async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'a'.repeat(30), refresh_token: 'r'.repeat(20), expires_in: 3600, user }) })
  const api = createAuthApi({ url: 'https://p.supabase.co', publishableKey: 'k', fetchImpl: reply })
  const signed = await api.signUp({ email: 'new@x.co', password: 'linen2026', data: { full_name: 'Nour Haddad' } })
  assert.equal(signed.session.user.id, 'c9')
  const { createAccountService } = await import('../../src/services/accountService.js')
  const service = createAccountService({ authApi: api, gateway: {} })
  const result = await service.register({ fullName: 'Nour Haddad', email: 'new@x.co', password: 'linen2026' })
  assert.equal(result.confirmationRequired, undefined)
  assert.equal(result.session.accessToken, 'a'.repeat(30))
  assert.equal(result.session.user.fullName, 'Nour Haddad')
  assert.equal(result.session.user.emailConfirmed, true)
  // An address that already has an account is refused (Supabase answers 422 user_already_exists).
  const taken = createAuthApi({ url: 'https://p.supabase.co', publishableKey: 'k', fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({ error_code: 'user_already_exists' }) }) })
  await assert.rejects(createAccountService({ authApi: taken, gateway: {} }).register({ fullName: 'A', email: 'new@x.co', password: 'linen2026' }), (e) => e.status === 409 && e.code === 'email_taken')
})

test('image uploads: type from the bytes, size limit while streaming, optimized WebP copies, original kept', async () => {
  const sharp = (await import('sharp')).default
  const { Readable } = await import('node:stream')
  const { createUploadService, detectImage, receiveToFile, variantWidths, MAX_UPLOAD_BYTES, UPLOAD_BUCKET } = await import('../../src/services/uploadService.js')
  assert.equal(MAX_UPLOAD_BYTES, 50 * 1024 * 1024)
  assert.deepEqual(variantWidths(4000), [360, 540, 700, 1100, 1600])
  assert.deepEqual(variantWidths(900), [360, 540, 700, 900])
  assert.deepEqual(variantWidths(300), [300])
  assert.throws(() => detectImage(Buffer.from('<svg onload=alert(1)>')), (e) => e.status === 415)
  assert.throws(() => detectImage(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic')])), (e) => e.status === 415 && /HEIC/.test(e.message))
  assert.throws(() => detectImage(Buffer.from([0xff, 0xd8, 0xff]), MAX_UPLOAD_BYTES + 1), (e) => e.status === 413 && /50 MB/.test(e.message))

  // Streaming: the size is counted while receiving; over the limit stops with 413 and leaves no temp file.
  const req = (buf, headers = {}) => Object.assign(Readable.from([buf]), { headers })
  await assert.rejects(receiveToFile(req(Buffer.alloc(2048)), 1024), (e) => e.status === 413)
  await assert.rejects(receiveToFile(req(Buffer.alloc(10), { 'content-length': String(MAX_UPLOAD_BYTES + 1) })), (e) => e.status === 413)

  const jpeg = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#d8c8b8' } }).jpeg({ quality: 90 }).withMetadata({ orientation: 6 }).toBuffer()
  const stored = []
  const storage = (bucket) => ({
    upload: async (p, body, opts) => {
      const bytes = Buffer.isBuffer(body) ? body : Buffer.concat(await body.toArray())
      stored.push({ bucket, p, bytes, opts })
      return { error: null }
    },
    getPublicUrl: (p) => ({ data: { publicUrl: `https://p.supabase.co/storage/v1/object/public/${bucket}/${p}` } }),
    list: async () => ({ data: [] }),
    remove: async () => ({ error: null }),
  })
  const service = createUploadService({ gateway: { service: { storage: { from: storage } } }, now: () => new Date('2026-11-19T10:00:00Z') })
  const image = await service.uploadFromRequest({ id: 'admin' }, req(jpeg, { 'content-length': String(jpeg.length) }))
  const folder = image.path
  assert.match(folder, /^uploads\/2026\/11\/[0-9a-f-]{36}$/)
  assert.equal(image.url, `https://p.supabase.co/storage/v1/object/public/${UPLOAD_BUCKET}/${folder}/1600w.webp`)
  const original = stored.find((x) => x.p === `${folder}/original.jpg`)
  assert.ok(original && original.bytes.equals(jpeg), 'the original is stored byte for byte')
  assert.deepEqual(original.opts.upsert, false)
  // Rotated 90° by its EXIF orientation: 1600 px wide once upright, so copies up to 1600 (no enlargement).
  assert.equal(image.width, 1600)
  assert.deepEqual(image.variants, [360, 540, 700, 1100, 1600])
  for (const w of image.variants) {
    const copy = stored.find((x) => x.p === `${folder}/${w}w.webp`)
    const meta = await sharp(copy.bytes).metadata()
    assert.equal(meta.format, 'webp')
    assert.equal(meta.width, w)
    assert.equal(meta.height, Math.round((w * 2400) / 1600), 'aspect ratio kept (upright)')
    assert.equal(copy.opts.contentType, 'image/webp')
  }
  await assert.rejects(createUploadService({ gateway: { service: null } }).storeImage({ id: 'a' }, { head: jpeg.subarray(0, 16), size: jpeg.length, file: '' }), (e) => e.status === 503)
  await assert.rejects(service.removeImage({ id: 'a' }, 'https://evil.example/x.png'), (e) => e.status === 400)
  await assert.rejects(service.removeImage({ id: 'a' }, 'https://p.supabase.co/storage/v1/object/public/site-images/../../secret/1600w.webp'), (e) => e.status === 400)
  assert.deepEqual(await service.removeImage({ id: 'a' }, image.url), { removed: 0 })
})

test('hero video uploads: type from the bytes, 50 MB limit, new file per upload in site-videos, never overwritten', async () => {
  const { Readable } = await import('node:stream')
  const { createHash } = await import('node:crypto')
  const { createUploadService, detectVideo, MAX_VIDEO_BYTES, VIDEO_BUCKET } = await import('../../src/services/uploadService.js')
  assert.equal(VIDEO_BUCKET, 'site-videos')
  assert.equal(MAX_VIDEO_BYTES, 50 * 1024 * 1024)
  const box = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftyp'), Buffer.from(brand), Buffer.alloc(20)])
  assert.deepEqual(detectVideo(box('isom')), { type: 'video/mp4', ext: 'mp4' })
  assert.deepEqual(detectVideo(box('mp42')), { type: 'video/mp4', ext: 'mp4' })
  assert.deepEqual(detectVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2])), { type: 'video/webm', ext: 'webm' })
  assert.throws(() => detectVideo(box('qt  ')), (e) => e.status === 415 && /MP4/.test(e.message))
  assert.throws(() => detectVideo(box('heic')), (e) => e.status === 415)
  assert.throws(() => detectVideo(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), (e) => e.status === 415, 'a PNG renamed .mp4')
  assert.throws(() => detectVideo(Buffer.from('not really a video at all')), (e) => e.status === 415)
  assert.throws(() => detectVideo(box('isom'), MAX_VIDEO_BYTES + 1), (e) => e.status === 413 && /50 MB/.test(e.message))
  assert.throws(() => detectVideo(Buffer.alloc(0), 0), (e) => e.status === 400)

  const req = (buf, headers = {}) => Object.assign(Readable.from([buf]), { headers })
  const stored = []
  const removed = []
  let failWith = null
  const storage = (bucket) => ({
    upload: async (p, body, opts) => {
      const bytes = Buffer.concat(await body.toArray())
      if (failWith) return { error: { message: failWith } }
      stored.push({ bucket, p, bytes, opts })
      return { error: null }
    },
    getPublicUrl: (p) => ({ data: { publicUrl: `https://p.supabase.co/storage/v1/object/public/${bucket}/${p}` } }),
    remove: async (paths) => (removed.push(...paths), { error: null }),
  })
  const service = createUploadService({ gateway: { service: { storage: { from: storage } } }, now: () => new Date('2026-12-21T10:00:00Z') })
  const mp4 = box('isom')
  const a = await service.uploadVideoFromRequest({ id: 'admin' }, req(mp4, { 'content-length': String(mp4.length) }))
  assert.match(a.path, /^uploads\/2026\/12\/[0-9a-f-]{36}\/video\.mp4$/)
  assert.equal(a.url, `https://p.supabase.co/storage/v1/object/public/site-videos/${a.path}`)
  assert.equal(a.type, 'video/mp4')
  assert.equal(a.bytes, mp4.length)
  assert.equal(a.sha256, createHash('sha256').update(mp4).digest('hex'))
  assert.equal(stored[0].bucket, 'site-videos')
  assert.ok(stored[0].bytes.equals(mp4), 'stored byte for byte')
  assert.equal(stored[0].opts.upsert, false)
  assert.equal(stored[0].opts.contentType, 'video/mp4')
  const b = await service.uploadVideoFromRequest({ id: 'admin' }, req(mp4))
  assert.notEqual(a.path, b.path, 'a replacement is a new file; the old one is kept')

  assert.ok(service.isVideoUrl(a.url))
  assert.ok(!service.isVideoUrl(a.url.replace('site-videos', 'site-images')))
  assert.ok(!service.isVideoUrl('https://evil.example/storage/v1/object/public/site-videos/' + a.path))
  assert.ok(!service.isVideoUrl(`https://p.supabase.co/storage/v1/object/public/site-videos/uploads/../../secret/video.mp4`))
  assert.ok(!service.isVideoUrl('/videos/hero-video.mp4'))

  await assert.rejects(service.uploadVideoFromRequest({ id: 'admin' }, req(Buffer.from('<html>'))), (e) => e.status === 415)
  await assert.rejects(service.uploadVideoFromRequest({ id: 'admin' }, req(Buffer.alloc(10), { 'content-length': String(MAX_VIDEO_BYTES + 1) })), (e) => e.status === 413)
  failWith = 'Bucket not found'
  await assert.rejects(service.uploadVideoFromRequest({ id: 'admin' }, req(mp4)), (e) => e.status === 503)
  failWith = 'network down'
  await assert.rejects(service.uploadVideoFromRequest({ id: 'admin' }, req(mp4)), (e) => e.status === 502 && /has not been changed/.test(e.message))
  assert.equal(removed.length, 2, 'a failed upload removes any partial file')
  await assert.rejects(createUploadService({ gateway: { service: null } }).uploadVideoFromRequest({ id: 'a' }, req(mp4)), (e) => e.status === 503)
})
