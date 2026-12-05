import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Admin API is replaced by an in-memory backend that behaves like backend/ for these operations
// (validation and database rules themselves are tested in backend/test).
const fake = vi.hoisted(() => ({ state: null, calls: [] }))
vi.mock('../lib/api.js', async (importOriginal) => {
  const actual = await importOriginal()
  const clone = (v) => JSON.parse(JSON.stringify(v))
  const fail = (status, message) => {
    throw new actual.ApiError(status, 'test_error', message)
  }
  async function adminRequest(path, { method = 'GET', body } = {}) {
    fake.calls.push(`${method} ${path}`)
    const s = fake.state
    const id = decodeURIComponent(path.split('/')[2] ?? '')
    const product = () => s.products.find((p) => p.id === id) ?? fail(404, 'This product no longer exists.')
    if (method === 'GET' && path === '/store') return clone({ attributes: s.attributes, products: s.products, collections: s.collections, content: s.content, settings: s.settings, setBuilder: s.setBuilder })
    if (method === 'GET' && path === '/orders') return { orders: clone(s.orders) }
    if (method === 'GET' && path === '/activity') return { activity: [] }
    if (method === 'POST' && path === '/products') {
      s.products.push(clone(body.product))
      return { product: clone(body.product), activity: { id: 'a1', at: new Date().toISOString(), actor: 'Admin', type: 'product.create', message: 'Created', target: { kind: 'product', id: body.product.id } } }
    }
    if (path.endsWith('/variant')) {
      const p = product()
      const key = `${body.selection.material}|${body.selection.color}|${body.selection.size}`
      const v = { ...(p.variantSettings[key] ?? {}) }
      if ('stock' in body) v.stock = body.stock
      if ('available' in body) body.available === false ? (v.available = false) : delete v.available
      p.variantSettings[key] = v
      return { product: clone(p) }
    }
    if (path.startsWith('/products/')) {
      if (method === 'PUT') {
        s.products = s.products.map((p) => (p.id === id ? clone(body.product) : p))
        return { product: clone(body.product) }
      }
      if (method === 'PATCH') {
        Object.assign(product(), body.patch)
        return { product: clone(product()) }
      }
      if (method === 'DELETE') {
        if (s.products.some((p) => p.bundle?.components.some((c) => c.productId === id))) fail(409, 'This product is part of a ready-made set.')
        s.products = s.products.filter((p) => p.id !== id)
        return { deletedId: id }
      }
    }
    if (path === '/collections' || path.startsWith('/collections/')) return { collection: body?.collection ? clone(body.collection) : undefined }
    if (path.startsWith('/content/')) return { section: id }
    if (path === '/settings') {
      s.settings = clone(body.settings)
      return { settings: clone(body.settings) }
    }
    if (path === '/set-builder') return { setBuilder: clone(body.setBuilder) }
    if (path.startsWith('/orders/') && path.endsWith('/status')) {
      const order = s.orders.find((o) => o.id === id) ?? fail(404, 'This order no longer exists.')
      if (order.status === 'cancelled' && body.status !== 'cancelled') fail(409, 'A cancelled order cannot be reopened.')
      order.history.push({ at: new Date().toISOString(), status: body.status, note: body.note })
      order.status = body.status
      return { order: clone(order) }
    }
    if (method === 'DELETE' && path.startsWith('/orders/')) {
      const order = s.orders.find((o) => o.id === id) ?? fail(404, 'This order no longer exists.')
      if (order.status !== 'cancelled') fail(409, 'Only cancelled orders can be deleted.')
      s.orders = s.orders.filter((o) => o.id !== id)
      return { deletedId: id }
    }
    if (method === 'DELETE' && path === '/activity') return { cleared: true }
    if (path.startsWith('/attributes/')) {
      // Like backend/: ids never change, in-use items are not deleted, categories with active products stay active.
      const [, , kind, rest] = path.split('/')
      const list = s.attributes[kind]
      if (method === 'POST' && rest === 'reorder') {
        body.ids.forEach((aid, i) => (list.find((a) => a.id === aid).sortOrder = i + 1))
        list.sort((a, b) => a.sortOrder - b.sortOrder)
      } else if (method === 'POST') list.push({ ...clone(body.attribute), sortOrder: list.length + 1 })
      else if (method === 'PUT') {
        const i = list.findIndex((a) => a.id === decodeURIComponent(rest))
        if (kind === 'categories' && body.attribute.active === false && s.products.some((pr) => pr.category === rest && pr.status === 'active')) fail(409, 'Active products still use this category.')
        list[i] = { ...list[i], ...clone(body.attribute) }
      } else if (method === 'DELETE') {
        const field = { sizes: 'sizes', colors: 'colors', materials: 'materials' }[kind]
        if (s.products.some((pr) => (kind === 'categories' ? pr.category === rest : pr[field].some((o) => o.id === rest)))) fail(409, 'This is still used by products.')
        s.attributes[kind] = list.filter((a) => a.id !== rest)
      }
      return { attributes: clone(s.attributes), activity: { id: `a-${Date.now()}`, at: new Date().toISOString(), actor: 'Admin', type: 'attribute.update', message: 'Changed', target: { kind: `attribute.${kind}`, id: rest ?? '' } } }
    }
    return fail(404, `No fake route for ${method} ${path}`)
  }
  return { ...actual, adminRequest, storefrontApi: { ...actual.storefrontApi, load: vi.fn() } }
})

