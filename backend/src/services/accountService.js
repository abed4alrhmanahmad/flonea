/**
 * Customer accounts (Supabase Auth). Completely separate from the Admin: no admin_users lookup, no admin
 * routes, and a customer session gives nothing but the customer's own profile and orders.
 *
 * Profile details (name, phone, delivery address) live in the user's Supabase Auth metadata, so no extra
 * table is needed. They are never used for authorization: identity always comes from the verified token.
 * Orders are read with a client acting as the customer, so RLS ("customer_id = auth.uid()") applies on top
 * of the explicit customer_id filter here.
 */
import { badRequest, HttpError, notFound, unauthorized } from '../lib/errors.js'
import { run } from '../db/query.js'
import { mapOrder } from '../mappers/orders.js'

const EXPIRED = 'Your session has expired. Please sign in again.'
/** Pages an e-mail link may return to (on an allowed origin). */
const RETURN_PATHS = new Set(['/login', '/reset-password', '/account/settings'])

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Supabase user → the profile the storefront shows (no tokens, no internal fields). */
export function toProfile(user) {
  const m = user?.user_metadata ?? {}
  const a = m.address && typeof m.address === 'object' ? m.address : {}
  return {
    id: user.id,
    email: user.email ?? '',
    pendingEmail: user.new_email ?? '',
    fullName: clean(m.full_name, 120),
    phone: clean(m.phone, 40),
    address: {
      address: clean(a.address, 200),
      apartment: clean(a.apartment, 120),
      city: clean(a.city, 100),
      postalCode: clean(a.postalCode, 10),
      country: clean(a.country, 80),
    },
    emailConfirmed: Boolean(user.email_confirmed_at ?? user.confirmed_at),
    createdAt: user.created_at ?? null,
  }
}

const toPublicSession = (session, user) => ({
  accessToken: session.accessToken,
  refreshToken: session.refreshToken,
  expiresAt: session.expiresAt,
  user: toProfile(user),
})

/** Customer view of an order: everything the customer entered and bought, no Admin notes or admin ids. */
export function mapCustomerOrder(row, history = []) {
  const o = mapOrder({ ...row, order_status_history: [] })
  // Keep one entry per status change (a note saved without a status change repeats the status).
  const steps = []
  for (const h of history) {
    if (steps.at(-1)?.status !== h.status) steps.push({ status: h.status, at: new Date(h.created_at).toISOString() })
  }
  if (!steps.length) steps.push({ status: 'placed', at: o.createdAt })
  return {
    id: o.id,
    number: o.number,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    status: o.status,
    customer: o.customer,
    shippingAddress: o.shippingAddress,
    shippingMethod: o.shippingMethod,
    payment: o.payment,
    notes: o.notes,
    items: o.items,
    totals: o.totals,
    history: steps,
  }
}

const ORDER_SELECT = '*, order_items(*, order_item_components(*))'

const AUTH_ERRORS = {
  weak_password: [400, 'weak_password', 'This password is too weak. Use a longer password with letters and numbers.'],
  same_password: [400, 'same_password', 'Your new password must be different from your current password.'],
  email_exists: [409, 'email_taken', 'An account with this email address already exists.'],
  user_already_exists: [409, 'email_taken', 'An account with this email address already exists. Sign in instead.'],
  email_address_invalid: [400, 'invalid_email', 'We can’t send email to this address. Please check it for typos or use another email address.', { fields: [{ path: 'email', message: 'We can’t send email to this address. Please check it or use another one.' }] }],
  reauthentication_needed: [400, 'reauthentication_needed', 'For your security, please sign out, sign in again and retry.'],
  over_email_send_rate_limit: [429, 'email_rate_limited', 'We can’t send any more emails right now — the store’s hourly email limit was reached. Please try again in about an hour.'],
  signup_disabled: [403, 'signup_disabled', 'New accounts can’t be created right now. Please try again later.'],
  // The project's mailer refused the address (e.g. Supabase's built-in mailer without custom SMTP).
  email_address_not_authorized: [503, 'email_unavailable', 'We couldn’t send the confirmation email right now. Please try again later or contact us.'],
  session_expired: [401, 'session_expired', EXPIRED],
}
const authError = (code, fallback) => {
  const known = AUTH_ERRORS[code]
  return known ? new HttpError(...known) : new HttpError(400, 'request_rejected', fallback)
}

