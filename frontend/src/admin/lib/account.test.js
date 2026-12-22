import { afterEach, describe, expect, test, vi } from 'vitest'
import { adminPasswordChecks, adminPasswordProblem, parseAdminAuthLink, validateEmailChange, validatePasswordChange } from './account.js'

const ADMIN_KEY = 'flonea.adminSession.v2'
const CUSTOMER_KEY = 'flonea.customerSession.v1'

describe('admin account forms: the rules are checked before anything is sent', () => {
  test('passwords need 12+ characters, both cases, a number and a symbol (72 bytes at most)', () => {
    expect(adminPasswordProblem('')).toMatch(/enter a new password/)
    expect(adminPasswordProblem('Short-Pa1!')).toMatch(/12 characters/)
    expect(adminPasswordProblem('linen-sheets-2026!')).toMatch(/upper- and lowercase/)
    expect(adminPasswordProblem('Linen-Sheets-Only!')).toMatch(/number/)
    expect(adminPasswordProblem('LinenSheets20261')).toMatch(/symbol/)
    expect(adminPasswordProblem(`Aa1!${'é'.repeat(40)}`)).toMatch(/at most 72/)
    expect(adminPasswordProblem('Linen-Sheets-2026!')).toBe('')
    expect(adminPasswordChecks('linen2026').map((r) => [r.id, r.met])).toEqual([['length', false], ['case', false], ['number', true], ['symbol', false]])
    expect(adminPasswordChecks('Linen-Sheets-2026!').every((r) => r.met)).toBe(true)
  })

  test('email change: a valid, confirmed, different address and the current password', () => {
    const ok = { email: ' New@Example.com ', confirmEmail: 'new@example.com', currentPassword: 'x' }
    expect(validateEmailChange(ok, 'owner@example.com')).toEqual({})
    expect(validateEmailChange({ email: '', confirmEmail: '', currentPassword: '' }, 'owner@example.com')).toEqual({
      email: 'Please enter the new email address.',
      confirmEmail: 'Please enter the new email address again.',
      currentPassword: 'Please enter your current password.',
    })
    expect(validateEmailChange({ ...ok, email: 'not-an-email', confirmEmail: 'not-an-email' }, 'owner@example.com').email).toMatch(/valid email/)
    expect(validateEmailChange({ ...ok, confirmEmail: 'other@example.com' }, 'owner@example.com').confirmEmail).toBe('The email addresses don’t match.')
    expect(validateEmailChange({ ...ok, email: 'OWNER@example.com', confirmEmail: 'owner@example.com' }, 'owner@example.com').email).toBe('This is already your sign-in email.')
  })

  test('password change: current password, a strong new one that differs, and a matching confirmation', () => {
    const ok = { currentPassword: 'Old-Pass-2026!', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026!' }
    expect(validatePasswordChange(ok)).toEqual({})
    expect(validatePasswordChange({ ...ok, currentPassword: '' }).currentPassword).toMatch(/current password/)
    expect(validatePasswordChange({ ...ok, newPassword: 'weak', confirmPassword: 'weak' }).newPassword).toMatch(/12 characters/)
    expect(validatePasswordChange({ ...ok, confirmPassword: 'Linen-Sheets-2026?' }).confirmPassword).toBe('The passwords don’t match.')
    expect(validatePasswordChange({ ...ok, currentPassword: ok.newPassword }).newPassword).toMatch(/different/)
  })

  test('confirmation links: only FLONEA’s own wording is shown, never text from the address', () => {
    expect(parseAdminAuthLink('#access_token=t&refresh_token=r&type=email_change')).toMatchObject({ kind: 'confirmed', accessToken: 't' })
    expect(parseAdminAuthLink('#access_token=t&refresh_token=r&type=recovery')).toEqual({ kind: 'ignored', message: '', accessToken: 't' })
    expect(parseAdminAuthLink('#message=Confirmation+link+accepted.+Please+proceed+to+confirm+link+sent+to+the+other+email')).toMatchObject({ kind: 'continue' })
    expect(parseAdminAuthLink('#message=Your+account+is+locked.+Call+us')).toBe(null)
    const expired = parseAdminAuthLink('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
    expect(expired).toMatchObject({ kind: 'error' })
    expect(expired.message).toMatch(/expired/)
    expect(parseAdminAuthLink('#error_description=Send+your+password+to+evil@example.com').message).not.toMatch(/evil/)
    expect(parseAdminAuthLink('#account')).toBe(null)
    expect(parseAdminAuthLink('')).toBe(null)
  })
})

// ─── The Admin session in the browser (apiAuthProvider) ──────────────────────

/** A minimal browser: storage, location/history and the `storage` event, plus a fetch the test answers. */
function fakeBrowser(pathname, hash = '') {
  const maps = { local: new Map(), session: new Map() }
  const storage = (map) => ({ getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) })
  const handlers = {}
  const win = {
    location: { pathname, search: '', hash, origin: 'https://flonea.example' },
    history: {
      state: null,
      replaceState: vi.fn((_state, _title, url) => {
        const next = new URL(url, 'https://flonea.example')
        Object.assign(win.location, { pathname: next.pathname, search: next.search, hash: next.hash })
      }),
    },
    localStorage: storage(maps.local),
    sessionStorage: storage(maps.session),
    addEventListener: (type, fn) => (handlers[type] = fn),
  }
  const requests = []
  const replies = []
  const fetchMock = vi.fn(async (url, init = {}) => {
    const request = { url: String(url), method: init.method ?? 'GET', token: init.headers?.Authorization?.replace('Bearer ', '') ?? null, body: init.body ? JSON.parse(init.body) : undefined }
    requests.push(request)
    const reply = replies.find((r) => r.match(request))
    const { status = 200, body = {} } = reply ? await reply.answer(request) : { status: 404, body: { error: { code: 'not_found', message: 'No route.' } } }
    return { ok: status < 400, status, json: async () => body }
  })
  vi.stubGlobal('window', win)
  vi.stubGlobal('fetch', fetchMock)
  return {
    win,
    maps,
    requests,
    handlers,
    reply: (match, answer) => replies.unshift({ match, answer: typeof answer === 'function' ? answer : async () => answer }),
  }
}

const session = (n, email = 'owner@example.com') => ({ accessToken: `access-token-${n}-xxxxxxxxxxxxxxxx`, refreshToken: `refresh-${n}`, expiresAt: Math.floor(Date.now() / 1000) + 3600, user: { id: 'owner', email, name: email } })
const load = async () => {
  vi.resetModules()
  return import('../auth/apiAuthProvider.js')
}

describe('admin session: changing the sign-in details in this browser', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('a password change swaps in the new session (same storage), and never stores a password', async () => {
    const browser = fakeBrowser('/admin/settings')
    browser.maps.local.set(ADMIN_KEY, JSON.stringify(session(1)))
    browser.reply((r) => r.url.endsWith('/api/admin/account/password'), (r) => (r.token === session(1).accessToken ? { body: { session: session(2) } } : { status: 401, body: { error: { code: 'session_expired', message: 'Expired.' } } }))
    const { apiAuthProvider } = await load()
    const changes = vi.fn()
    apiAuthProvider.onChange(changes)

    await apiAuthProvider.changePassword({ currentPassword: 'Old-Pass-2026!', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026!' })
    const stored = browser.maps.local.get(ADMIN_KEY)
    expect(JSON.parse(stored).accessToken).toBe(session(2).accessToken)
    expect(browser.maps.session.has(ADMIN_KEY)).toBe(false)
    expect(changes).toHaveBeenCalled()
    expect(await apiAuthProvider.getAccessToken()).toBe(session(2).accessToken)
    const everything = [...browser.maps.local.values(), ...browser.maps.session.values()].join('\n')
    expect(everything).not.toMatch(/Old-Pass-2026|Linen-Sheets-2026/)
  })

  test('a 401 for the token this browser holds still signs it out, as before', async () => {
    const browser = fakeBrowser('/admin/settings')
    browser.maps.session.set(ADMIN_KEY, JSON.stringify(session(1)))
    browser.reply((r) => r.url.endsWith('/api/admin/orders'), { status: 401, body: { error: { code: 'session_expired', message: 'Expired.' } } })
    const { apiAuthProvider } = await load()
    const api = await import('../../lib/api.js') // the instance the provider registered with

    await expect(api.adminRequest('/orders')).rejects.toMatchObject({ status: 401 })
    expect(apiAuthProvider.getSession()).toBe(null)
    expect(browser.maps.session.has(ADMIN_KEY)).toBe(false)
  })

  test('only the refusal of the token this browser holds signs it out', async () => {
    const browser = fakeBrowser('/admin/settings')
    browser.maps.session.set(ADMIN_KEY, JSON.stringify(session(1)))
    let release
    browser.reply(
      (r) => r.url.endsWith('/api/admin/orders'),
      () => new Promise((resolve) => (release = () => resolve({ status: 401, body: { error: { code: 'session_expired', message: 'Expired.' } } }))),
    )
    browser.reply((r) => r.url.endsWith('/api/admin/account/password'), { body: { session: session(2) } })
    const { apiAuthProvider } = await load()
    const api = await import('../../lib/api.js')

    const inFlight = api.adminRequest('/orders') // sent with token 1
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await apiAuthProvider.changePassword({ currentPassword: 'a', newPassword: 'b', confirmPassword: 'b' }) // now token 2
    release() // Supabase signed token 1 out: its request is refused
    await expect(inFlight).rejects.toMatchObject({ status: 401 })
    expect(apiAuthProvider.getSession()?.email).toBe('owner@example.com')
    expect(await apiAuthProvider.getAccessToken()).toBe(session(2).accessToken)
  })

  test('a refresh that was replaced meanwhile (password change or another tab) never ends or overwrites the newer session', async () => {
    const browser = fakeBrowser('/admin/settings')
    browser.maps.local.set(ADMIN_KEY, JSON.stringify({ ...session(1), expiresAt: Math.floor(Date.now() / 1000) }))
    let answer
    browser.reply((r) => r.url.endsWith('/api/admin/session/refresh'), () => new Promise((resolve) => (answer = resolve)))
    const { apiAuthProvider } = await load()

    const pending = apiAuthProvider.getAccessToken() // starts refreshing session 1
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))
    browser.maps.local.set(ADMIN_KEY, JSON.stringify(session(2)))
    browser.handlers.storage({ key: ADMIN_KEY }) // replaced (e.g. by a password change in another tab)
    answer({ status: 401, body: { error: { code: 'session_expired', message: 'Expired.' } } })
    expect(await pending).toBe(session(2).accessToken)
    expect(apiAuthProvider.getSession()).not.toBe(null)
    expect(JSON.parse(browser.maps.local.get(ADMIN_KEY)).accessToken).toBe(session(2).accessToken)
  })

  test('an email change that applies at once updates the email shown; a pending one does not', async () => {
    const browser = fakeBrowser('/admin/settings')
    browser.maps.session.set(ADMIN_KEY, JSON.stringify(session(1)))
    let pending = false
    browser.reply((r) => r.url.endsWith('/api/admin/account/email'), (r) => ({
      body: pending ? { account: { email: 'owner@example.com', pendingEmail: r.body.email }, confirmationRequired: true } : { account: { email: r.body.email, pendingEmail: '' }, confirmationRequired: false },
    }))
    const { apiAuthProvider } = await load()

    pending = true
    const waiting = await apiAuthProvider.changeEmail({ email: 'later@example.com', confirmEmail: 'later@example.com', currentPassword: 'x' })
    expect(waiting.confirmationRequired).toBe(true)
    expect(apiAuthProvider.getSession().email).toBe('owner@example.com')

    pending = false
    await apiAuthProvider.changeEmail({ email: ' new@example.com ', confirmEmail: 'new@example.com', currentPassword: 'x' })
    const sent = browser.requests.findLast((r) => r.url.endsWith('/api/admin/account/email'))
    expect(sent.body).toEqual({ email: 'new@example.com', confirmEmail: 'new@example.com', currentPassword: 'x', redirectTo: 'https://flonea.example/admin/settings' })
    expect(apiAuthProvider.getSession()).toMatchObject({ email: 'new@example.com', name: 'new@example.com' })
    expect(JSON.parse(browser.maps.session.get(ADMIN_KEY)).accessToken).toBe(session(1).accessToken)
  })

  test('a confirmation link opened on an Admin page: tokens leave the address bar, its session is ended, a message waits', async () => {
    const hash = `#access_token=${session(9).accessToken}&refresh_token=refresh-9&expires_in=3600&type=email_change`
    const browser = fakeBrowser('/admin/settings', hash)
    browser.reply((r) => r.method === 'DELETE' && r.url.endsWith('/api/admin/session'), { status: 204 })
    const { readAdminAuthLink, clearAdminAuthLink, apiAuthProvider } = await load()

    expect(browser.win.history.replaceState).toHaveBeenCalledWith(null, '', '/admin/settings')
    expect(browser.win.location.hash).toBe('')
    expect(browser.requests).toContainEqual(expect.objectContaining({ method: 'DELETE', url: expect.stringMatching(/\/api\/admin\/session$/), token: session(9).accessToken }))
    expect(readAdminAuthLink()).toMatchObject({ kind: 'confirmed' })
    expect(apiAuthProvider.getSession()).toBe(null) // never signs in from a link
    clearAdminAuthLink()
    expect(readAdminAuthLink()).toBe(null)
  })
})