import { COLORS } from '../data/catalog.js'
import { DEFAULT_CONTENT } from '../data/content.js'
import {
  createProduct,
  deleteAttribute,
  deleteOrder,
  deleteProduct,
  findEditableProduct,
  getCatalog,
  getProductById,
  getSnapshot,
  loadAdminData,
  patchProduct,
  reorderAttributes,
  resetStoreForTests,
  saveAttribute,
  saveCollection,
  setVariantAvailable,
  setVariantStock,
  updateOrderStatus,
  updateProduct,
  updateSetBuilder,
  updateSettings,
} from './store.js'
import { createSeedData } from './seed.js'
import { sanitizeOrder, sanitizeStoreData } from './schema.js'
import { findVariant, getAvailability, listCombinations } from '../lib/variants.js'
import { calculateTotals, resolveCartLine } from '../lib/pricing.js'
import { addLineToCart, sanitizeCart } from '../lib/cart.js'
import { makeCustomSetLine, resolveSet, roleForProduct } from '../lib/customSet.js'
import { validateContent } from '../admin/pages/content/contentValidation.js'
import { blankProduct, toProduct, validateProduct } from '../admin/lib/productForm.js'

const DUVET = 'signature-duvet-cover'
const PILLOWCASES = 'signature-pillowcase-set'
const cotton = (color, size) => ({ material: 'organic-cotton', color, size })
const edit = async (id, mutate) => {
  const p = structuredClone(findEditableProduct(id))
  mutate(p)
  const result = await updateProduct(id, p)
  expect(result.ok, result.error).toBe(true)
}
const productLine = (productId, selection, quantity = 1) => ({ type: 'product', productId, selection, quantity })

beforeEach(() => {
  const seed = createSeedData()
  fake.state = { ...structuredClone(seed), orders: [] }
  fake.calls = []
  resetStoreForTests({ data: seed, paymentMethods: [], source: 'admin' })
})

