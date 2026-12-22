/**
 * Admin authentication with Supabase Auth. Being signed in is not enough: the user must also be listed
 * in public.admin_users (the same allow-list RLS uses). Non-admin sign-ins are refused and their new
 * session is revoked straight away.
 *
 * The signed-in admin can also change their own sign-in email and password (Admin → Settings). Both
 * re-check the current password with Supabase Auth first, so a session left open on a borrowed device
 * cannot take the account over. Passwords are only passed on to Supabase — never stored or logged.
 */
import { badRequest, forbidden, HttpError, unauthorized } from '../lib/errors.js'
import { run } from '../db/query.js'

const NOT_ADMIN = 'This account does not have access to the FLONEA Admin.'
const EXPIRED = 'Your session has expired. Please sign in again.'
const WRONG_PASSWORD = 'Your current password is incorrect.'
/** Admin pages an email-confirmation link may return to (on an allowed origin). */
const RETURN_PATHS = new Set(['/admin/settings'])

/** Supabase Auth error codes → what the admin sees (status, code, message, form field). */
const ACCOUNT_ERRORS = {
  weak_password: [400, 'weak_password', 'This password has appeared in a data breach or is too easy to guess. Please choose a different one.', 'newPassword'],
  same_password: [400, 'same_password', 'Choose a password that is different from your current one.', 'newPassword'],
  email_exists: [409, 'email_taken', 'Another account already uses this email address.', 'email'],
  user_already_exists: [409, 'email_taken', 'Another account already uses this email address.', 'email'],
  email_address_invalid: [400, 'invalid_email', 'This address can’t receive email. Check it for typos or use another address.', 'email'],
  // The project's mailer refused the address (Supabase's built-in mailer only reaches the project's team).
  email_address_not_authorized: [503, 'email_unavailable', 'Supabase couldn’t send the confirmation email to this address. Its built-in mailer only delivers to the project’s team members — set up custom SMTP in Supabase or use another address.', 'email'],
  reauthentication_needed: [400, 'reauthentication_needed', 'For your security, please sign out, sign in again and retry.'],
  session_expired: [401, 'session_expired', EXPIRED],
}
const accountError = (code, fallback) => {
  const known = ACCOUNT_ERRORS[code]
  if (!known) return new HttpError(400, 'request_rejected', fallback)
  const [status, errorCode, message, field] = known
  return new HttpError(status, errorCode, message, field ? { fields: [{ path: field, message }] } : {})
}

/** What the Admin shows about its own account: the sign-in email and a change waiting for confirmation. */
const toAccount = (user) => ({ email: user?.email ?? '', pendingEmail: user?.new_email ?? '' })

