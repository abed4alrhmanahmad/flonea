import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLibrary,
  compareProductRows,
  mapCollections,
  mapContent,
  mapProducts,
  mapSettings,
  planVariantSettings,
  productRow,
  publicAttributes,
  storedLibrary,
  removeCollectionFromHome,
  removeProductFromHome,
  renameCollectionInHome,
  settingsRows,
  variantPatchRow,
} from '../../src/mappers/catalog.js'
import { mapOrder } from '../../src/mappers/orders.js'

const T0 = '2026-11-15T19:03:13.672657+00:00'
const product = (id, extra = {}) => ({
  id, slug: id, kind: 'single', category_id: 'duvet-covers', name: id, tagline: '', description: '', status: 'active',
  is_featured: false, is_best_seller: false, is_new: false, set_eligible: true, sku_prefix: '', images: ['duvetWhite3'],
  image_alts: {}, specs: [['Closure', 'Hidden']], care: [], rating_average: '4.80', rating_count: 124, default_stock: 14,
  bundle_discount_percent: null, release_date: '2025-03-02', created_at: T0, updated_at: T0, bundle_color_images: {}, ...extra,
})

test('products come back in catalog order: creation time, then the original catalog order', () => {
  const rows = [product('cloud-pillow'), product('zz-new', { created_at: '2026-11-16T10:00:00Z', updated_at: '2026-11-16T10:00:00Z' }), product('signature-duvet-cover'), product('aaa-later', { created_at: '2026-11-16T09:00:00Z' })]
  assert.deepEqual([...rows].sort(compareProductRows).map((r) => r.id), ['signature-duvet-cover', 'cloud-pillow', 'aaa-later', 'zz-new'])
})

test('maps a single product with options, restrictions, variant overrides, colour galleries and related products', () => {
  const [p] = mapProducts({
    products: [product('signature-duvet-cover', { updated_at: '2026-11-16T10:00:00Z' })],
    materials: [{ product_id: 'signature-duvet-cover', id: 'linen', name: 'Stonewashed Linen', short_name: 'Linen', description: 'd', surcharge: '30.00', is_enabled: true, sort_order: 1 }, { product_id: 'signature-duvet-cover', id: 'organic-cotton', name: 'Organic Cotton', short_name: 'Organic Cotton', description: '', surcharge: '0.00', is_enabled: true, sort_order: 0 }],
    colors: [{ product_id: 'signature-duvet-cover', id: 'white', name: 'White', hex: '#FFFFFF', images: ['duvetWhite3', 'creamLinen'], is_enabled: true, sort_order: 0 }, { product_id: 'signature-duvet-cover', id: 'black', name: 'Black', hex: '#000000', images: [], is_enabled: false, sort_order: 1 }],
    sizes: [{ product_id: 'signature-duvet-cover', id: 'queen', name: 'Queen', dims: '220 × 240 cm', price: '89.00', is_enabled: true, sort_order: 0 }],
    variantSettings: [
      { product_id: 'signature-duvet-cover', material_id: 'linen', color_id: 'white', size_id: 'queen', stock: 3, price: null, is_available: true },
      { product_id: 'signature-duvet-cover', material_id: 'organic-cotton', color_id: 'white', size_id: 'queen', stock: null, price: '80.00', is_available: false },
    ],
    restrictions: [{ id: 2, product_id: 'signature-duvet-cover', material_id: 'linen', color_id: null, size_id: 'single' }, { id: 1, product_id: 'signature-duvet-cover', material_id: 'bamboo', color_id: 'black', size_id: null }],
    bundleComponents: [],
    related: [{ product_id: 'signature-duvet-cover', related_product_id: 'b', position: 1 }, { product_id: 'signature-duvet-cover', related_product_id: 'a', position: 0 }],
  })
  assert.deepEqual(p.materials.map((m) => [m.id, m.surcharge, m.short]), [['organic-cotton', 0, 'Organic Cotton'], ['linen', 30, 'Linen']])
  assert.deepEqual(p.colors.map((c) => [c.id, c.enabled]), [['white', true], ['black', false]])
  assert.deepEqual(p.colorImages, { white: ['duvetWhite3', 'creamLinen'] })
  assert.deepEqual(p.sizes[0], { id: 'queen', name: 'Queen', dims: '220 × 240 cm', price: 89, enabled: true })
  assert.deepEqual(p.unavailable, [{ material: 'bamboo', color: 'black' }, { material: 'linen', size: 'single' }])
  assert.deepEqual(p.variantSettings, { 'linen|white|queen': { stock: 3 }, 'organic-cotton|white|queen': { price: 80, available: false } })
  assert.deepEqual(p.relatedProducts, ['a', 'b'])
  assert.deepEqual(p.rating, { average: 4.8, count: 124 })
  assert.equal(p.createdAt, '2025-03-02')
  assert.equal(p.updatedAt, '2026-11-16T10:00:00.000Z')
  assert.equal(p.bundle, undefined)
})

