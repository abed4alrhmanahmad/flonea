/**
 * Supabase Auth (GoTrue) REST calls, made directly so no session is ever kept in server memory.
 *   signIn   POST /auth/v1/token?grant_type=password
 *   refresh  POST /auth/v1/token?grant_type=refresh_token
 *   getUser  GET  /auth/v1/user        (validates the JWT AND that its session still exists, so
 *                                       a signed-out token stops working immediately)
 *   signOut  POST /auth/v1/logout?scope=local
 */
import { HttpError } from './errors.js'

const TIMEOUT_MS = 10_000

export function createAuthApi({ url, publishableKey, fetchImpl = globalThis.fetch }) {
  const base = `${url}/auth/v1`

  async function call(path, { method = 'POST', body, token } = {}) {
    let response
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: { apikey: publishableKey, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw new HttpError(503, 'auth_unavailable', 'Sign-in is not available right now. Please try again in a moment.')
    }
    const data = await response.json().catch(() => ({}))
    if (response.status === 429) {
      // Supabase's e-mail sending limit (built-in mailer: a few e-mails per hour for the whole project).
      if (String(data?.error_code ?? '') === 'over_email_send_rate_limit') {
        throw new HttpError(429, 'email_rate_limited', 'We can’t send any more emails right now — the store’s hourly email limit was reached. Please try again in about an hour.')
      }
      throw new HttpError(429, 'too_many_attempts', 'Too many attempts. Please wait a few minutes and try again.')
    }
    if (response.status >= 500) throw new HttpError(503, 'auth_unavailable', 'Sign-in is not available right now. Please try again in a moment.')
    return { ok: response.ok, status: response.status, data }
  }

  const toSession = (data) =>
    data?.access_token && data?.refresh_token && data?.user?.id
      ? {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt: Number(data.expires_at) || Math.floor(Date.now() / 1000) + Number(data.expires_in || 3600),
          user: { id: data.user.id, email: data.user.email ?? '' },
        }
      : null

  const withRedirect = (path, redirectTo) => (redirectTo ? `${path}${path.includes('?') ? '&' : '?'}redirect_to=${encodeURIComponent(redirectTo)}` : path)
  const errorCode = (data) => String(data?.error_code ?? data?.code ?? data?.error ?? '')

  return {
    // ─── Accounts (customers; the Admin also uses these for its own email and password) ───
    /**
     * Creates an account. Returns { session } when e-mail confirmation is off, { confirmationRequired } when
     * a confirmation e-mail was sent, or { error: code } (e.g. 'user_already_exists', 'weak_password').
     */
    async signUp({ email, password, data, redirectTo }) {
      const result = await call(withRedirect('/signup', redirectTo), { body: { email, password, data } })
      if (!result.ok) return { error: errorCode(result.data) || 'signup_failed', message: String(result.data?.msg ?? result.data?.message ?? '') }
      const session = toSession(result.data)
      if (session) return { session, user: result.data.user }
      const user = result.data?.user ?? result.data
      // With confirmation on, an already registered address gets an obfuscated user without identities.
      if (Array.isArray(user?.identities) && user.identities.length === 0) return { error: 'user_already_exists' }
      return { confirmationRequired: true }
    },
    /** Like signIn, but says why it failed: { session, user } or { error: 'invalid_credentials' | 'email_not_confirmed' }. */
    async signInWithReason(email, password) {
      const result = await call('/token?grant_type=password', { body: { email, password } })
      const session = result.ok ? toSession(result.data) : null
      if (session) return { session, user: result.data.user }
      return { error: errorCode(result.data) === 'email_not_confirmed' ? 'email_not_confirmed' : 'invalid_credentials' }
    },
    /** Like refresh, but also returns the full user. */
    async refreshWithUser(refreshToken) {
      const result = await call('/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } })
      const session = result.ok ? toSession(result.data) : null
      return session ? { session, user: result.data.user } : null
    },
    /** Sends a password-reset e-mail. Never reveals whether the address has an account. */
    async recover(email, redirectTo) {
      await call(withRedirect('/recover', redirectTo), { body: { email } })
    },
    /** The full Supabase user (metadata, confirmation, pending e-mail) for a valid token, otherwise null. */
    async getFullUser(accessToken) {
      const result = await call('/user', { method: 'GET', token: accessToken })
      return result.ok && result.data?.id ? result.data : null
    },
    /** Updates the signed-in user's e-mail, password or metadata: { user } or { error: code, message }. */
    async updateUser(accessToken, changes, redirectTo) {
      const result = await call(withRedirect('/user', redirectTo), { method: 'PUT', token: accessToken, body: changes })
      if (result.ok && result.data?.id) return { user: result.data }
      if (result.status === 401 || result.status === 403) return { error: 'session_expired' }
      return { error: errorCode(result.data) || 'update_failed', message: String(result.data?.msg ?? result.data?.message ?? '') }
    },

    // ─── Admin (unchanged) ─────────────────────────────────────────────────────
    /** Returns a session, or null for wrong / unconfirmed credentials (never says which). */
    async signIn(email, password) {
      const result = await call('/token?grant_type=password', { body: { email, password } })
      return result.ok ? toSession(result.data) : null
    },
    /** Returns a new session, or null when the refresh token is invalid, used or revoked. */
    async refresh(refreshToken) {
      const result = await call('/token?grant_type=refresh_token', { body: { refresh_token: refreshToken } })
      return result.ok ? toSession(result.data) : null
    },
    /** Returns { id, email } for a valid, still-signed-in access token, otherwise null. */
    async getUser(accessToken) {
      const result = await call('/user', { method: 'GET', token: accessToken })
      return result.ok && result.data?.id ? { id: result.data.id, email: result.data.email ?? '' } : null
    },
    /** Ends this session (revokes its refresh token). Errors are ignored: signing out always succeeds locally. */
    async signOut(accessToken) {
      try {
        await call('/logout?scope=local', { token: accessToken })
      } catch {
        // ignore
      }
    },
  }
}
