/** Customer account request bodies (registration, sign-in, profile, e-mail and password changes). */
import { z } from 'zod'
import { EMAIL } from './common.js'

export const email = z.string().trim().toLowerCase().max(254).regex(EMAIL, 'Please enter a valid email address, e.g. name@example.com.')

/** 8–72 characters (bcrypt limit) with at least one letter and one number. */
export const newPassword = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(72, 'Use at most 72 characters.')
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use at least one letter and one number.')

const fullName = z.string().trim().min(2, 'Please enter your full name.').max(120, 'Your name can be at most 120 characters.')
const phone = z
  .string()
  .trim()
  .max(40)
  .refine((v) => v === '' || (/^\+?[\d\s\-()]+$/.test(v) && v.replace(/\D/g, '').length >= 7 && v.replace(/\D/g, '').length <= 15), 'Please enter a valid phone number (7–15 digits, e.g. +961 70 000 000).')
/** A link in an e-mail returns the customer to this page of the site (checked against the allowed origins). */
const redirectTo = z.string().max(500).optional()

export const registerBody = z.object({ fullName, email, password: newPassword, redirectTo })
export const customerLoginBody = z.object({ email, password: z.string().min(1, 'Please enter your password.').max(200) })
export const customerRefreshBody = z.object({ refreshToken: z.string().min(10).max(4096) })
export const forgotPasswordBody = z.object({ email, redirectTo })
export const resetPasswordBody = z.object({ password: newPassword })

export const profileBody = z.object({
  fullName,
  phone: phone.optional().default(''),
  address: z
    .object({
      address: z.string().trim().max(200).default(''),
      apartment: z.string().trim().max(120).default(''),
      city: z.string().trim().max(100).default(''),
      postalCode: z
        .string()
        .trim()
        .max(10)
        .refine((v) => v === '' || /^[A-Za-z0-9 -]{3,10}$/.test(v), 'Please enter a valid postal code.')
        .default(''),
      country: z.string().trim().max(80).default(''),
    })
    .optional(),
})

export const changeEmailBody = z.object({ email, redirectTo })
export const changePasswordBody = z.object({
  currentPassword: z.string().min(1, 'Please enter your current password.').max(200),
  newPassword,
})
export const orderIdParams = z.object({ id: z.uuid('This order does not exist.') })
