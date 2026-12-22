/**
 * Admin authentication with Supabase Auth, through the FLONEA API.
 *
 * Signing in sends the email and password to the API (POST /api/admin/session), which checks them with
 * Supabase Auth AND requires the account to be listed in public.admin_users. The API returns a Supabase
 * session (access + refresh token). It is kept in sessionStorage — or localStorage with "Remember me" —
 * and the password is never stored. Every Admin request carries the access token and the API verifies it
 * with Supabase each time, so this browser state is not what grants access: the server is.
 *
 * Interface used by AdminAuthContext: { id, label, isAvailable, signIn, getSession, signOut, onChange,
 * getAccessToken }, plus the signed-in admin's own account for Admin → Settings: { getAccount,
 * changeEmail, changePassword }. Passwords are only sent to the API — never stored.
 */
import { adminRequest, request, setAdminTokenSource } from '../../lib/api.js'
import { STORAGE_KEYS } from '../../lib/storage.js'
import { parseAdminAuthLink } from '../lib/account.js'
import { takeAdminLinkFragment } from './adminLink.js'

const REFRESH_MARGIN_S = 90
const listeners = new Set()
let refreshing = null

function storage(kind) {
  try {
    return kind === 'local' ? window.localStorage : window.sessionStorage
  } catch {
    return null
  }
}

function readStored() {
  for (const kind of ['session', 'local']) {
    try {
      const raw = storage(kind)?.getItem(STORAGE_KEYS.adminSession)
      if (!raw) continue
      const s = JSON.parse(raw)
      if (typeof s?.accessToken === 'string' && typeof s.refreshToken === 'string' && Number.isFinite(s.expiresAt) && typeof s.user?.email === 'string') return { ...s, remember: kind === 'local' }
    } catch {
      // ignore unreadable entries
    }
  }
  return null
}

function writeStored(session, remember) {
  const target = storage(remember ? 'local' : 'session')
  const other = storage(remember ? 'session' : 'local')
  try {
    other?.removeItem(STORAGE_KEYS.adminSession)
    target?.setItem(STORAGE_KEYS.adminSession, JSON.stringify({ ...session, signedInAt: session.signedInAt ?? new Date().toISOString() }))
  } catch {
    // Storage blocked: the session lasts until this page is reloaded.
  }
  memory = { ...session, remember }
}

function clearStored() {
  for (const kind of ['session', 'local']) {
    try {
      storage(kind)?.removeItem(STORAGE_KEYS.adminSession)
    } catch {
      // ignore
    }
  }
  memory = null
}

let memory = typeof window === 'undefined' ? null : readStored()

const current = () => memory ?? readStored()
const notify = () => {
  for (const fn of listeners) fn()
}

/** What the Admin UI shows about the signed-in person (no tokens). */
const toPublic = (s) =>
  s
    ? { provider: 'supabase', email: s.user.email, name: s.user.name || s.user.email, role: 'Store admin', signedInAt: s.signedInAt ?? null, expiresAt: null, remember: Boolean(s.remember) }
    : null

function endSession() {
  clearStored()
  notify()
}

/** Returns a valid access token, refreshing it shortly before it expires. Null when signed out. */
async function getAccessToken() {
  const s = current()
  if (!s) return null
  if (s.expiresAt - REFRESH_MARGIN_S > Date.now() / 1000) return s.accessToken
  refreshing ??= request('/admin/session/refresh', { method: 'POST', body: { refreshToken: s.refreshToken } })
    .then(({ session }) => {
      // Replaced meanwhile (a password change or a sign-in in another tab): keep the newer session.
      if (current()?.refreshToken !== s.refreshToken) return current()?.accessToken ?? null
      writeStored({ ...session, signedInAt: s.signedInAt }, s.remember)
      return session.accessToken
    })
    .catch((error) => {
      // A refusal for a session that has been replaced meanwhile says nothing about the newer one: use it.
      if (current()?.refreshToken !== s.refreshToken) return current()?.accessToken ?? null
      // Only a refused refresh ends the session; a network blip keeps it for the next attempt.
      if (error.status === 401 || error.status === 403) endSession()
      return null
    })
    .finally(() => {
      refreshing = null
    })
  return refreshing
}