describe('per-product options', () => {
  it('adding a colour to the duvet cover does not add it to pillow products or the shared presets', async () => {
    await edit(DUVET, (p) => p.colors.push({ id: 'terracotta', name: 'Terracotta', hex: '#C46A4A', enabled: true }))
    const duvet = getProductById(DUVET)
    expect(duvet.availableColors).toContain('terracotta')
    expect(findVariant(duvet, cotton('terracotta', 'queen')).price).toBe(89)
    // Restriction rules still apply to the new colour (linen is never made in Single).
    expect(findVariant(duvet, { material: 'linen', color: 'terracotta', size: 'single' })).toBeNull()
    for (const id of [PILLOWCASES, 'cloud-pillow', 'linen-duvet-cover']) expect(getProductById(id).availableColors).not.toContain('terracotta')
    expect(COLORS.terracotta).toBeUndefined()
    expect(getCatalog().optionIndex.color.terracotta.name).toBe('Terracotta')
  })

  it('a product save cannot rename a shared colour or size: labels always come from Store Attributes', async () => {
    await edit(DUVET, (p) => {
      p.colors.find((c) => c.id === 'sage').name = 'Moss'
      p.sizes.find((s) => s.id === 'queen').dims = '230 × 250 cm'
    })
    expect(getProductById(DUVET).optionInfo.color.sage.name).toBe('Forest Green')
    expect(getProductById(DUVET).optionInfo.size.queen.dims).toBe('220 × 240 cm')
  })

  it('price edits reach product pages, carts and custom sets', async () => {
    await edit(DUVET, (p) => (p.sizes.find((s) => s.id === 'queen').price = 95))
    expect(findVariant(getProductById(DUVET), cotton('white', 'queen')).price).toBe(95)
    expect(resolveCartLine(productLine(DUVET, cotton('white', 'queen'))).unitPrice).toBe(95)
    // Per-variant override wins over size + material price.
    await edit(DUVET, (p) => (p.variantSettings['organic-cotton|white|queen'] = { price: 80 }))
    expect(resolveCartLine(productLine(DUVET, cotton('white', 'queen'))).unitPrice).toBe(80)
    expect(findVariant(getProductById(DUVET), cotton('beige', 'queen')).price).toBe(95)
  })

  it('a disabled size is not selectable or purchasable, and cart lines for it are set aside, not deleted', async () => {
    await edit(DUVET, (p) => (p.sizes.find((s) => s.id === 'king').enabled = false))
    const duvet = getProductById(DUVET)
    expect(duvet.availableSizes).not.toContain('king')
    expect(addLineToCart([], productLine(DUVET, cotton('white', 'king'))).error).toBeTruthy()
    const stored = [productLine(DUVET, cotton('white', 'king'), 2), productLine(DUVET, cotton('white', 'queen'))]
    const lines = sanitizeCart(stored)
    expect(lines).toHaveLength(2)
    expect(lines.map((l) => resolveCartLine(l)).filter(Boolean)).toHaveLength(1)
    // Re-enabling brings the line back.
    await edit(DUVET, (p) => (p.sizes.find((s) => s.id === 'king').enabled = true))
    expect(resolveCartLine(lines[0]).quantity).toBe(2)
  })

  it('a withdrawn or restricted combination (e.g. King / Beige / Cotton) cannot be bought, while others stay available', async () => {
    expect((await setVariantAvailable(DUVET, cotton('beige', 'king'), false)).ok).toBe(true)
    const duvet = getProductById(DUVET)
    expect(findVariant(duvet, cotton('beige', 'king'))).toBeNull()
    expect(findVariant(duvet, cotton('white', 'king'))).toBeTruthy()
    expect(findVariant(duvet, cotton('beige', 'queen'))).toBeTruthy()
    expect(addLineToCart([], productLine(DUVET, cotton('beige', 'king'))).error).toBeTruthy()
    expect((await setVariantAvailable(DUVET, cotton('beige', 'king'), true)).ok).toBe(true)
    // The same restriction expressed as a rule:
    await edit(DUVET, (p) => p.unavailable.push({ material: 'organic-cotton', color: 'beige', size: 'king' }))
    const combo = listCombinations(findEditableProduct(DUVET)).find((c) => c.key === 'organic-cotton|beige|king')
    expect(combo.restricted).toBe(true)
    expect(findVariant(getProductById(DUVET), cotton('beige', 'king'))).toBeNull()
  })
})

