/** AI Studio request bodies (provider spike). Kept strict: the text reaches an external provider. */
import { z } from 'zod'
import { slug } from './common.js'

/** Customer-authored text. Length-capped so a prompt cannot be used to smuggle a large payload. */
const customizationRequest = z.string().trim().min(1, 'Describe the customization you want.').max(600)

export const aiCustomizeBody = z.object({
  productId: slug(120),
  request: customizationRequest,
  provider: z.enum(['gemini', 'cloudflare']).optional(),
  imageSize: z.enum(['1K', '2K', '4K']).optional(),
})

/** Customer-facing customization (no account; strict because the text reaches a provider). */
export const customizationStartBody = z.object({
  productId: slug(120),
  selection: z.object({ material: slug(80), color: slug(80), size: slug(80) }).partial().optional(),
})
export const customizationMessageBody = z.object({
  message: z.string().trim().min(1, 'Describe the change you want.').max(400),
})
export const customizationParams = z.object({ id: z.uuid() })
export const customizationProductParams = z.object({ productId: slug(120) })

/** Admin: per-product AI customization settings. */
export const aiProductConfigBody = z.object({
  config: z.object({
    enabled: z.boolean(),
    types: z.array(slug(40)).max(10).optional(),
    colors: z.array(slug(40)).max(30).optional(),
    placements: z.array(slug(40)).max(20).optional(),
    fonts: z.array(slug(40)).max(20).optional(),
    maxTextLength: z.number().int().min(1).max(60).optional(),
    maxRevisions: z.number().int().min(1).max(20).optional(),
    surcharge: z.number().finite().min(0).max(100000).optional(),
  }),
  message: z.string().trim().max(400).optional(),
})

/** DEVELOPMENT ONLY: in-memory override body (same shape as the saved config, all optional). */
export const aiDevOverrideBody = z.object({
  config: z.object({
    enabled: z.boolean(),
    maxRevisions: z.number().int().min(1).max(20).optional(),
    maxTextLength: z.number().int().min(1).max(60).optional(),
    surcharge: z.number().finite().min(0).max(100000).optional(),
  }),
})

/** Linking a guest design to a signed-in account. The raw token never appears in a URL. */
export const customizationClaimBody = z.object({
  guestToken: z.string().min(20).max(200),
})
