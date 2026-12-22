import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import * as admin from '../../src/validators/admin.js'
import { newsletterBody, orderBody, quoteBody } from '../../src/validators/public.js'

// The frontend's own catalog: every real product, the settings and Build a Set settings must be accepted.
const frontend = path.resolve(import.meta.dirname, '../../../frontend/src/store/seed.js')
const { createSeedData } = await import(pathToFileURL(frontend))
const seed = createSeedData()

const issues = (result) => (result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`))

test('all 18 storefront products pass the backend product validator unchanged', () => {
  assert.equal(seed.products.length, 18)
  for (const product of seed.products) {
    const result = admin.updateProductBody.safeParse({ product, base: { variantSettings: product.variantSettings } })
    assert.deepEqual(issues(result), [], product.id)
  }
})

test('invalid products are refused before anything is written', () => {
  const p = structuredClone(seed.products[0])
  p.slug = 'Not A Slug'
  p.colors[0].hex = 'white'
  p.unavailable.push({ material: 'velvet' })
  p.relatedProducts.push(p.id)
  const found = issues(admin.updateProductBody.safeParse({ product: p }))
  assert.ok(found.some((i) => i.startsWith('product.slug')))
  assert.ok(found.some((i) => i.startsWith('product.colors.0.hex')))
  assert.ok(found.some((i) => /doesn’t have/.test(i)))
  assert.ok(found.some((i) => /itself/.test(i)))
  const set = structuredClone(seed.products.find((x) => x.bundle))
  set.materials = [{ id: 'linen', name: 'Linen', surcharge: 0 }]
  set.bundle.components.push({ productId: set.id, quantity: 1 })
  const setIssues = issues(admin.updateProductBody.safeParse({ product: set }))
  assert.ok(setIssues.some((i) => /no options of its own/.test(i)))
  assert.ok(setIssues.some((i) => /cannot contain itself/.test(i)))
  assert.ok(!admin.updateProductBody.safeParse({ product: { ...seed.products[0], slug: 'admin' } }).success)
  assert.ok(!admin.updateProductBody.safeParse({ product: { ...seed.products[0], images: ['javascript:alert(1)'] } }).success)
})

test('settings, Build a Set and content from the frontend are accepted; rule-breaking values are not', () => {
  assert.deepEqual(issues(admin.settingsBody.safeParse({ settings: seed.settings })), [])
  const noEnabled = structuredClone(seed.settings)
  noEnabled.shipping.methods.forEach((m) => (m.enabled = false))
  assert.ok(issues(admin.settingsBody.safeParse({ settings: noEnabled })).some((i) => /at least one delivery method enabled/.test(i)))
  const badCountry = structuredClone(seed.settings)
  badCountry.checkout.defaultCountry = 'Atlantis'
  assert.ok(!admin.settingsBody.safeParse({ settings: badCountry }).success)
  assert.deepEqual(issues(admin.setBuilderBody.safeParse({ setBuilder: seed.setBuilder })), [])
  assert.ok(!admin.setBuilderBody.safeParse({ setBuilder: { roles: { pillow: { hint: '', maxQuantity: 2 }, duvet: { hint: '', maxQuantity: 2 } } } }).success)
  for (const [section, value] of Object.entries(seed.content)) assert.ok(admin.contentBody.safeParse({ value }).success, section)
  assert.ok(!admin.contentParams.safeParse({ section: 'secrets' }).success)
  for (const collection of seed.collections) assert.ok(admin.updateCollectionBody.safeParse({ collection }).success, collection.id)
})

test('the About page FAQ is checked field by field and normalised before it is written', () => {
  const faq = () => structuredClone(seed.content.about.faq)
  assert.deepEqual(issues(admin.contentBody.safeParse({ value: seed.content.about })), [])

  // A published question must answer something — the one rule that protects customers.
  const empty = faq()
  empty.items.find((i) => !i.published).published = true
  assert.ok(issues(admin.contentBody.safeParse({ value: { ...seed.content.about, faq: empty } })).some((i) => /needs an answer/.test(i)))

  // Ids are unique and a question can only sit in a category that exists.
  const dup = faq()
  dup.items[1].id = dup.items[0].id
  assert.ok(!admin.contentBody.safeParse({ value: { ...seed.content.about, faq: dup } }).success)
  const orphan = faq()
  orphan.items[0].categoryId = 'does-not-exist'
  assert.ok(issues(admin.contentBody.safeParse({ value: { ...seed.content.about, faq: orphan } })).some((i) => /category that no longer exists/.test(i)))

  // Oversized and malformed input is refused, not truncated.
  const long = faq()
  long.items[0].question = 'x'.repeat(201)
  assert.ok(!admin.contentBody.safeParse({ value: { ...seed.content.about, faq: long } }).success)
  for (const bad of [{ heading: '' }, { items: [{ id: 'Q 1', question: 'Q?', answer: 'A.' }] }, { categories: [{ id: 'a', name: '' }] }]) {
    assert.ok(!admin.contentBody.safeParse({ value: { faq: { ...faq(), ...bad } } }).success, JSON.stringify(bad))
  }

  // What is written is trimmed, with every optional field filled in.
  const result = admin.contentBody.safeParse({
    value: { faq: { heading: '  Help  ', categories: [{ id: 'orders', name: ' Orders ' }], items: [{ id: 'q1', question: ' Q? ', answer: ' A. ' }] } },
  })
  assert.deepEqual(result.data.value.faq, {
    enabled: true,
    heading: 'Help',
    intro: '',
    groupByCategory: true,
    categories: [{ id: 'orders', name: 'Orders', enabled: true }],
    items: [{ id: 'q1', categoryId: '', question: 'Q?', answer: 'A.', published: false }],
  })
})

test('variant and status changes', () => {
  assert.ok(admin.variantBody.safeParse({ selection: { material: 'linen', color: 'white', size: 'queen' }, stock: 0 }).success)
  assert.ok(!admin.variantBody.safeParse({ selection: { material: 'linen', color: 'white', size: 'queen' }, stock: -1 }).success)
  assert.ok(!admin.variantBody.safeParse({ selection: { material: 'linen', color: 'white', size: 'queen' }, stock: 2.5 }).success)
  assert.ok(!admin.variantBody.safeParse({ selection: { material: 'linen', color: 'white', size: 'queen' } }).success)
  assert.ok(!admin.patchProductBody.safeParse({ patch: {} }).success)
  assert.ok(!admin.patchProductBody.safeParse({ patch: { name: 'Hacked' } }).success) // only status / flags can be patched
  assert.equal(admin.patchProductBody.parse({ patch: { name: 'Hacked', featured: true } }).patch.name, undefined)
  assert.ok(admin.orderStatusBody.safeParse({ status: 'cancelled', note: 'Asked by phone' }).success)
  assert.ok(!admin.orderStatusBody.safeParse({ status: 'refunded' }).success)
  assert.ok(!admin.orderParams.safeParse({ id: 'FL100001' }).success)
})

const line = { type: 'product', productId: 'cloud-pillow', selection: { material: 'down-alternative', color: 'white', size: 'standard' }, quantity: 2 }

test('checkout requests: identifiers only, sane sizes; prices from the browser are dropped', () => {
  const parsed = quoteBody.parse({ lines: [{ ...line, unitPrice: 0.01 }], shippingMethodId: 'express' })
  assert.equal(parsed.lines[0].unitPrice, undefined)
  assert.ok(!quoteBody.safeParse({ lines: [] }).success)
  assert.ok(!quoteBody.safeParse({ lines: [{ ...line, quantity: 11 }] }).success)
  assert.ok(!quoteBody.safeParse({ lines: Array.from({ length: 51 }, () => line) }).success)
  const order = { checkoutToken: '3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b', customer: { email: 'a@b.co', phone: '+961 70 000 000', firstName: 'A', lastName: 'B' }, shippingAddress: { address: '1 Street', city: 'Beirut', country: 'Lebanon' }, shippingMethodId: 'standard', expectedTotal: 98, lines: [line] }
  assert.ok(orderBody.safeParse(order).success)
  assert.ok(!orderBody.safeParse({ ...order, checkoutToken: 'not-a-uuid' }).success)
  assert.ok(!orderBody.safeParse({ ...order, expectedTotal: undefined }).success)
  assert.equal(newsletterBody.parse({ email: '  Someone@Example.COM ' }).email, 'someone@example.com')
  assert.ok(!newsletterBody.safeParse({ email: 'not-an-email' }).success)
})

test('the hero display mode and video are checked; older content without them still saves', () => {
  const VIDEO = 'https://wxyz.supabase.co/storage/v1/object/public/site-videos/uploads/2026/12/0b6a1c1e-7d39-4f7e-9c4a-2d1f5e8a9b10/video.mp4'
  const home = (hero) => ({ ...seed.content.home, hero: { ...seed.content.home.hero, ...hero } })
  const { mode: _m, video: _v, ...legacyHero } = seed.content.home.hero
  const legacy = admin.contentBody.safeParse({ value: { ...seed.content.home, hero: legacyHero } })
  assert.deepEqual(issues(legacy), [])
  assert.equal(legacy.data.value.hero.mode, 'slideshow', 'missing mode means the slideshow')
  assert.equal(legacy.data.value.hero.slides.length, seed.content.home.hero.slides.length, 'slides are kept')
  assert.deepEqual(issues(admin.contentBody.safeParse({ value: home({ mode: 'video', video: { src: VIDEO, name: 'hero.mp4', type: 'video/mp4', bytes: 1200000, sha256: 'a'.repeat(64), uploadedAt: '2026-12-21T10:00:00.000Z' } }) })), [])
  assert.deepEqual(issues(admin.contentBody.safeParse({ value: home({ mode: 'slideshow', video: { src: VIDEO } }) })), [], 'the video is kept while the slideshow is shown')
  assert.ok(!admin.contentBody.safeParse({ value: home({ mode: 'video', video: { src: '' } }) }).success, 'Video Hero needs a video')
  assert.ok(!admin.contentBody.safeParse({ value: home({ mode: 'both' }) }).success)
  assert.ok(!admin.contentBody.safeParse({ value: home({ mode: 'video', video: { src: 'https://evil.example/v.mp4' } }) }).success)
  assert.ok(!admin.contentBody.safeParse({ value: home({ mode: 'video', video: { src: VIDEO.replace('https', 'javascript') } }) }).success)
  assert.ok(!admin.contentBody.safeParse({ value: home({ video: { src: VIDEO, bytes: 60 * 1024 * 1024 } }) }).success)
  assert.ok(!admin.contentBody.safeParse({ value: home({ video: { src: VIDEO, type: 'text/html' } }) }).success)
})

test('admin passwords: the API and the Admin form apply the same rules', async () => {
  const { adminNewPassword, adminPasswordChangeBody } = await import('../../src/validators/auth.js')
  const form = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../frontend/src/admin/lib/account.js')))
  const samples = [
    'Linen-Sheets-2026!', // every rule
    'Abcdefghij1!', // exactly 12
    'Short-Pass1!', // 12 with symbol
    'Short-Pa1!', // 10: too short
    'linen-sheets-2026!', // no uppercase
    'LINEN-SHEETS-2026!', // no lowercase
    'Linen-Sheets-Only!', // no number
    'LinenSheets20261', // no symbol
    `Aa1!${'x'.repeat(68)}`, // 72 characters
    `Aa1!${'x'.repeat(69)}`, // 73 characters
    `Aa1!${'é'.repeat(40)}`, // 44 characters but 84 bytes
    'Ünïcödé-Pässwörd-1', // non-ASCII symbols count as symbols
    '',
  ]
  for (const p of samples) {
    assert.equal(adminNewPassword.safeParse(p).success, form.adminPasswordProblem(p) === '', JSON.stringify(p))
  }
  // Mismatched confirmation and an unchanged password are refused, each on its own field.
  const paths = (body) => issues(adminPasswordChangeBody.safeParse(body)).map((i) => i.split(':')[0])
  assert.deepEqual(paths({ currentPassword: 'Old-Pass-2026!', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026?' }), ['confirmPassword'])
  assert.deepEqual(paths({ currentPassword: 'Linen-Sheets-2026!', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026!' }), ['newPassword'])
  assert.deepEqual(paths({ currentPassword: 'Old-Pass-2026!', newPassword: 'Linen-Sheets-2026!', confirmPassword: 'Linen-Sheets-2026!' }), [])
})
