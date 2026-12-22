/**
 * The signed-in admin's own account (Admin → Settings): the checks behind the email and password forms,
 * and reading a Supabase email-confirmation link that returned to an Admin page.
 * The rules are the API's (backend/src/validators/auth.js); the API checks them again.
 */
import { isValidEmail } from '../../lib/validation.js'

const byteLength = (text) => new TextEncoder().encode(text).length

/** Admin password rules, in the order the form lists them. */
export const ADMIN_PASSWORD_RULES = [
  { id: 'length', label: 'At least 12 characters', test: (p) => p.length >= 12 },
  { id: 'case', label: 'Upper- and lowercase letters', test: (p) => /[a-z]/.test(p) && /[A-Z]/.test(p) },
  { id: 'number', label: 'At least one number', test: (p) => /\d/.test(p) },
  { id: 'symbol', label: 'At least one symbol, such as ! ? # or %', test: (p) => /[^A-Za-z0-9]/.test(p) },
]

/** Each rule with whether the password meets it (for the live checklist). */
export const adminPasswordChecks = (password) => {
  const p = String(password ?? '')
  return ADMIN_PASSWORD_RULES.map((rule) => ({ id: rule.id, label: rule.label, met: rule.test(p) }))
}

/** The first problem with a new admin password, or '' when it meets every rule. */
export function adminPasswordProblem(password) {
  const p = String(password ?? '')
  if (!p) return 'Please enter a new password.'
  if (p.length < 12) return 'Use at least 12 characters.'
  // 72 bytes is bcrypt's limit, which Supabase Auth enforces (some symbols take several bytes).
  if (p.length > 72 || byteLength(p) > 72) return 'Use at most 72 characters.'
  if (!/[a-z]/.test(p) || !/[A-Z]/.test(p)) return 'Use both upper- and lowercase letters.'
  if (!/\d/.test(p)) return 'Include at least one number.'
  if (!/[^A-Za-z0-9]/.test(p)) return 'Include at least one symbol, such as ! ? # or %.'
  return ''
}

/** Field → message for the email-change form ({} when it can be sent). */
export function validateEmailChange({ email, confirmEmail, currentPassword }, currentEmail = '') {
  const errors = {}
  const next = String(email ?? '').trim()
  const again = String(confirmEmail ?? '').trim()
  if (!next) errors.email = 'Please enter the new email address.'
  else if (next.length > 254 || !isValidEmail(next)) errors.email = 'Please enter a valid email address, e.g. name@example.com.'
  else if (next.toLowerCase() === String(currentEmail ?? '').trim().toLowerCase()) errors.email = 'This is already your sign-in email.'
  if (!again) errors.confirmEmail = 'Please enter the new email address again.'
  else if (!errors.email && again.toLowerCase() !== next.toLowerCase()) errors.confirmEmail = 'The email addresses don’t match.'
  if (!currentPassword) errors.currentPassword = 'Please enter your current password.'
  return errors
}

/** Field → message for the password-change form ({} when it can be sent). */
export function validatePasswordChange({ currentPassword, newPassword, confirmPassword }) {
  const errors = {}
  if (!currentPassword) errors.currentPassword = 'Please enter your current password.'
  const problem = adminPasswordProblem(newPassword)
  if (problem) errors.newPassword = problem
  else if (newPassword === currentPassword) errors.newPassword = 'Choose a password that is different from your current one.'
  if (!confirmPassword) errors.confirmPassword = 'Please enter the new password again.'
  else if (confirmPassword !== newPassword) errors.confirmPassword = 'The passwords don’t match.'
  return errors
}

/** Supabase's wording for the first of the two links of a "secure email change". */
const FIRST_OF_TWO_LINKS = /confirm link sent to the other email/i

/**
 * Reads the fragment of a Supabase email link that returned to an Admin page. Returns null, or
 * { kind: 'confirmed' | 'continue' | 'error' | 'ignored', message, accessToken? }. Only FLONEA's own
 * wording is shown, never text taken from the address, so a crafted link can't put words on the screen.
 */
export function parseAdminAuthLink(hash) {
  if (!hash || hash.length < 2) return null
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (params.get('error') || params.get('error_code') || params.get('error_description')) {
    return {
      kind: 'error',
      message:
        params.get('error_code') === 'otp_expired'
          ? 'This confirmation link has expired or was already used. Change the email again to get a new link.'
          : 'This confirmation link isn’t valid. Change the email again to get a new link.',
    }
  }
  const accessToken = params.get('access_token')
  if (accessToken) {
    return params.get('type') === 'email_change'
      ? { kind: 'confirmed', message: 'Your new sign-in email is confirmed. Use it the next time you sign in.', accessToken }
      : { kind: 'ignored', message: '', accessToken }
  }
  if (FIRST_OF_TWO_LINKS.test(params.get('message') ?? '')) {
    return { kind: 'continue', message: 'Link accepted. To finish, open the confirmation link sent to your other email address.' }
  }
  return null
}
