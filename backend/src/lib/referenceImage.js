/**
 * Loads a product's own photograph to use as an AI reference.
 *
 * SSRF guard: product image references are admin-editable, so an absolute URL is only fetched when
 * its origin is already trusted — the storefront itself or the project's Supabase Storage host.
 * Redirects are refused so a trusted URL cannot bounce to an internal address.
 */
import sharp from 'sharp'
import { badRequest, unavailable } from './errors.js'

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_BYTES = 20 * 1024 * 1024

/** Product photos are library keys ("duvetWhite3"), site paths ("/images/x.jpg") or absolute URLs. */
export function resolveImageUrl(ref, { siteUrl }) {
  const value = String(ref ?? '').trim()
  if (!value) return null
  if (/^https?:\/\//i.test(value)) return value
  if (!siteUrl) return null
  if (value.startsWith('/')) return `${siteUrl}${value}`
  return `${siteUrl}/images/${value}-lg.jpg`
}

export function isAllowedReferenceUrl(url, { siteUrl, storageUrl }) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false
  const allowed = [siteUrl, storageUrl].filter(Boolean).map((u) => {
    try {
      return new URL(u).origin
    } catch {
      return null
    }
  })
  return allowed.includes(parsed.origin)
}

export function createReferenceLoader({ storefront, siteUrl, storageUrl, fetchImpl = globalThis.fetch }) {
  return async function loadReference(productId) {
    const data = await storefront.getStorefront()
    const product = (data.products ?? []).find((p) => p.id === productId || p.slug === productId)
    if (!product) throw badRequest('product_not_found', 'That product does not exist.')
    const ref = product.images?.[0]
    const url = resolveImageUrl(ref, { siteUrl })
    if (!url) throw badRequest('no_reference_image', 'That product has no image to customize.')
    if (!isAllowedReferenceUrl(url, { siteUrl, storageUrl })) throw badRequest('reference_not_allowed', 'That product image is not on an allowed host.')

    let res
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), redirect: 'error' })
    } catch {
      throw unavailable('reference_unavailable', 'The product image could not be loaded.')
    }
    if (!res.ok) throw unavailable('reference_unavailable', `The product image could not be loaded (HTTP ${res.status}).`)
    const mimeType = String(res.headers.get('content-type') ?? '').split(';')[0].trim() || 'image/jpeg'
    if (!ALLOWED_TYPES.includes(mimeType)) throw badRequest('reference_bad_type', `Unsupported product image type: ${mimeType}.`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_BYTES) throw badRequest('reference_too_large', 'That product image is too large to use.')

    let dims = {}
    try {
      const meta = await sharp(buffer).metadata()
      dims = { width: meta.width, height: meta.height }
    } catch {
      throw badRequest('reference_unreadable', 'That product image could not be read.')
    }
    return { buffer, mimeType, dims, ref, url, bytes: buffer.length }
  }
}