describe('inventory', () => {
  it('rejects negative or fractional stock and updates availability', async () => {
    expect((await setVariantStock(DUVET, cotton('white', 'queen'), -1)).ok).toBe(false)
    expect((await setVariantStock(DUVET, cotton('white', 'queen'), 2.5)).ok).toBe(false)
    expect(fake.calls.filter((c) => c.endsWith('/variant'))).toHaveLength(0) // refused before any request
    expect((await setVariantStock(DUVET, cotton('white', 'queen'), 0)).ok).toBe(true)
    expect(addLineToCart([], productLine(DUVET, cotton('white', 'queen'))).error).toMatch(/sold out/)
    await setVariantStock(DUVET, cotton('white', 'queen'), 3)
    const v = findVariant(getProductById(DUVET), cotton('white', 'queen'))
    expect(getAvailability(v, getSnapshot().data.settings.inventory.lowStockThreshold).state).toBe('low')
    await updateSettings({ ...getSnapshot().data.settings, inventory: { lowStockThreshold: 2 } })
    expect(getAvailability(v, getSnapshot().data.settings.inventory.lowStockThreshold).state).toBe('in')
  })

  it('sends the stock the editor started from, so the server only writes what the admin changed', async () => {
    const base = structuredClone(findEditableProduct(DUVET))
    const p = structuredClone(base)
    p.sizes.find((s) => s.id === 'queen').price = 90
    const result = await updateProduct(DUVET, p, { base })
    expect(result.ok).toBe(true)
    expect(fake.calls).toContain(`PUT /products/${DUVET}`)
  })
})

describe('product status', () => {
  it('draft products disappear from the storefront and ready-made sets that contain them stop selling', async () => {
    expect((await patchProduct(PILLOWCASES, { status: 'draft' })).ok).toBe(true)
    expect(fake.calls).toContain(`PATCH /products/${PILLOWCASES}`)
    expect(getProductById(PILLOWCASES)).toBeNull()
    expect(getCatalog().allById[PILLOWCASES]).toBeTruthy()
    expect(addLineToCart([], productLine(PILLOWCASES, cotton('white', 'standard'))).error).toBeTruthy()
    expect(getProductById('signature-bedding-set')).toBeNull()
    expect(getCatalog().collectionsById.pillows.products.map((p) => p.id)).not.toContain(PILLOWCASES)
    await patchProduct(PILLOWCASES, { status: 'active' })
    expect(getProductById('signature-bedding-set').variants.length).toBeGreaterThan(0)
  })

  it('creates, validates and deletes a new product with its own options', async () => {
    const draft = { ...blankProduct({ id: '', today: '2026-10-17' }), name: 'Test Duvet', slug: 'test-duvet', status: 'active', images: ['duvetWhite1'] }
    expect(validateProduct(draft, { products: getSnapshot().data.products }).errors.variants).toBeTruthy()
    draft.sizes = [{ id: 'queen', name: 'Queen', dims: '', price: '120', enabled: true }]
    draft.colors = [{ id: 'white', name: 'White', hex: '#FFFFFF', enabled: true }]
    draft.materials = [{ id: 'linen', name: 'Linen', short: 'Linen', description: '', surcharge: '', enabled: true }]
    expect(validateProduct(draft, { products: getSnapshot().data.products }).errors).toEqual({})
    const result = await createProduct({ ...toProduct(draft), id: 'test-duvet' }, { collectionIds: ['duvet-covers'] })
    expect(result.ok).toBe(true)
    expect(getSnapshot().activity[0].type).toBe('product.create')
    expect(findVariant(getProductById('test-duvet'), { material: 'linen', color: 'white', size: 'queen' }).price).toBe(120)
    expect(getCatalog().collectionsById['duvet-covers'].productIds).toContain('test-duvet')
    expect(getCatalog().collectionsById.pillows.productIds).not.toContain('test-duvet')
    expect(roleForProduct(getProductById('test-duvet')).id).toBe('duvet')
    expect((await deleteProduct('test-duvet')).ok).toBe(true)
    expect(getCatalog().collectionsById['duvet-covers'].productIds).not.toContain('test-duvet')
    // Products inside a ready-made set can't be deleted (refused before asking the server).
    const callsBefore = fake.calls.length
    expect((await deleteProduct(PILLOWCASES)).ok).toBe(false)
    expect(fake.calls.length).toBe(callsBefore)
  })

  it('reports a refused save and keeps the data unchanged', async () => {
    fake.state.products = fake.state.products.filter((p) => p.id !== 'cloud-pillow') // deleted elsewhere
    const p = structuredClone(findEditableProduct('cloud-pillow'))
    p.name = 'Renamed'
    const result = await patchProduct('cloud-pillow', { featured: true })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/no longer exists/)
    expect(getSnapshot().lastSave.ok).toBe(false)
    expect(findEditableProduct('cloud-pillow').featured).toBe(true) // unchanged seed value
  })

  it('flags duplicate slugs; colour HEX values are validated in Store Attributes, not per product', () => {
    const p = structuredClone(findEditableProduct(DUVET))
    p.colors[0].hex = 'white'
    p.slug = 'cloud-pillow'
    const { errors } = validateProduct(p, { products: getSnapshot().data.products })
    expect(errors['color.0.hex']).toBeUndefined()
    expect(toProduct(p).colors[0].hex).toBe(getSnapshot().data.attributes.colors.find((c) => c.id === p.colors[0].id).hex)
    expect(errors.slug).toMatch(/already/)
    for (const product of getSnapshot().data.products) expect(validateProduct(product, { products: getSnapshot().data.products, previewVariants: product.bundle ? getCatalog().allById[product.id].variants : null }).errors, product.id).toEqual({})
  })
})