test('maps a ready-made set; untouched products have no "updated" date', () => {
  const [set] = mapProducts({
    products: [product('signature-bedding-set', { kind: 'bundle', bundle_discount_percent: '10.00', default_stock: 0, bundle_color_images: { white: ['duvetWhite3'] } })],
    materials: [], colors: [], sizes: [], variantSettings: [], restrictions: [], related: [],
    bundleComponents: [{ bundle_product_id: 'signature-bedding-set', position: 1, component_product_id: 'signature-pillowcase-set', quantity: 1 }, { bundle_product_id: 'signature-bedding-set', position: 0, component_product_id: 'signature-duvet-cover', quantity: 1 }],
  })
  assert.deepEqual(set.bundle, { components: [{ productId: 'signature-duvet-cover', quantity: 1 }, { productId: 'signature-pillowcase-set', quantity: 1 }], discountPercent: 10 })
  assert.deepEqual(set.colorImages, { white: ['duvetWhite3'] })
  assert.equal(set.updatedAt, null)
  assert.deepEqual([set.materials, set.colors, set.sizes, set.variantSettings], [[], [], [], {}])
})

test('public collections include switched-off core collections as disabled placeholders', () => {
  const list = mapCollections([{ id: 'pillows', title: 'Pillows & Pillowcases', subtitle: '', image_ref: 'pillowStack', is_enabled: true, is_listed: true, sort_order: 2 }], [{ collection_id: 'pillows', product_id: 'b', position: 1 }, { collection_id: 'pillows', product_id: 'a', position: 0 }], { addHiddenCore: true })
  assert.deepEqual(list[0].productIds, ['a', 'b'])
  assert.deepEqual(list.slice(1).map((c) => [c.id, c.enabled]), [['duvet-covers', false], ['bedding-sets', false]])
})

test('settings round-trip between the database and the frontend shape', () => {
  const store = { store_name: 'FLONEA', logo_url: '', contact_email: 'hello@flonea.example', contact_phone: '', contact_hours: 'Mon–Fri', social_instagram: '', social_facebook: '', social_pinterest: '', currency_code: 'USD', free_shipping_threshold: '100.00', low_stock_threshold: 4, checkout_countries: ['Lebanon'], default_country: 'Lebanon' }
  const shipping = [{ id: 'express', name: 'Express Delivery', eta: '1–2 business days', price: '18.00', free_over_threshold: false, is_enabled: true, sort_order: 2 }, { id: 'standard', name: 'Standard Delivery', eta: '3–5 business days', price: '8.00', free_over_threshold: true, is_enabled: true, sort_order: 1 }]
  const settings = mapSettings(store, shipping)
  assert.deepEqual(settings.shipping.methods.map((m) => [m.id, m.price]), [['standard', 8], ['express', 18]])
  assert.equal(settings.shipping.freeThreshold, 100)
  const rows = settingsRows(settings)
  assert.equal(rows.store.free_shipping_threshold, 100)
  assert.deepEqual(rows.shipping.map((m) => [m.id, m.sort_order]), [['standard', 1], ['express', 2]])
})