export function createAuthService({ authApi, gateway, allowedOrigins = [] }) {
  async function adminProfile(accessToken, userId) {
    const db = gateway.forUser(accessToken)
    return run(db.from('admin_users').select('user_id, display_name').eq('user_id', userId).maybeSingle())
  }

  const toPublic = (session, profile) => ({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    user: { id: session.user.id, email: session.user.email, name: profile.display_name?.trim() || session.user.email },
  })

  /** A full URL on an allowed origin and an Admin page, or undefined (Supabase then uses its Site URL). */
  function safeRedirect(value) {
    if (!value) return undefined
    try {
      const url = new URL(value)
      return allowedOrigins.includes(url.origin) && RETURN_PATHS.has(url.pathname) ? `${url.origin}${url.pathname}` : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Re-checks the signed-in admin's current password by signing in with it (Supabase has no other way to
   * verify a password). Resolves the new, separate session that sign-in created; the caller ends it or uses it.
   */
  async function checkPassword(admin, password) {
    const check = await authApi.signInWithReason(admin.email, password)
    if (!check.session) throw badRequest('wrong_password', WRONG_PASSWORD, { fields: [{ path: 'currentPassword', message: WRONG_PASSWORD }] })
    if (check.session.user.id !== admin.id) {
      await authApi.signOut(check.session.accessToken)
      throw unauthorized('session_expired', EXPIRED)
    }
    return check.session
  }

  return {
    async login(email, password) {
      const session = await authApi.signIn(email, password)
      if (!session) throw unauthorized('invalid_credentials', 'Incorrect email or password.')
      const profile = await adminProfile(session.accessToken, session.user.id)
      if (!profile) {
        await authApi.signOut(session.accessToken)
        throw forbidden('not_admin', NOT_ADMIN)
      }
      return toPublic(session, profile)
    },

    async refresh(refreshToken) {
      const session = await authApi.refresh(refreshToken)
      if (!session) throw unauthorized('session_expired', EXPIRED)
      const profile = await adminProfile(session.accessToken, session.user.id)
      if (!profile) {
        await authApi.signOut(session.accessToken)
        throw forbidden('not_admin', NOT_ADMIN)
      }
      return toPublic(session, profile)
    },

    /** Checks a bearer token on every Admin request: valid, still signed in, and an admin. */
    async verify(accessToken) {
      const user = await authApi.getUser(accessToken)
      if (!user) throw unauthorized('session_expired', EXPIRED)
      const profile = await adminProfile(accessToken, user.id)
      if (!profile) throw forbidden('not_admin', NOT_ADMIN)
      return { id: user.id, email: user.email, name: profile.display_name?.trim() || user.email, db: gateway.forUser(accessToken) }
    },

    logout(accessToken) {
      return authApi.signOut(accessToken)
    },

    // ─── The signed-in admin's own account (requireAdmin has already verified the token) ──────────

    /** The current sign-in email, read fresh from Supabase Auth, and any change waiting for confirmation. */
    async account(accessToken) {
      const user = await authApi.getFullUser(accessToken)
      if (!user) throw unauthorized('session_expired', EXPIRED)
      return { account: toAccount(user) }
    },

    /**
     * Changes the sign-in email with Supabase Auth's own email-change flow. With email confirmation on,
     * Supabase keeps the current address until the link it sends is opened ("secure email change" also
     * asks the current address to confirm); with it off, the change applies at once.
     */
    async changeEmail(admin, accessToken, { email, currentPassword, redirectTo }) {
      if (email === String(admin.email ?? '').toLowerCase()) {
        throw badRequest('same_email', 'This is already your sign-in email.', { fields: [{ path: 'email', message: 'This is already your sign-in email.' }] })
      }
      const check = await checkPassword(admin, currentPassword)
      await authApi.signOut(check.accessToken)
      const result = await authApi.updateUser(accessToken, { email }, safeRedirect(redirectTo))
      if (result.error) throw accountError(result.error, 'The email address couldn’t be changed. Please try again.')
      const account = toAccount(result.user)
      const changed = account.email.toLowerCase() === email
      return { account: changed ? { ...account, pendingEmail: '' } : { ...account, pendingEmail: account.pendingEmail || email }, confirmationRequired: !changed }
    },

    /**
     * Changes the password. The update is made with the fresh session from the password check: Supabase
     * then signs out every other session of this admin (other devices, and the one that sent this request)
     * and keeps that one, which is returned so this browser carries on signed in. A fresh session also
     * satisfies Supabase's "secure password change" (recent sign-in) when that option is on.
     */
    async changePassword(admin, { currentPassword, newPassword }) {
      const fresh = await checkPassword(admin, currentPassword)
      let result
      try {
        result = await authApi.updateUser(fresh.accessToken, { password: newPassword })
      } catch (error) {
        await authApi.signOut(fresh.accessToken)
        throw error
      }
      if (result.error) {
        // Nothing changed: end the extra session and keep the current one.
        await authApi.signOut(fresh.accessToken)
        throw accountError(result.error, 'The password couldn’t be changed. Please try again.')
      }
      // The new session belongs to the admin this request was verified for (same user id, checked above);
      // admin rights follow the user id, and every later request with it is verified again.
      return { session: { accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, expiresAt: fresh.expiresAt, user: { id: fresh.user.id, email: fresh.user.email, name: admin.name } } }
    },
  }
}
