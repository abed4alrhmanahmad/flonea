import { z } from 'zod'

/** Same patterns as the database CHECK constraints, so invalid input is refused before any write. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
/** A library image key (data/images.js), an https:// address or a /site/path (frontend isImageRef). */
export const IMAGE_REF = /^(https:\/\/[^\s"'<>]+|\/(?!\/)[^\s"'<>]*|[A-Za-z][A-Za-z0-9]*)$/

export const slug = (max = 80) => z.string().max(max).regex(SLUG, 'Use lowercase letters, numbers and hyphens only.')
export const text = (max, { required = false } = {}) => (required ? z.string().trim().min(1, 'This field is required.').max(max) : z.string().max(max))
export const money = (max) => z.number().finite().min(0).max(max)
export const wholeNumber = (min, max) => z.number().int().min(min).max(max)
export const imageRef = z.string().max(1000).regex(IMAGE_REF, 'Use an image from the library, an https:// address or a /site/path.')
export const optionalImageRef = z.union([z.literal(''), imageRef])
export const message = z.string().trim().max(400).optional()
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-01-31.')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'This date does not exist.')

export const selection = z.object({ material: slug(80), color: slug(80), size: slug(80) })