const findCollection = (id) => structuredClone(getSnapshot().data.collections.find((c) => c.id === id))

describe('collections', () => {
  it('uses the explicit, ordered product list and never adds products automatically', async () => {
    const pillows = getCatalog().collectionsById.pillows
    expect(pillows.products.every((p) => ['pillows', 'pillowcases'].includes(p.category))).toBe(true)
    const reordered = [...pillows.productIds].reverse()
    expect((await saveCollection({ ...findCollection('pillows'), productIds: reordered })).ok).toBe(true)
    expect(getCatalog().collectionsById.pillows.products.map((p) => p.id)).toEqual(reordered)
    expect((await saveCollection({ id: 'summer', title: 'Summer', subtitle: '', image: 'sand1', enabled: true, listed: true, productIds: [DUVET] }, { isNew: true })).ok).toBe(true)
    expect(getCatalog().collectionsById.summer.products.map((p) => p.id)).toEqual([DUVET])
    // Core collection URLs can't change.
    expect((await saveCollection({ ...findCollection('pillows'), id: 'pillows-2' }, { previousId: 'pillows' })).ok).toBe(false)
  })
})

describe('Build a Set', () => {
  const pillow = { productId: PILLOWCASES, selection: cotton('white', 'king-pillow'), quantity: 1 }
  const duvet = { productId: DUVET, selection: cotton('white', 'queen'), quantity: 1 }

  it('King pillows + Queen duvet is valid; the total is the plain sum; the set is ONE cart line with no savings', () => {
    const set = resolveSet({ pillow, duvet })
    expect(set.isComplete).toBe(true)
    expect(set.total).toBe(35 + 89)
    const { lines } = addLineToCart([], makeCustomSetLine({ pillow, duvet }))
    expect(lines).toHaveLength(1)
    const line = resolveCartLine(lines[0])
    expect(line.components).toHaveLength(2) // one Pillows & Pillowcases product + one duvet cover, nothing else
    expect(line.savings).toBe(0)
    expect(line.compareAtUnitPrice).toBeNull()
    expect(calculateTotals([line]).subtotal).toBe(124)
  })

  it('follows Admin price changes and eligibility', async () => {
    await edit(PILLOWCASES, (p) => (p.sizes.find((s) => s.id === 'king-pillow').price = 40))
    expect(resolveSet({ pillow, duvet }).total).toBe(40 + 89)
    await patchProduct(PILLOWCASES, { setEligible: false })
    expect(roleForProduct(getProductById(PILLOWCASES))).toBeNull()
    expect(resolveSet({ pillow, duvet }).isComplete).toBe(false)
    expect(getProductById(PILLOWCASES)).toBeTruthy() // still sold on its own
  })

  it('respects the pillow quantity limit from settings', async () => {
    await updateSetBuilder({ roles: { pillow: { hint: 'x', maxQuantity: 2 }, duvet: { hint: 'y', maxQuantity: 1 } } })
    expect(resolveSet({ pillow: { ...pillow, quantity: 2 }, duvet }).isComplete).toBe(true)
    expect(resolveSet({ pillow: { ...pillow, quantity: 3 }, duvet }).isComplete).toBe(false)
  })
})