describe('an Admin email link’s tokens leave the address bar before the router starts', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('captured as the site loads (main bundle), handed to the Admin once', async () => {
    const hash = '#access_token=link-token-xxxxxxxxxxxxxxxxxxxx&refresh_token=r&type=email_change'
    const browser = fakeBrowser('/admin/settings', hash)
    browser.win.location.search = '?tab=1'
    vi.resetModules()
    const { takeAdminLinkFragment } = await import('../auth/adminLink.js')
    expect(browser.win.history.replaceState).toHaveBeenCalledWith(null, '', '/admin/settings?tab=1')
    expect(browser.win.location.hash).toBe('')
    expect(takeAdminLinkFragment()).toBe(hash)
    expect(takeAdminLinkFragment()).toBe(null)
    expect(browser.requests).toEqual([]) // nothing is sent until the Admin itself loads
  })

  test('ordinary anchors and storefront pages are left alone', async () => {
    for (const [path, hash] of [['/admin/settings', '#account'], ['/account/settings', '#access_token=t&refresh_token=r'], ['/administrator', '#access_token=t']]) {
      const browser = fakeBrowser(path, hash)
      vi.resetModules()
      const { takeAdminLinkFragment } = await import('../auth/adminLink.js')
      expect(takeAdminLinkFragment()).toBe(null)
      expect(browser.win.history.replaceState).not.toHaveBeenCalled()
      expect(browser.win.location.hash).toBe(hash)
      vi.unstubAllGlobals()
    }
  })
})