test('product rows: kind, discount and colour galleries follow the product type', () => {
  const single = productRow({ id: 'x', slug: 'x', name: ' X ', category: 'pillows', status: 'draft', createdAt: '2026-01-01', defaultStock: 5, colorImages: { white: ['a'] }, materials: [], colors: [], sizes: [] })
  assert.equal(single.kind, 'single')
  assert.equal(single.bundle_discount_percent, null)
  assert.deepEqual(single.bundle_color_images, {})
  assert.equal(single.name, 'X')
  const bundle = productRow({ id: 'y', slug: 'y', name: 'Y', category: 'bedding-sets', status: 'active', createdAt: '2026-01-01', bundle: { discountPercent: 12, components: [] }, colorImages: { white: ['a'] } })
  assert.equal(bundle.kind, 'bundle')
  assert.equal(bundle.bundle_discount_percent, 12)
  assert.equal(bundle.default_stock, 0)
  assert.deepEqual(bundle.bundle_color_images, { white: ['a'] })
})

const editable = (variantSettings) => ({
  id: 'p', materials: [{ id: 'cotton' }], colors: [{ id: 'white' }, { id: 'sage' }], sizes: [{ id: 'queen' }, { id: 'king' }], variantSettings,
})

test('a product save never overwrites stock that orders reserved while the admin was editing', () => {
  // The admin opened the editor when white/queen had no override; an order then reserved stock (row: 12).
  const plan = planVariantSettings(editable({ 'cotton|white|queen': { price: 75 } }), { base: {}, current: { 'cotton|white|queen': { stock: 12 } } })
  assert.deepEqual(plan.upserts, [{ product_id: 'p', material_id: 'cotton', color_id: 'white', size_id: 'queen', stock: 12, price: 75, is_available: true }])
  assert.deepEqual(plan.deletes, [])
})

test('unchanged variants are not written; cleared overrides are deleted; removed options are skipped', () => {
  const base = { 'cotton|white|king': { stock: 2 }, 'cotton|sage|queen': { available: false }, 'cotton|white|single': { stock: 1 } }
  const next = { 'cotton|white|king': { stock: 2 }, 'cotton|white|single': { stock: 5 } }
  const plan = planVariantSettings(editable(next), { base, current: { 'cotton|white|king': { stock: 2 }, 'cotton|sage|queen': { available: false } } })
  assert.deepEqual(plan.upserts, [])
  assert.deepEqual(plan.deletes, [{ material_id: 'cotton', color_id: 'sage', size_id: 'queen' }])
})

test('an Inventory change names only the column that changed, so a reservation made at the same moment is kept', () => {
  const sel = { material: 'cotton', color: 'white', size: 'queen' }
  assert.deepEqual(variantPatchRow('p', sel, { stock: 7 }), { product_id: 'p', material_id: 'cotton', color_id: 'white', size_id: 'queen', stock: 7 })
  assert.deepEqual(variantPatchRow('p', sel, { available: false }), { product_id: 'p', material_id: 'cotton', color_id: 'white', size_id: 'queen', is_available: false })
})

