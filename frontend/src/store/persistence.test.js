import { beforeAll, describe, expect, it, vi } from 'vitest'

// Storefront loading: live data from the API, the per-browser catalog cache, and what is never touched.
const api = vi.hoisted(() => ({ load: null }))
vi.mock('../lib/api.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, storefrontApi: { ...actual.storefrontApi, load: (...args) => api.load(...args) } }
})

// A minimal in-memory localStorage so the store's cache can be exercised in Node.
const memory = new Map()
const localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
}

let store
let keys
let seed
beforeAll(async () => {
  globalThis.window = { localStorage, addEventListener() {}, removeEventListener() {} }
  // Shopper data that must survive, and leftovers of the former browser-only demo that must not.
  memory.set('flonea.cart.v1', JSON.stringify([{ type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 2 }]))
  memory.set('flonea.wishlist.v1', JSON.stringify(['cloud-pillow']))
  memory.set('flonea.store.v1', JSON.stringify({ version: 1, products: [] }))
  memory.set('flonea.orders.v1', JSON.stringify([{ number: 'DEMO-1' }]))
  memory.set('flonea.adminSession.v1', JSON.stringify({ provider: 'demo' }))
  store = await import('./store.js')
  keys = (await import('../lib/storage.js')).STORAGE_KEYS
  seed = (await import('./seed.js')).createSeedData()
})

const payloadWithPrice = (price) => {
  const products = structuredClone(seed.products)
  products.find((p) => p.id === 'cloud-pillow').sizes.find((s) => s.id === 'standard').price = price
  return { products, collections: seed.collections, content: seed.content, settings: seed.settings, setBuilder: seed.setBuilder, paymentMethods: [{ id: 'cash_on_delivery', name: 'Cash on Delivery', description: 'Pay in cash when your order is delivered.' }] }
}

describe('storefront data', () => {
  it('starts from the bundled catalog, removes old demo data and never touches cart or wishlist', () => {
    expect(store.getSnapshot().status.source).toBe('bundled')
    expect(store.getSnapshot().status.ready).toBe(false)
    expect(store.getProductById('cloud-pillow').priceRange.min).toBe(49)
    for (const key of ['flonea.store.v1', 'flonea.orders.v1', 'flonea.adminSession.v1']) expect(memory.has(key)).toBe(false)
    expect(JSON.parse(memory.get(keys.cart))[0].quantity).toBe(2)
    expect(memory.get(keys.wishlist)).toBe('["cloud-pillow"]')
  })

  it('applies live data from the API, exposes payment methods and caches the catalog for the next visit', async () => {
    api.load = vi.fn().mockResolvedValue(payloadWithPrice(52))
    await store.loadStorefront()
    const snap = store.getSnapshot()
    expect(snap.status).toMatchObject({ source: 'api', ready: true })
    expect(store.getProductById('cloud-pillow').priceRange.min).toBe(52)
    expect(store.getPaymentMethods().map((m) => m.id)).toEqual(['cash_on_delivery'])
    const cached = JSON.parse(memory.get(keys.catalogCache))
    expect(cached.version).toBe(1)
    expect(cached.data.products.find((p) => p.id === 'cloud-pillow').sizes[0].price).toBe(52)
    expect(JSON.parse(memory.get(keys.cart))[0].productId).toBe('cloud-pillow')
  })

  it('keeps unchanged parts of the data identical when the API sends the same data again', async () => {
    const before = store.getSnapshot()
    api.load = vi.fn().mockResolvedValue(payloadWithPrice(52))
    await store.loadStorefront({ force: true })
    const after = store.getSnapshot()
    expect(after.data).toBe(before.data)
    expect(after.catalog).toBe(before.catalog)
  })

  it('keeps showing what it has when the API is unreachable', async () => {
    const { ApiError } = await import('../lib/api.js')
    api.load = vi.fn().mockRejectedValue(new ApiError(0, 'network_error', 'We couldn’t reach the store.'))
    await store.loadStorefront({ force: true })
    expect(store.getSnapshot().status.publicError).toMatch(/couldn’t reach/)
    expect(store.getProductById('cloud-pillow').priceRange.min).toBe(52)
    expect(store.getProducts().length).toBe(18)
  })

  it('starts from the cached catalog on the next visit', async () => {
    vi.resetModules()
    const fresh = await import('./store.js')
    expect(fresh.getSnapshot().status.source).toBe('cache')
    expect(fresh.getProductById('cloud-pillow').priceRange.min).toBe(52)
    expect(fresh.getPaymentMethods()).toHaveLength(1)
  })
})