describe('content, settings & orders', () => {
  it('the default content passes validation', () => {
    expect(validateContent(DEFAULT_CONTENT)).toEqual({})
  })

  it('shipping settings drive cart totals', async () => {
    const lines = addLineToCart([], productLine('cloud-pillow', { material: 'down-alternative', color: 'white', size: 'standard' })).lines.map((l) => resolveCartLine(l))
    expect(calculateTotals(lines).shipping).toBe(8)
    const settings = structuredClone(getSnapshot().data.settings)
    settings.shipping.freeThreshold = 40
    await updateSettings(settings)
    expect(calculateTotals(lines).shipping).toBe(0)
  })

  it('default settings keep Studio Pick-up switched off, like the database', () => {
    const pickup = createSeedData().settings.shipping.methods.find((m) => m.id === 'pickup')
    expect(pickup).toMatchObject({ name: 'Studio Pick-up', enabled: false })
  })

  it('loads orders from the API, changes their status and deletes only cancelled ones', async () => {
    fake.state.orders = [
      {
        id: '0b8a3a8e-0000-4000-8000-000000000001',
        number: 'FL100001',
        createdAt: '2026-11-15T10:00:00.000Z',
        status: 'placed',
        customer: { email: 'a@b.co', phone: '+961 70 000 000', firstName: 'A', lastName: 'B' },
        shippingAddress: { address: '1 Street', apartment: '', city: 'Beirut', postalCode: '', country: 'Lebanon' },
        shippingMethod: { id: 'standard', name: 'Standard Delivery', eta: '3–5 business days', price: 0 },
        payment: { methodId: 'cash_on_delivery', method: 'Cash on Delivery', status: 'pending' },
        notes: '',
        items: [{ type: 'product', productId: 'cloud-pillow', name: 'Cloud Pillow', quantity: 2, unitPrice: 49, total: 98, options: 'Standard · Down Alternative · White', imageKey: 'pillowTower', components: [] }],
        totals: { subtotal: 98, savings: 0, merchandise: 98, shipping: 0, total: 98, itemCount: 2 },
        history: [{ at: '2026-11-15T10:00:00.000Z', status: 'placed', note: 'Order placed at checkout.' }],
      },
    ]
    await loadAdminData()
    const id = fake.state.orders[0].id
    expect(getSnapshot().orders).toHaveLength(1)
    expect(getSnapshot().orders[0].payment.method).toBe('Cash on Delivery')
    expect((await deleteOrder(id)).ok).toBe(false) // only cancelled orders can be deleted
    expect((await updateOrderStatus(id, 'shipped')).ok).toBe(true)
    expect(getSnapshot().orders[0].history.map((h) => h.status)).toEqual(['placed', 'shipped'])
    expect((await updateOrderStatus(id, 'cancelled', 'Customer asked')).ok).toBe(true)
    expect((await updateOrderStatus(id, 'placed')).ok).toBe(false) // a cancelled order can't be reopened
    expect((await deleteOrder(id)).ok).toBe(true)
    expect(getSnapshot().orders).toHaveLength(0)
  })

  it('reads the legacy single "last demo order" snapshot', () => {
    const legacy = { number: 'DEMO-OLD', createdAt: '2026-01-02T10:00:00.000Z', email: 'x@y.co', name: 'X Y', items: [{ name: 'Cloud Pillow', quantity: 2, options: 'Standard', total: 98, imageKey: 'pillowTower' }], totals: { subtotal: 98, savings: 0, merchandise: 98, shipping: 0, total: 98, itemCount: 2 }, shipping: { id: 'standard', name: 'Standard Delivery', eta: '3–5 days', price: 8 }, address: { firstName: 'X', lastName: 'Y', email: 'x@y.co', phone: '1', address: 'Street', city: 'Beirut', country: 'Lebanon' } }
    const order = sanitizeOrder(legacy)
    expect(order.id).toBe('DEMO-OLD')
    expect(order.customer.firstName).toBe('X')
    expect(order.items[0].unitPrice).toBe(49)
  })
})

