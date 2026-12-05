/**
 * Safe localStorage helpers — storage can be unavailable (private mode, blocked cookies, a full
 * quota) or contain corrupted data, so every access is guarded.
 *
 * localStorage only keeps per-browser conveniences (cart, wishlist, set draft, the last catalog the
 * API sent, the customer's session). The store's data itself lives in the database behind the API.
 */
export function readStorage(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key)
    return raw == null ? fallback : JSON.parse(raw)
  } catch {
    return fallback
  }
}

export function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function removeStorage(key) {
  try {
    window.localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

export const STORAGE_KEYS = {
  cart: 'flonea.cart.v1',
  wishlist: 'flonea.wishlist.v1',
  setDraft: 'flonea.setDraft.v1',
  /** The last public catalog received from the API, so returning visitors see it instantly. */
  catalogCache: 'flonea.catalog.v1',
  /** Customer account session (Supabase Auth tokens + profile) — never contains a password. */
  customerSession: 'flonea.customerSession.v1',
  /** Page to return to after signing in / confirming a new account (e.g. /checkout). */
  authNext: 'flonea.authNext.v1',
  /** Admin session (Supabase Auth tokens) — never contains a password. */
  adminSession: 'flonea.adminSession.v2',
}

/** Keys of the former browser-only demo (local catalog edits, demo orders, demo login). Removed on load. */
export const LEGACY_STORAGE_KEYS = ['flonea.store.v1', 'flonea.orders.v1', 'flonea.adminActivity.v1', 'flonea.demoOrder.v1', 'flonea.adminSession.v1', 'flonea.lastOrder.v1']
