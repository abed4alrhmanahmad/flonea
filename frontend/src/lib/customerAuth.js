/**
 * Customer accounts (storefront). Completely separate from the Admin session (admin/auth/apiAuthProvider.js):
 * its own storage key, its own API routes (/api/account/*), and a customer session never opens the Admin.
 *
 * Sign-in goes through the FLONEA API, which talks to Supabase Auth. The browser keeps the Supabase
 * session (access + refresh token, never the password) in localStorage so customers stay signed in, and
 * the API verifies the access token with Supabase on every request — this browser state grants nothing
 * by itself.
 */
import { ApiError, request } from './api.js'
import { claimPendingCustomizations } from './customization.js'
import { readStorage, removeStorage, STORAGE_KEYS, writeStorage } from './storage.js'

const REFRESH_MARGIN_S = 90
const listeners = new Set()
let refreshing = null

const isSession = (s) => typeof s?.accessToken === 'string' && typeof s.refreshToken === 'string' && Number.isFinite(s.expiresAt) && typeof s.user?.id === 'string'

let memory = typeof window === 'undefined' ? null : load()

function load() {
  const s = readStorage(STORAGE_KEYS.customerSession, null)
  return isSession(s) ? s : null
}

const notify = () => {
  for (const fn of listeners) fn()
}

function store(session) {
  memory = session
  if (session) writeStorage(STORAGE_KEYS.customerSession, session)
  else removeStorage(STORAGE_KEYS.customerSession)
  notify()
  // Every sign-in path lands here, so this is the one place a guest's approved AI designs are
  // transferred to the account. Deliberately not awaited: a design that cannot be claimed must not
  // block signing in, and checkout refuses an unclaimed design with a clear message anyway.
  if (session?.accessToken) {
    claimPendingCustomizations(session.accessToken).catch(() => {})
  }
}

/** The signed-in customer's profile (no tokens), or null. Stable between changes (for useSyncExternalStore). */
export const getCustomer = () => memory?.user ?? null

