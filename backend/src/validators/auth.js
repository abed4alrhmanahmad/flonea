import { z } from 'zod'
import { EMAIL } from './common.js'

const email = z.string().trim().toLowerCase().max(254).regex(EMAIL, 'Please enter a valid email address.')

export const loginBody = z.object({
  email,
  password: z.string().min(1, 'Please enter your password.').max(200),
})

export const refreshBody = z.object({
  refreshToken: z.string().min(10).max(4096),
})

// ─── The signed-in admin's own account (Admin → Settings) ─────────────────────

/**
 * Admin passwords: 12–72 characters with upper- and lowercase letters, a number and a symbol.
 * 72 is bcrypt's limit in bytes, which Supabase Auth enforces, so it is checked as bytes too.
 * The frontend shows the same rules (admin/lib/account.js).
 */
export const adminNewPassword = z
  .string()
  .min(12, 'Use at least 12 characters.')
  .max(72, 'Use at most 72 characters.')
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Use at most 72 characters (some symbols count as more than one).')
  .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p), 'Use both upper- and lowercase letters.')
  .refine((p) => /\d/.test(p), 'Include at least one number.')
  .refine((p) => /[^A-Za-z0-9]/.test(p), 'Include at least one symbol, such as ! ? # or %.')

const currentPassword = z.string().min(1, 'Please enter your current password.').max(200)

export const adminEmailChangeBody = z
  .object({
    email: z.string().trim().toLowerCase().max(254).regex(EMAIL, 'Please enter a valid email address, e.g. name@example.com.'),
    confirmEmail: z.string().trim().toLowerCase().max(254),
    currentPassword,
    /** Where a confirmation link returns to (checked against the allowed origins and Admin pages). */
    redirectTo: z.string().max(500).optional(),
  })
  .refine((b) => b.email === b.confirmEmail, { path: ['confirmEmail'], message: 'The email addresses don’t match.' })

export const adminPasswordChangeBody = z
  .object({
    currentPassword,
    newPassword: adminNewPassword,
    confirmPassword: z.string().max(200),
  })
  .refine((b) => b.newPassword === b.confirmPassword, { path: ['confirmPassword'], message: 'The passwords don’t match.' })
  .refine((b) => b.newPassword !== b.currentPassword, { path: ['newPassword'], message: 'Choose a password that is different from your current one.' })
