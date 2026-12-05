/**
 * Admin authentication with Supabase Auth. Being signed in is not enough: the user must also be listed
 * in public.admin_users (the same allow-list RLS uses). Non-admin sign-ins are refused and their new
 * session is revoked straight away.
 */
import { forbidden, unauthorized } from '../lib/errors.js'
import { run } from '../db/query.js'

const NOT_ADMIN = 'This account does not have access to the FLONEA Admin.'
const EXPIRED = 'Your session has expired. Please sign in again.'

export function createAuthService({ authApi, gateway }) {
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
  }
}