describe('stored data sanitising', () => {
  const seed = () => createSeedData()

  it('falls back to the seed for missing, corrupt or old-version data', () => {
    expect(sanitizeStoreData(null, seed(), 1).data.products).toHaveLength(seed().products.length)
    expect(sanitizeStoreData('garbage', seed(), 1).issues.length).toBe(1)
    expect(sanitizeStoreData({ version: 0, products: [] }, seed(), 1).data.products.length).toBe(seed().products.length)
  })

  it('skips invalid products, repairs bad values and keeps core collections', () => {
    const s = seed()
    const products = structuredClone(s.products)
    products[0].colors[0].hex = 'not-a-colour'
    products[0].variantSettings['organic-cotton|white|queen'] = { stock: -5, price: 'x' }
    products.push({ id: 'broken' }, null, { ...structuredClone(products[1]) }) // invalid, null, duplicate id
    const { data, issues } = sanitizeStoreData({ version: 1, products, collections: [{ id: 'BAD ID' }], content: { home: 7 }, settings: { currency: { code: 'XXX' } } }, s, 1)
    expect(data.products).toHaveLength(s.products.length)
    expect(data.products[0].colors[0].hex).toBe('#FFFFFF')
    expect(data.products[0].variantSettings['organic-cotton|white|queen']).toBeUndefined()
    expect(issues.length).toBeGreaterThanOrEqual(2)
    expect(data.collections.map((c) => c.id).sort()).toEqual(['bedding-sets', 'duvet-covers', 'pillows'])
    expect(data.content.home.hero.slides.length).toBe(3)
    expect(data.settings.currency.code).toBe('USD')
  })
})

