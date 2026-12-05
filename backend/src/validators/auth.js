import { z } from 'zod'
import { EMAIL } from './common.js'

export const loginBody = z.object({
  email: z.string().trim().toLowerCase().max(254).regex(EMAIL, 'Please enter a valid email address.'),
  password: z.string().min(1, 'Please enter your password.').max(200),
})

export const refreshBody = z.object({
  refreshToken: z.string().min(10).max(4096),
})