export const apiAuthProvider = {
  id: 'supabase',
  label: 'FLONEA Admin',
  isAvailable: true,

  /** Resolves { ok: true, session } or { ok: false, error } with a message for the sign-in form. */
  async signIn({ email, password, remember = false }) {
    try {
      const { session } = await request('/admin/session', { method: 'POST', body: { email: String(email ?? '').trim(), password } })
      writeStored({ ...session, signedInAt: new Date().toISOString() }, remember)
      notify()
      return { ok: true, session: toPublic(current()) }
    } catch (error) {
      return { ok: false, error: error.message || 'Sign-in failed. Please try again.' }
    }
  },

  getSession: () => toPublic(current()),

  /** Ends the session on the server (revokes its refresh token) and in this browser. */
  signOut() {
    const s = current()
    endSession()
    if (s?.accessToken) request('/admin/session', { method: 'DELETE', token: s.accessToken }).catch(() => {})
  },

  /** Subscribes to sign-in / sign-out / expiry; returns an unsubscribe function. */
  onChange(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  },

  getAccessToken,

  // ─── The signed-in admin's own account (Admin → Settings) ─────────────────────

  /** Resolves { email, pendingEmail }, read fresh by the API from Supabase Auth. */
  async getAccount() {
    const { account } = await adminRequest('/account')
    keepEmail(account.email)
    return account
  },

  /**
   * Asks the API to change the sign-in email (it re-checks the current password). Resolves
   * { account: { email, pendingEmail }, confirmationRequired }.
   */
  async changeEmail({ email, confirmEmail, currentPassword }) {
    const redirectTo = typeof window === 'undefined' ? undefined : `${window.location.origin}/admin/settings`
    const result = await adminRequest('/account/email', { method: 'PUT', body: { email: String(email ?? '').trim(), confirmEmail: String(confirmEmail ?? '').trim(), currentPassword, redirectTo } })
    keepEmail(result.account.email)
    return result
  },

  /**
   * Asks the API to change the password (it re-checks the current one). Supabase then signs out every
   * other session of this admin, including the one this browser used, and the API answers with this
   * browser's new session, which replaces the old one here.
   */
  async changePassword({ currentPassword, newPassword, confirmPassword }) {
    const remember = Boolean(current()?.remember)
    const { session } = await adminRequest('/account/password', { method: 'PUT', body: { currentPassword, newPassword, confirmPassword } })
    writeStored({ ...session, signedInAt: new Date().toISOString() }, remember)
    notify()
  },
}

/** Shows the sign-in email the API reported (after a change, or one made on another device). */
function keepEmail(email) {
  const s = current()
  if (!s || !email || s.user.email === email) return
  // A name that was just the old address follows the new one.
  const name = !s.user.name || s.user.name === s.user.email ? email : s.user.name
  writeStored({ ...s, user: { ...s.user, email, name } }, s.remember)
  notify()
}

// Admin API calls use this session. A 401 for the token this browser holds now signs it out; a 401 for a
// token that has since been replaced (a request still in flight during a password change) does not.
setAdminTokenSource({
  getAccessToken,
  onUnauthorized: (token) => {
    if (!token || token === current()?.accessToken) endSession()
  },
})

/**
 * A Supabase email link that returned to an Admin page (an admin confirming a new email address). Its
 * fragment was taken out of the address bar as the site loaded (./adminLink.js) and is read here, once,
 * as the Admin loads. The link's own session is not used — the Admin is only ever signed in with a
 * password — so it is ended at once.
 */
let pendingLink = null
const link = parseAdminAuthLink(takeAdminLinkFragment() ?? '')
if (link) {
  if (link.accessToken) request('/admin/session', { method: 'DELETE', token: link.accessToken }).catch(() => {})
  pendingLink = link.kind === 'ignored' ? null : { kind: link.kind, message: link.message }
}

/** The result of an email link opened on this page load: { kind, message } or null. */
export const readAdminAuthLink = () => pendingLink

/** Marks the email-link result as shown. */
export function clearAdminAuthLink() {
  pendingLink = null
}

if (typeof window !== 'undefined') {
  // Signing in or out in another tab applies here too.
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === STORAGE_KEYS.adminSession) {
      memory = readStored()
      notify()
    }
  })
}