export function subscribeCustomer(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** A valid access token (refreshed shortly before it expires), or null when signed out. */
export async function getAccessToken() {
  const s = memory
  if (!s) return null
  if (s.expiresAt - REFRESH_MARGIN_S > Date.now() / 1000) return s.accessToken
  refreshing ??= request('/account/session/refresh', { method: 'POST', body: { refreshToken: s.refreshToken } })
    .then(({ session }) => {
      store(session)
      return session.accessToken
    })
    .catch((error) => {
      // Only a refused refresh ends the session; a network blip keeps it for the next attempt.
      if (error.status === 401 || error.status === 403) store(null)
      return null
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

/** Signed-in request to /api/account/* (or another customer-only route such as POST /orders). */
export async function customerRequest(path, options = {}) {
  const token = await getAccessToken()
  if (!token) throw new ApiError(401, 'auth_required', 'Please sign in to continue.')
  try {
    return await request(path, { ...options, token })
  } catch (error) {
    if (error.status === 401) store(null)
    throw error
  }
}

export async function signIn(email, password) {
  const { session } = await request('/account/session', { method: 'POST', body: { email: String(email ?? '').trim(), password } })
  store(session)
  return session.user
}

/** Resolves { user } when signed in straight away, or { confirmationRequired, email } when a confirmation e-mail was sent. */
export async function register({ fullName, email, password }) {
  const result = await request('/account/register', { method: 'POST', body: { fullName, email: String(email ?? '').trim(), password, redirectTo: returnUrl('/login') } })
  if (result.session) {
    store(result.session)
    return { user: result.session.user }
  }
  return { confirmationRequired: true, email: result.email }
}

let signedOutAt = 0
/** True right after the customer chose to log out (account pages then go home, not to sign-in). */
export const justSignedOut = () => Date.now() - signedOutAt < 3000

export function signOut() {
  const s = memory
  signedOutAt = Date.now()
  store(null)
  if (s?.accessToken) request('/account/session', { method: 'DELETE', token: s.accessToken }).catch(() => {})
}

/** Replaces the cached profile after the API returned a newer one (profile or e-mail change). */
export function updateCustomer(user) {
  if (memory && user?.id === memory.user.id) store({ ...memory, user })
}

/**
 * Supabase e-mail links (confirm sign-up, reset password, confirm new e-mail) return to the site with the
 * session in the URL fragment. Reads and removes it. Returns { tokens, type } | { error } | null.
 * The fragment is captured once when the page loads (and removed from the address bar straight away, so
 * tokens never stay in the URL or history); pages read it with readAuthFragment() and mark it handled.
 */
function parseAuthFragment(hash) {
  if (!hash || hash.length < 2) return null
  const params = new URLSearchParams(hash.slice(1))
  if (params.get('error_code') || params.get('error_description')) {
    const code = params.get('error_code') ?? ''
    return { error: code === 'otp_expired' ? 'This link has expired or was already used.' : params.get('error_description') || 'This link is not valid.' }
  }
  const accessToken = params.get('access_token')
  const refreshToken = params.get('refresh_token')
  if (accessToken && refreshToken) {
    const expiresAt = Number(params.get('expires_at')) || Math.floor(Date.now() / 1000) + (Number(params.get('expires_in')) || 3600)
    return { type: params.get('type') ?? '', tokens: { accessToken, refreshToken, expiresAt } }
  }
  // Secure e-mail change: the first of the two links only says "now confirm the other one".
  if (params.get('message')) return { message: params.get('message') }
  return null
}

let pendingFragment = null
if (typeof window !== 'undefined') {
  // A link that returns to the Admin (an admin confirming a new email address) is the Admin's to handle
  // (admin/auth/adminLink.js): it is never read here, so it can't become a storefront session.
  pendingFragment = /^\/admin(\/|$)/.test(window.location.pathname) ? null : parseAuthFragment(window.location.hash)
  if (pendingFragment) {
    // Supabase falls back to the Site URL (/) when a redirect isn't allowed: send each link type to its page.
    const home = { recovery: '/reset-password', signup: '/login', invite: '/login', magiclink: '/login', email_change: '/account/settings' }[pendingFragment.type]
    pendingFragment.path = home ?? window.location.pathname
    const search = pendingFragment.path === window.location.pathname ? window.location.search : ''
    window.history.replaceState(window.history.state, '', pendingFragment.path + search)
  }
}

/** The e-mail link result for the current page, if any: { tokens, type } | { error } | { message } | null. */
export function readAuthFragment() {
  if (!pendingFragment || typeof window === 'undefined' || pendingFragment.path !== window.location.pathname) return null
  return pendingFragment
}

/** Marks the e-mail link result as handled (it isn't offered again). */
export function clearAuthFragment() {
  pendingFragment = null
}

/** Signs in with tokens from an e-mail link (the API checks them and returns the profile). */
export async function adoptTokens(tokens) {
  const { user } = await request('/account/me', { token: tokens.accessToken })
  store({ ...tokens, user })
  return user
}

/** Absolute URL of a page on this site, for links in e-mails (the API only accepts allowed origins). */
export const returnUrl = (path) => (typeof window === 'undefined' ? undefined : `${window.location.origin}${path}`)

// ─── Where to go after signing in ───────────────────────────────────────────────

/** Only same-site paths (never //host or a full URL). */
export const safeNext = (value) => (typeof value === 'string' && /^\/(?![/\\])/.test(value) && !value.startsWith('/admin') ? value : null)

/** Remembers the page to return to (e.g. /checkout) across the e-mail confirmation round trip. */
export function rememberNext(path) {
  // A later attempt without a destination (e.g. retrying from /register) keeps the earlier one.
  const next = safeNext(path)
  if (next) writeStorage(STORAGE_KEYS.authNext, { path: next, at: Date.now() })
}

export function takeRememberedNext() {
  const saved = readStorage(STORAGE_KEYS.authNext, null)
  removeStorage(STORAGE_KEYS.authNext)
  // Valid for a day: long enough to find the confirmation e-mail.
  return saved && Date.now() - saved.at < 24 * 3600 * 1000 ? safeNext(saved.path) : null
}

if (typeof window !== 'undefined') {
  // Signing in or out in another tab applies here too.
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === STORAGE_KEYS.customerSession) {
      memory = load()
      notify()
    }
  })
}

// ─── Account API (signed in) ────────────────────────────────────────────────────

export const accountApi = {
  me: () => customerRequest('/account/me'),
  orders: () => customerRequest('/account/orders'),
  order: (id) => customerRequest(`/account/orders/${encodeURIComponent(id)}`),
  updateProfile: (profile) => customerRequest('/account/profile', { method: 'PUT', body: profile }),
  changeEmail: (email) => customerRequest('/account/email', { method: 'PUT', body: { email, redirectTo: returnUrl('/account/settings') } }),
  changePassword: (currentPassword, newPassword) => customerRequest('/account/password', { method: 'PUT', body: { currentPassword, newPassword } }),
  /** Places the order for the signed-in customer. The same checkoutToken never creates a second order. */
  placeOrder: (order) => customerRequest('/orders', { method: 'POST', body: order, timeoutMs: 45000 }),
  forgotPassword: (email) => request('/account/password/forgot', { method: 'POST', body: { email: String(email ?? '').trim(), redirectTo: returnUrl('/reset-password') } }),
  resetPassword: (recoveryToken, password) => request('/account/password/reset', { method: 'POST', body: { password }, token: recoveryToken }),
}
