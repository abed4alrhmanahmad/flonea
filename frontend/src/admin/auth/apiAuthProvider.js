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
 * getAccessToken }.
 */
import { request, setAdminTokenSource } from '../../lib/api.js'
import { STORAGE_KEYS } from '../../lib/storage.js'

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
      writeStored({ ...session, signedInAt: s.signedInAt }, s.remember)
      return session.accessToken
    })
    .catch((error) => {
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
}

// Admin API calls use this session; a 401 from the server signs this browser out.
setAdminTokenSource({ getAccessToken, onUnauthorized: endSession })

if (typeof window !== 'undefined') {
  // Signing in or out in another tab applies here too.
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === STORAGE_KEYS.adminSession) {
      memory = readStored()
      notify()
    }
  })
}