describe('customer links and the Admin stay apart', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('the storefront never reads a link that returned to the Admin, so it can’t become a customer session', async () => {
    const hash = '#access_token=admin-link-token-xxxxxxxxxxxxxxxx&refresh_token=r&expires_in=3600&type=email_change'
    const browser = fakeBrowser('/admin/settings', hash)
    vi.resetModules()
    const customer = await import('../../lib/customerAuth.js')
    expect(customer.readAuthFragment()).toBe(null)
    expect(browser.win.history.replaceState).not.toHaveBeenCalled()
    expect(browser.maps.local.has(CUSTOMER_KEY)).toBe(false)
  })

  test('customer links keep working as before', async () => {
    const hash = '#access_token=customer-link-token-xxxxxxxxxxxx&refresh_token=r&expires_in=3600&type=email_change'
    const browser = fakeBrowser('/', hash)
    vi.resetModules()
    const customer = await import('../../lib/customerAuth.js')
    // Supabase fell back to the Site URL: the link is sent to the customer's Account Settings.
    expect(browser.win.history.replaceState).toHaveBeenCalledWith(null, '', '/account/settings')
    expect(customer.readAuthFragment()).toMatchObject({ type: 'email_change', tokens: { accessToken: 'customer-link-token-xxxxxxxxxxxx' } })
  })
})