test('Store Attributes: derived from product rows until saved, then the stored list wins; categories from the table', () => {
  const rows = {
    categories: [{ id: 'pillows', name: 'Pillows', singular_name: 'Pillow', set_role: 'pillow', sort_order: 2 }, { id: 'duvet-covers', name: 'Duvet Covers', set_role: 'duvet', sort_order: 1 }],
    stored: null,
    sizes: [{ product_id: 'a', id: 'standard', name: 'Standard', dims: '50 × 75 cm' }, { product_id: 'b', id: 'queen', name: 'Queen', dims: '220 × 240 cm' }],
    colors: [{ product_id: 'a', id: 'sage', name: 'Forest Green', hex: '#4d644f' }, { product_id: 'a', id: 'white', name: 'White', hex: '#FFFFFF' }],
    materials: [{ product_id: 'a', id: 'linen', name: 'Stonewashed Linen', short_name: 'Linen', description: 'd' }],
    products: [{ id: 'a', category_id: 'pillows' }, { id: 'b', category_id: 'duvet-covers' }],
  }
  const lib = buildLibrary(rows)
  const pub = publicAttributes(lib)
  assert.deepEqual(pub.sizes.map((s) => [s.id, s.dims, s.categoryIds.join('/')]), [['queen', '220 × 240 cm', 'duvet-covers'], ['standard', '50 × 75 cm', 'pillowcases/pillows']])
  assert.deepEqual(pub.colors.map((c) => [c.id, c.hex]), [['white', '#FFFFFF'], ['sage', '#4D644F']])
  assert.deepEqual(pub.categories.map((c) => [c.id, c.active]), [['duvet-covers', true], ['pillows', true]])
  assert.equal(pub.colors[0].suspended, undefined)
  // Saved list: renamed, deactivated, reordered — and a category flag.
  lib.colors[1] = { ...lib.colors[1], name: 'Moss', active: false, suspended: ['a'] }
  const stored = storedLibrary({ ...lib, categories: lib.categories.map((c) => (c.id === 'pillows' ? { ...c, active: false } : c)) })
  const again = publicAttributes(buildLibrary({ ...rows, stored }))
  assert.deepEqual(again.colors.find((c) => c.id === 'sage'), { id: 'sage', name: 'Moss', hex: '#4D644F', active: false, sortOrder: 2 })
  assert.equal(again.categories.find((c) => c.id === 'pillows').active, false)
  assert.deepEqual(buildLibrary({ ...rows, stored }).colors.find((c) => c.id === 'sage').suspended, ['a'])
})

test('the Store Attributes list stored with the navigation content is never sent as page content', () => {
  assert.deepEqual(mapContent([{ section: 'navigation', content: { links: [], storeAttributes: { colors: [] } } }]), { navigation: { links: [] } })
})

test('a visitor only ever receives published FAQ answers', () => {
  const faq = {
    enabled: true,
    heading: 'Frequently Asked Questions',
    groupByCategory: true,
    categories: [
      { id: 'orders', name: 'Orders', enabled: true },
      { id: 'secret', name: 'Internal', enabled: false },
    ],
    items: [
      { id: 'q1', categoryId: 'orders', question: 'How do I order?', answer: 'Add to cart, then checkout.', published: true },
      { id: 'q2', categoryId: 'orders', question: 'Our refund policy?', answer: 'DRAFT: ask the owner first.', published: false },
      { id: 'q3', categoryId: 'orders', question: 'No answer yet?', answer: '   ', published: true },
      { id: 'q4', categoryId: 'secret', question: 'Hidden category?', answer: 'Still answered.', published: true, internalNote: 'not for customers' },
    ],
  }
  const rows = [{ section: 'about', content: { heroTitle: 'Our story', faq } }]

  const visitor = mapContent(rows, { publicView: true }).about.faq
  assert.deepEqual(visitor.items, [
    { id: 'q1', categoryId: 'orders', question: 'How do I order?', answer: 'Add to cart, then checkout.', published: true },
    // The hidden category is gone, so the question is no longer in one — but it keeps its answer.
    { id: 'q4', categoryId: '', question: 'Hidden category?', answer: 'Still answered.', published: true },
  ])
  assert.deepEqual(visitor.categories.map((c) => c.id), ['orders'])
  // No draft text and no editor-only field survives the public mapping.
  assert.ok(!JSON.stringify(visitor).includes('DRAFT'))
  assert.ok(!JSON.stringify(visitor).includes('internalNote'))

  // The Admin reads the same row and sees everything, unchanged.
  const adminView = mapContent(rows).about.faq
  assert.deepEqual(adminView, faq)
  assert.equal(mapContent(rows).about.heroTitle, 'Our story')
})

test('content with no FAQ passes through both views untouched', () => {
  const rows = [{ section: 'about', content: { heroTitle: 'Our story' } }]
  assert.deepEqual(mapContent(rows, { publicView: true }), { about: { heroTitle: 'Our story' } })
  assert.deepEqual(mapContent(rows), { about: { heroTitle: 'Our story' } })
})

