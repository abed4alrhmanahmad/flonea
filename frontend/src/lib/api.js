/**
 * FLONEA API client (Express backend in /backend). The browser never talks to Supabase directly and
 * never holds a Supabase key: catalog, checkout and Admin calls all go through these functions
 * (customer accounts and placing orders: lib/customerAuth.js).
 *
 * Base URL: VITE_API_URL (e.g. https://api.flonea.example) or, when empty, the same origin — in
 * development Vite proxies /api to the backend (see vite.config.js).
 */
const BASE = String(import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')

export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const STATUS_MESSAGES = {
  401: 'Please sign in again.',
  403: 'You don’t have permission to do this.',
  404: 'This item no longer exists.',
  413: 'This is too large to save.',
  429: 'Too many requests. Please wait a moment and try again.',
}

/** Low-level JSON request with a timeout. Throws ApiError with a message that can be shown to people. */
export async function request(path, { method = 'GET', body, token, headers: extraHeaders, timeoutMs = 20000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetch(`${BASE}/api${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        // Caller-supplied headers (e.g. the AI customization session secret) go last so they are
        // actually sent — without this they were silently dropped.
        ...(extraHeaders ?? {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
  } catch {
    throw new ApiError(0, 'network_error', 'We couldn’t reach the store. Please check your connection and try again.')
  } finally {
    clearTimeout(timer)
  }
  if (response.status === 204) return null
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const error = data?.error ?? {}
    throw new ApiError(response.status, error.code ?? 'http_error', error.message ?? STATUS_MESSAGES[response.status] ?? 'Something went wrong. Please try again.', error)
  }
  return data
}

// ─── Storefront ───────────────────────────────────────────────────────────────

const EARLY_TIMEOUT_MS = 20000

/**
 * The storefront request index.html started before this code downloaded (once; null afterwards or when
 * there is none). Any problem with it — an error status, a network failure, no answer in time — falls
 * back to a normal request, which reports errors the usual way.
 */
function takeEarlyStorefront() {
  if (typeof window === 'undefined' || !window.__FLONEA_STOREFRONT__) return null
  const early = window.__FLONEA_STOREFRONT__
  window.__FLONEA_STOREFRONT__ = undefined
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), EARLY_TIMEOUT_MS)
  })
  return Promise.race([early, timeout])
    .then((data) => {
      if (!data || typeof data !== 'object') throw new Error('empty')
      return data
    })
    .catch(() => request('/storefront'))
    .finally(() => clearTimeout(timer))
}

export const storefrontApi = {
  /** Catalog, collections, site content, settings, Build a Set settings and payment methods. */
  load: () => takeEarlyStorefront() ?? request('/storefront'),
  /** Validated prices and totals for the cart (identifiers only — the server decides every price). */
  quote: ({ lines, shippingMethodId }) => request('/checkout/quote', { method: 'POST', body: { lines, shippingMethodId } }),
  subscribe: (email) => request('/newsletter', { method: 'POST', body: { email } }),
}

// ─── Admin ────────────────────────────────────────────────────────────────────

let tokenSource = null

/**
 * Connects the Admin session (admin/auth/apiAuthProvider.js): `getAccessToken()` returns a fresh token
 * (refreshing it when needed) and `onUnauthorized(token)` signs the browser out when the server refuses
 * the token it was given (a refusal for an older token, e.g. one replaced by a password change, does not).
 */
export function setAdminTokenSource(source) {
  tokenSource = source
}

export async function adminRequest(path, options = {}) {
  const token = await tokenSource?.getAccessToken?.()
  if (!token) throw new ApiError(401, 'auth_required', 'Your session has ended. Please sign in again.')
  try {
    return await request(`/admin${path}`, { ...options, token })
  } catch (error) {
    if (error.status === 401) tokenSource?.onUnauthorized?.(token)
    throw error
  }
}

/** Image types and size the API accepts for uploads (it re-checks the real type from the file's bytes). */
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

/**
 * Uploads one image from the Admin's device. Resolves { url, ... } (the public https:// address to save);
 * `onProgress(0..1)` follows the upload. Uses XMLHttpRequest because fetch can't report upload progress.
 */
export async function uploadAdminImage(file, { onProgress } = {}) {
  const token = await tokenSource?.getAccessToken?.()
  if (!token) throw new ApiError(401, 'auth_required', 'Your session has ended. Please sign in again.')
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/api/admin/uploads`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.timeout = 15 * 60 * 1000
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
    xhr.onload = () => {
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.image?.url) return resolve(data.image)
      if (xhr.status === 401) tokenSource?.onUnauthorized?.(token)
      const error = data?.error ?? {}
      reject(new ApiError(xhr.status, error.code ?? 'upload_failed', error.message ?? STATUS_MESSAGES[xhr.status] ?? 'The image could not be uploaded. Please try again.'))
    }
    xhr.onerror = () => reject(new ApiError(0, 'network_error', 'The upload was interrupted. Please check your connection and try again.'))
    xhr.ontimeout = () => reject(new ApiError(0, 'timeout', 'The upload took too long. Please try again with a smaller image or a better connection.'))
    xhr.send(file)
  })
}

/**
 * Uploads the homepage hero video (Admin → Content → Hero). Resolves { url, path, type, bytes, sha256 };
 * `onProgress(0..1)` follows the upload, and aborting `signal` cancels it (nothing is saved then — the
 * hero keeps its current video until the Admin saves). MP4/WebM up to 50 MB; the API re-checks the type
 * from the file's bytes.
 */
export async function uploadAdminVideo(file, { onProgress, signal } = {}) {
  const token = await tokenSource?.getAccessToken?.()
  if (!token) throw new ApiError(401, 'auth_required', 'Your session has ended. Please sign in again.')
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ApiError(0, 'aborted', 'The upload was cancelled.'))
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${BASE}/api/admin/uploads/video`)
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.timeout = 15 * 60 * 1000
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total)
    const onAbort = () => xhr.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    const done = () => signal?.removeEventListener('abort', onAbort)
    xhr.onload = () => {
      done()
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.video?.url) return resolve(data.video)
      if (xhr.status === 401) tokenSource?.onUnauthorized?.(token)
      const error = data?.error ?? {}
      reject(new ApiError(xhr.status, error.code ?? 'upload_failed', error.message ?? STATUS_MESSAGES[xhr.status] ?? 'The video could not be uploaded. Please try again.'))
    }
    xhr.onabort = () => (done(), reject(new ApiError(0, 'aborted', 'The upload was cancelled. The current video has not been changed.')))
    xhr.onerror = () => (done(), reject(new ApiError(0, 'network_error', 'The upload was interrupted. Please check your connection and try again — the current video has not been changed.')))
    xhr.ontimeout = () => (done(), reject(new ApiError(0, 'timeout', 'The upload took too long. Please try again with a smaller video or a better connection.')))
    xhr.send(file)
  })
}
