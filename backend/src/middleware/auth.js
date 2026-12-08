import { unauthorized } from '../lib/errors.js'

const BEARER = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,4096})$/

export const bearerToken = (req) => BEARER.exec(req.get('authorization') ?? '')?.[1] ?? null

/**
 * Admin guard. Never trusts the browser: the token is checked with Supabase Auth (valid signature, not
 * expired, session not signed out) and the user must be in public.admin_users. On success the request
 * gets `req.admin` = { id, email, name, db } where `db` is a client acting as that admin (RLS applies).
 */
export const requireAdmin = (auth) => async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const token = bearerToken(req)
  if (!token) throw unauthorized('auth_required', 'Please sign in to the Admin to continue.')
  req.admin = await auth.verify(token)
  next()
}

/**
 * Customer guard (storefront accounts). The token is checked with Supabase Auth on every request; the
 * request gets `req.customer` = { id, email, user, token, db } where `db` acts as that customer (RLS).
 * It grants no Admin access: Admin routes use requireAdmin, which also requires admin_users.
 */
export const requireCustomer = (account, message = 'Please sign in to your account to continue.') => async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const token = bearerToken(req)
  if (!token) throw unauthorized('auth_required', message)
  req.customer = await account.verify(token)
  next()
}

/**
 * Attaches `req.customer` when a valid session is presented, and simply continues when there is
 * none. For routes a guest may use with a different proof of ownership (an AI customization's guest
 * token). A token that is present but bad still fails, so a broken session is never silently
 * downgraded to "guest".
 */
export const optionalCustomer = (account) => async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const token = bearerToken(req)
  if (token) req.customer = await account.verify(token)
  next()
}