test('homepage references follow collection renames and deletions, and deleted products leave the manual order', () => {
  const home = { categories: { cards: [{ collectionId: 'summer' }, { collectionId: 'pillows' }] }, colors: { chips: [{ collectionId: 'summer' }] }, popular: { tabs: [{ order: ['a', 'b'] }, { order: [] }] } }
  assert.deepEqual(renameCollectionInHome(home, 'summer', 'sun').categories.cards[0].collectionId, 'sun')
  const removed = removeCollectionFromHome(home, 'summer')
  assert.deepEqual(removed.categories.cards, [{ collectionId: 'pillows' }])
  assert.equal(removed.colors.chips[0].collectionId, '')
  assert.deepEqual(removeProductFromHome(home, 'a').popular.tabs[0].order, ['b'])
  assert.deepEqual(home.popular.tabs[0].order, ['a', 'b']) // input untouched
})

test('orders map to the Admin order shape, with database ids and Build a Set components', () => {
  const order = mapOrder({
    id: 'uuid-1', order_number: 'FL100001', created_at: '2026-11-15T10:00:00Z', updated_at: '2026-11-15T10:00:00Z', status: 'placed',
    customer_email: 'a@b.co', customer_phone: '+96170000000', customer_first_name: 'A', customer_last_name: 'B',
    shipping_address: '1 Street', shipping_apartment: '', shipping_city: 'Beirut', shipping_postal_code: '', shipping_country: 'Lebanon',
    shipping_method_id: 'standard', shipping_method_name: 'Standard Delivery', shipping_method_eta: '3–5 business days',
    payment_method_id: 'cash_on_delivery', payment_method_name: 'Cash on Delivery', payment_status: 'pending', notes: '',
    item_count: 3, subtotal: '242.00', savings: '11.80', merchandise_total: '230.20', shipping_total: '0.00', total: '230.20',
    order_items: [
      { position: 1, line_type: 'custom-set', product_id: null, product_name: 'Custom Bedding Set', quantity: 1, unit_price: '124.00', line_total: '124.00', options_label: '…', image_ref: 'duvetWhite3', order_item_components: [{ position: 1, role: 'duvet', role_label: 'Duvet Cover', product_id: 'signature-duvet-cover', product_name: 'Signature Duvet Cover', quantity: 1, unit_price: '89.00', details: 'Queen' }, { position: 0, role: 'pillow', role_label: 'Pillows & Pillowcases', product_id: 'signature-pillowcase-set', product_name: 'Signature Pillowcase Set', quantity: 1, unit_price: '35.00', details: 'King' }] },
      { position: 0, line_type: 'set', product_id: 'signature-bedding-set', product_name: 'Signature Bedding Set', quantity: 1, unit_price: '106.20', line_total: '106.20', options_label: 'Queen · Organic Cotton · White', image_ref: 'duvetWhite3', order_item_components: [{ position: 0, role: null, product_name: 'x', quantity: 1, unit_price: '89.00' }] },
    ],
    order_status_history: [{ id: 2, created_at: '2026-11-15T11:00:00Z', status: 'processing', note: '' }, { id: 1, created_at: '2026-11-15T10:00:00Z', status: 'placed', note: 'Order placed at checkout.' }],
  })
  assert.equal(order.id, 'uuid-1')
  assert.equal(order.number, 'FL100001')
  assert.deepEqual(order.items.map((i) => i.type), ['set', 'custom-set'])
  assert.deepEqual(order.items[0].components, [])
  assert.deepEqual(order.items[1].components.map((c) => c.role), ['pillow', 'duvet'])
  assert.deepEqual(order.totals, { subtotal: 242, savings: 11.8, merchandise: 230.2, shipping: 0, total: 230.2, itemCount: 3 })
  assert.deepEqual(order.history.map((h) => h.status), ['placed', 'processing'])
  assert.equal(order.payment.method, 'Cash on Delivery')
})
