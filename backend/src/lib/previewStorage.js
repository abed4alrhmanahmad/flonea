/**
 * Private storage for approved AI customization previews.
 *
 * Previews are NOT public. They live in their own private bucket, separate from
 * the public `site-images` bucket that holds catalog photography, and the
 * original product image is never written to or overwritten by this module.
 * The database stores a storage KEY, never a URL (public.customizations has a
 * CHECK that rejects anything looking like a URL), and the browser only ever
 * receives a short-lived signed URL minted after an ownership check.
 */
import { randomBytes } from 'node:crypto'
import { badRequest } from './errors.js'

export const PREVIEW_BUCKET = 'customization-previews'
export const PREVIEW_MIME_TYPES = ['image/webp', 'image/png', 'image/jpeg']
/** Generated previews are downscaled WebP: a few hundred KB. 5 MB is generous. */
export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024
/** Signed URLs are deliberately short-lived: long enough to render, not to share. */
export const PREVIEW_URL_TTL_SECONDS = 300

const EXTENSION = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' }
/** A Windows-style separator must never reach Storage; written by code to keep it unambiguous. */
const BACKSLASH = String.fromCharCode(92)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * `customizations/<customization-uuid>/<32 hex>.<ext>`
 * The random segment means a path cannot be guessed even if the id is known, so
 * a leaked id alone is not enough to ask for a signed URL.
 */
export function buildPreviewPath(customizationId, contentType = 'image/webp') {
  if (!UUID.test(String(customizationId ?? ''))) {
    throw badRequest('customization_invalid', 'This personalisation could not be read.')
  }
  const ext = EXTENSION[contentType]
  if (!ext) throw badRequest('preview_type', 'A preview must be a WebP, PNG or JPEG image.')
  return `customizations/${String(customizationId).toLowerCase()}/${randomBytes(16).toString('hex')}.${ext}`
}

/**
 * Rejects anything that is not a key inside this bucket's prefix. Mirrors the
 * database CHECK, because a path can also arrive from an older row or a bug,
 * and the API must not hand an arbitrary string to Storage.
 */
export function assertSafePreviewPath(path) {
  const value = String(path ?? '')
  const ok =
    value.startsWith('customizations/') &&
    !value.includes('..') &&
    !value.includes('//') &&
    !value.includes(BACKSLASH) &&
    !/^[a-z]+:\/\//i.test(value) &&
    !value.startsWith('/') &&
    // No control characters, no NUL, nothing that could confuse a URL.
    !/[\u0000-\u001f\u007f]/.test(value) &&
    value.length <= 300
  if (!ok) throw badRequest('preview_path', 'This preview could not be read.')
  return value
}

export function assertPreviewBytes(buffer, contentType) {
  if (!PREVIEW_MIME_TYPES.includes(contentType)) {
    throw badRequest('preview_type', 'A preview must be a WebP, PNG or JPEG image.')
  }
  if (!buffer?.length) throw badRequest('preview_empty', 'The preview image was empty.')
  if (buffer.length > MAX_PREVIEW_BYTES) {
    throw badRequest('preview_too_large', 'The preview image is too large to save.')
  }
  return buffer
}

/** Storage access for previews. Needs the service key: the bucket is private. */
export function createPreviewStore({ gateway, logger }) {
  const bucket = () => {
    if (!gateway?.service) {
      throw badRequest('previews_unavailable', 'Saving personalised designs is not available right now.')
    }
    return gateway.service.storage.from(PREVIEW_BUCKET)
  }

  return {
    bucketName: PREVIEW_BUCKET,

    /** Uploads one preview and returns its storage key. Never overwrites (upsert: false). */
    async save(buffer, { customizationId, contentType = 'image/webp' }) {
      assertPreviewBytes(buffer, contentType)
      const path = buildPreviewPath(customizationId, contentType)
      const { error } = await bucket().upload(path, buffer, {
        contentType,
        cacheControl: 'private, max-age=0, no-store',
        upsert: false,
      })
      if (error) {
        logger?.error?.({ err: error.message }, 'preview upload failed')
        throw badRequest('preview_failed', 'The design preview could not be saved. Please try again.')
      }
      return path
    },

    /**
     * A short-lived signed URL. Callers MUST have already established that the
     * requester owns the design or is an admin - this function does not check.
     */
    async signedUrl(path, ttlSeconds = PREVIEW_URL_TTL_SECONDS) {
      const safe = assertSafePreviewPath(path)
      const { data, error } = await bucket().createSignedUrl(safe, ttlSeconds)
      if (error || !data?.signedUrl) {
        logger?.warn?.({ err: error?.message }, 'preview signed url failed')
        return null
      }
      return data.signedUrl
    },

    async remove(path) {
      const safe = assertSafePreviewPath(path)
      const { error } = await bucket().remove([safe])
      if (error) logger?.warn?.({ err: error.message }, 'preview delete failed')
      return !error
    },
  }
}