export function createAccountService({ authApi, gateway, allowedOrigins = [] }) {
  /** A full URL on an allowed origin and a known page, or undefined (Supabase then uses its Site URL). */
  function safeRedirect(value) {
    if (!value) return undefined
    try {
      const url = new URL(value)
      return allowedOrigins.includes(url.origin) && RETURN_PATHS.has(url.pathname) ? `${url.origin}${url.pathname}` : undefined
    } catch {
      return undefined
    }
  }

  return {
    async register({ fullName, email, password, redirectTo }) {
      const result = await authApi.signUp({ email, password, data: { full_name: fullName }, redirectTo: safeRedirect(redirectTo) })
      if (result.error) throw authError(result.error, 'We couldn’t create your account. Please check your details and try again.')
      if (result.session) return { session: toPublicSession(result.session, result.user) }
      return { confirmationRequired: true, email }
    },

    async login(email, password) {
      const result = await authApi.signInWithReason(email, password)
      if (result.error === 'email_not_confirmed') throw new HttpError(403, 'email_not_confirmed', 'Please confirm your email address first — check your inbox for the link we sent you.')
      if (!result.session) throw unauthorized('invalid_credentials', 'Incorrect email or password.')
      return toPublicSession(result.session, result.user)
    },

    async refresh(refreshToken) {
      const result = await authApi.refreshWithUser(refreshToken)
      if (!result) throw unauthorized('session_expired', EXPIRED)
      return toPublicSession(result.session, result.user)
    },

    logout: (accessToken) => authApi.signOut(accessToken),

    async forgotPassword(email, redirectTo) {
      // Same answer whether or not the address has an account.
      try {
        await authApi.recover(email, safeRedirect(redirectTo))
      } catch (error) {
        if (error?.status === 429) throw error
      }
    },

    /** Sets a new password with the token from the password-reset link. */
    async resetPassword(accessToken, password) {
      const result = await authApi.updateUser(accessToken, { password })
      if (result.error === 'session_expired') throw unauthorized('reset_link_expired', 'This reset link has expired or was already used. Please request a new one.')
      if (result.error) throw authError(result.error, 'We couldn’t change your password. Please try again.')
    },

    /** Checks a customer's bearer token on every account request. */
    async verify(accessToken) {
      const user = await authApi.getFullUser(accessToken)
      if (!user) throw unauthorized('session_expired', EXPIRED)
      return { id: user.id, email: user.email ?? '', user, token: accessToken, db: gateway.forUser(accessToken) }
    },

    me: (customer) => ({ user: toProfile(customer.user) }),

    async updateProfile(customer, { fullName, phone, address }) {
      const data = { full_name: fullName, phone: phone ?? '' }
      if (address) data.address = address
      const result = await authApi.updateUser(customer.token, { data })
      if (result.error) throw authError(result.error, 'We couldn’t save your details. Please try again.')
      return { user: toProfile(result.user) }
    },

    async changeEmail(customer, { email, redirectTo }) {
      if (email === String(customer.email).toLowerCase()) throw badRequest('same_email', 'This is already your email address.')
      const result = await authApi.updateUser(customer.token, { email }, safeRedirect(redirectTo))
      if (result.error) throw authError(result.error, 'We couldn’t change your email address. Please try again.')
      const user = toProfile(result.user)
      // With "secure email change" Supabase keeps the old address until the new one is confirmed.
      return { user, confirmationRequired: user.email !== email }
    },

    async changePassword(customer, { currentPassword, newPassword }) {
      // Re-check the current password so a borrowed, signed-in device can't take the account over.
      const check = await authApi.signInWithReason(customer.email, currentPassword)
      if (!check.session) throw badRequest('wrong_password', 'Your current password is incorrect.', { fields: [{ path: 'currentPassword', message: 'Your current password is incorrect.' }] })
      await authApi.signOut(check.session.accessToken)
      const result = await authApi.updateUser(customer.token, { password: newPassword })
      if (result.error) throw authError(result.error, 'We couldn’t change your password. Please try again.')
    },

    async listOrders(customer) {
      const rows = await run(customer.db.from('orders').select(ORDER_SELECT).eq('customer_id', customer.id).order('created_at', { ascending: false }).limit(200))
      return { orders: rows.map((r) => mapCustomerOrder(r)) }
    },

    async getOrder(customer, id) {
      const row = await run(customer.db.from('orders').select(ORDER_SELECT).eq('id', id).eq('customer_id', customer.id).maybeSingle())
      // Someone else's order looks exactly like one that doesn't exist.
      if (!row) throw notFound('order_not_found', 'We couldn’t find this order in your account.')
      const history = await run(customer.db.rpc('customer_order_history', { p_order_id: id }))
      return { order: mapCustomerOrder(row, history ?? []) }
    },
  }
}
