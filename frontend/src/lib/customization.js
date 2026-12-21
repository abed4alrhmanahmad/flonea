/**
 * AI customization client.
 *
 * No account is needed: the backend returns a session id and a secret, and the secret is sent back
 * on every call as proof of ownership. Both are kept in sessionStorage so a page refresh resumes the
 * same design, and so another browser cannot continue someone else's session.
 *
 * Previews are NOT stored on the server. The cart keeps a small thumbnail so the basket can show
 * what was approved; the full-size preview lives only in the session while it is open.
 */
import { request } from './api.js'

// The API origin (VITE_API_URL, e.g. https://api.flonea.example), read the same way as lib/api.js.
// Empty means the same origin as the website (local development, where Vite proxies /api).
const API_ORIGIN = String(import.meta.env?.VITE_API_URL ?? '').replace(/\/+$/, '')

const KEY = (productId) => `flonea:customization:${productId}`

export function loadSession(productId) {
  try {
    const raw = sessionStorage.getItem(KEY(productId))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}
export function saveSession(productId, { sessionId, secret }) {
  try {
    sessionStorage.setItem(KEY(productId), JSON.stringify({ sessionId, secret }))
  } catch {
    /* private mode: the session simply won't survive a refresh */
  }
}
export function clearSession(productId) {
  try {
    sessionStorage.removeItem(KEY(productId))
  } catch {
    /* ignore */
  }
}

/**
 * Approved designs. Unlike the in-progress session (sessionStorage), an approved design is saved on
 * the server and must survive a tab close and a sign-in redirect, so its token lives in
 * localStorage, keyed by customization id.
 *
 * What is stored is the RAW guest token. The server only ever holds its SHA-256 digest, so this is
 * the single copy. It proves ownership of one design and nothing else: it grants no access to
 * orders, payment details or any other customer's data. It is cleared once the design is claimed by
 * an account, because the server clears the digest at that moment and the token stops working.
 */
const TOKEN_KEY = 'flonea:customization:tokens'

const readTokens = () => {
  try {
    return JSON.parse(localStorage.getItem(TOKEN_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}
const writeTokens = (map) => {
  try {
    localStorage.setItem(TOKEN_KEY, JSON.stringify(map))
  } catch {
    /* private mode: the design simply cannot be claimed later */
  }
}

export function saveGuestToken(customizationId, guestToken) {
  if (!customizationId || !guestToken) return
  writeTokens({ ...readTokens(), [customizationId]: guestToken })
}
export const loadGuestToken = (customizationId) => readTokens()[customizationId] ?? null
export function clearGuestToken(customizationId) {
  const map = readTokens()
  if (!(customizationId in map)) return
  delete map[customizationId]
  writeTokens(map)
}
/** Every design this browser still holds a token for, so all of them can be claimed at sign-in. */
export const pendingCustomizationIds = () => Object.keys(readTokens())

const withSecret = (secret, options = {}) => ({ ...options, headers: { ...(options.headers ?? {}), 'X-Customization-Secret': secret } })

export const customizationApi = {
  availability: (productId) => request(`/customization/availability/${encodeURIComponent(productId)}`),
  start: (productId, selection) => request('/customization/sessions', { method: 'POST', body: { productId, selection } }),
  get: (sessionId, secret) => request(`/customization/sessions/${sessionId}`, withSecret(secret)),
  send: (sessionId, secret, message) =>
    request(`/customization/sessions/${sessionId}/messages`, withSecret(secret, { method: 'POST', body: { message }, timeoutMs: 180000 })),
  approve: (sessionId, secret) => request(`/customization/sessions/${sessionId}/approve`, withSecret(secret, { method: 'POST' })),
  previewUrl: (sessionId) => `${API_ORIGIN}/api/customization/sessions/${sessionId}/preview`,

  /** Links a guest design to the signed-in account. Needs the customer's access token. */
  claim: (customizationId, guestToken, token) =>
    request(`/customization/${customizationId}/claim`, { method: 'POST', body: { guestToken }, token }),

  /**
   * A short-lived signed URL for a SAVED preview. The guest token travels in a header so it never
   * lands in a URL, a referrer or an access log.
   */
  savedPreview: (customizationId, { guestToken, token } = {}) =>
    request(`/customization/${customizationId}/preview-url`, {
      token,
      headers: guestToken ? { 'X-Customization-Token': guestToken } : {},
    }),
}

/**
 * Claims every design this browser holds a token for, right after sign-in. Failures are not fatal:
 * a design that cannot be claimed simply cannot be checked out, and the server says so at checkout
 * rather than this blocking the sign-in.
 */
export async function claimPendingCustomizations(token) {
  const results = []
  for (const id of pendingCustomizationIds()) {
    const guestToken = loadGuestToken(id)
    if (!guestToken) continue
    try {
      await customizationApi.claim(id, guestToken, token)
      // The server has cleared the digest, so the raw token is now useless. Drop our copy too.
      clearGuestToken(id)
      results.push({ id, claimed: true })
    } catch (error) {
      results.push({ id, claimed: false, error })
    }
  }
  return results
}

/** Fetches the owner-only preview and turns it into an object URL the page can display. */
export async function fetchPreviewObjectUrl(sessionId, secret) {
  const res = await fetch(customizationApi.previewUrl(sessionId), { headers: { 'X-Customization-Secret': secret } })
  if (!res.ok) throw new Error('The preview could not be loaded.')
  return URL.createObjectURL(await res.blob())
}

/**
 * Shrinks the approved preview to a cart-sized thumbnail. The cart lives in localStorage, so a
 * full preview would quickly exhaust the quota — a small JPEG keeps the basket light.
 */
export async function makeThumbnail(objectUrl, maxEdge = 240) {
  const img = await new Promise((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('thumbnail failed'))
    el.src = objectUrl
  })
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.width * scale))
  canvas.height = Math.max(1, Math.round(img.height * scale))
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.72)
}