describe('Store Attributes', () => {
  const attribute = (kind, id) => getSnapshot().data.attributes[kind].find((a) => a.id === id)

  it('renaming a shared colour or size updates every product, filter and cart label — prices stay as they were', async () => {
    const before = findVariant(getProductById(DUVET), cotton('sage', 'queen')).price
    expect((await saveAttribute('colors', { ...attribute('colors', 'sage'), name: 'Moss', hex: '#5A6B4C' })).ok).toBe(true)
    expect((await saveAttribute('sizes', { ...attribute('sizes', 'queen'), width: 230, length: 250, dims: '230 × 250 cm' })).ok).toBe(true)
    for (const id of [DUVET, 'linen-duvet-cover']) {
      expect(getProductById(id).optionInfo.color.sage.name).toBe('Moss')
      expect(getProductById(id).optionInfo.color.sage.hex).toBe('#5A6B4C')
      expect(getProductById(id).optionInfo.size.queen.dims).toBe('230 × 250 cm')
    }
    expect(getCatalog().optionIndex.color.sage).toMatchObject({ name: 'Moss', hex: '#5A6B4C' })
    expect(resolveCartLine(productLine(DUVET, cotton('sage', 'queen'))).options.find((o) => o.label === 'Colour').value).toBe('Moss')
    expect(findVariant(getProductById(DUVET), cotton('sage', 'queen')).price).toBe(before)
  })

  it('a material default surcharge never changes the surcharge or prices of products that already use it', async () => {
    const prices = getProductById('linen-duvet-cover').variants.map((v) => v.price)
    const surcharges = getSnapshot().data.products.flatMap((p) => p.materials.filter((m) => m.id === 'linen').map((m) => m.surcharge))
    expect((await saveAttribute('materials', { ...attribute('materials', 'linen'), defaultSurcharge: 99 })).ok).toBe(true)
    expect(getProductById('linen-duvet-cover').variants.map((v) => v.price)).toEqual(prices)
    expect(getSnapshot().data.products.flatMap((p) => p.materials.filter((m) => m.id === 'linen').map((m) => m.surcharge))).toEqual(surcharges)
  })

  it('deactivating a colour withdraws its variants on every product (carts set the line aside) and keeps the assignment; reactivating restores it', async () => {
    const white = attribute('colors', 'white')
    const line = productLine(DUVET, cotton('white', 'queen'))
    expect(resolveCartLine(line)).toBeTruthy()
    expect((await saveAttribute('colors', { ...white, active: false })).ok).toBe(true)
    for (const p of getCatalog().all) expect(p.availableColors).not.toContain('white')
    expect(getCatalog().products.some((p) => p.variants.some((v) => v.color === 'white'))).toBe(false)
    expect(findEditableProduct(DUVET).colors.some((c) => c.id === 'white')).toBe(true)
    expect(resolveCartLine(line)).toBeNull()
    expect(sanitizeCart([line])).toHaveLength(1)
    expect((await saveAttribute('colors', { ...white, active: true })).ok).toBe(true)
    expect(resolveCartLine(line)).toBeTruthy()
  })

  it('categories: names come from Store Attributes, a category with active products stays active, Build a Set follows the category step', async () => {
    expect((await saveAttribute('categories', { ...attribute('categories', 'pillowcases'), name: 'Cases' })).ok).toBe(true)
    expect(getProductById(PILLOWCASES).categoryName).toBe('Cases')
    expect(getCatalog().categoriesById.pillowcases.name).toBe('Cases')
    const refused = await saveAttribute('categories', { ...attribute('categories', 'pillowcases'), active: false })
    expect(refused.ok).toBe(false)
    expect(attribute('categories', 'pillowcases').active).toBe(true)
    expect(roleForProduct(getProductById(PILLOWCASES))?.id).toBe('pillow')
    expect(roleForProduct(getProductById(DUVET))?.id).toBe('duvet')
  })

  it('new attributes can be added and reordered; attributes in use cannot be deleted, unused ones can', async () => {
    expect((await saveAttribute('colors', { id: 'terracotta', name: 'Terracotta', hex: '#C46A4A', active: true }, { isNew: true })).ok).toBe(true)
    expect(attribute('colors', 'terracotta').name).toBe('Terracotta')
    expect((await saveAttribute('colors', { id: 'terracotta', name: 'Again', hex: '#000000', active: true }, { isNew: true })).ok).toBe(false)
    // A new attribute is never assigned to products automatically.
    expect(getSnapshot().data.products.some((p) => p.colors.some((c) => c.id === 'terracotta'))).toBe(false)
    expect((await reorderAttributes('colors', ['terracotta', 'white', 'beige', 'taupe', 'gold', 'sage', 'black'])).ok).toBe(true)
    expect(getSnapshot().data.attributes.colors[0].id).toBe('terracotta')
    expect(getCatalog().optionIndex.color.terracotta.order).toBe(1)
    expect((await deleteAttribute('colors', 'white')).ok).toBe(false)
    expect((await deleteAttribute('colors', 'terracotta')).ok).toBe(true)
    expect(attribute('colors', 'terracotta')).toBeUndefined()
  })

  it('a product can only be saved with assigned attributes that exist; inactive ones can stay but not be newly added', async () => {
    const product = toProduct(findEditableProduct(DUVET))
    expect(validateProduct(product, { products: getSnapshot().data.products, initial: findEditableProduct(DUVET) }).errors).toEqual({})
    await saveAttribute('colors', { ...attribute('colors', 'black'), active: false })
    const withBlack = { ...product, colors: [...product.colors.filter((c) => c.id !== 'black'), { id: 'black', name: 'Black', hex: '#000000', enabled: true }] }
    const initialWithoutBlack = { ...findEditableProduct(DUVET), colors: findEditableProduct(DUVET).colors.filter((c) => c.id !== 'black') }
    expect(Object.keys(validateProduct(withBlack, { products: getSnapshot().data.products, initial: initialWithoutBlack }).errors).join(' ')).toMatch(/color\./)
    const unknown = { ...product, sizes: [...product.sizes, { id: 'nope', name: 'Nope', dims: '', price: 10, enabled: true }] }
    expect(Object.keys(validateProduct(unknown, { products: getSnapshot().data.products, initial: findEditableProduct(DUVET) }).errors).join(' ')).toMatch(/size\./)
  })

  it('the API payload drives the attributes; a payload without attributes keeps the bundled ones', () => {
    const seed = createSeedData()
    const { data } = sanitizeStoreData({ version: 1, ...seed, attributes: { ...seed.attributes, colors: [{ id: 'white', name: 'Snow', hex: 'nope', sortOrder: 2 }, { id: 'bad id', name: 'x' }] } }, seed, 1)
    expect(data.attributes.colors).toEqual([{ id: 'white', name: 'Snow', hex: '#FFFFFF', active: true, sortOrder: 2 }])
    const { data: legacy } = sanitizeStoreData({ version: 1, ...seed, attributes: undefined }, seed, 1)
    expect(legacy.attributes).toEqual(seed.attributes)
  })
})
