/**
 * Customer AI customization — unit tests.
 *
 * The provider is stubbed, so NO Cloudflare quota is consumed. These cover the parts that decide
 * whether the feature is safe and whether the conversation actually behaves conversationally:
 * spec accumulation, session ownership, both spending caps, and the disabled-by-default rule.
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { applyInstruction, buildPrompt, describeSpec, emptySpec, extractText } from '../../src/lib/customizationSpec.js'
import { createCustomizationService, outputSize, DEFAULT_PRODUCT_CONFIG } from '../../src/services/customizationService.js'
import { isAllowedReferenceUrl, resolveImageUrl } from '../../src/lib/referenceImage.js'

const product = { id: 'cloud-pillow', slug: 'cloud-pillow', name: 'Cloud Pillow', category: 'pillows', status: 'active', images: ['pillowStack'] }

/**
 * A real (tiny) PNG, so the approve path can run sharp on it exactly as it would in production.
 * AI generation itself is always mocked: no provider is ever called for real in these tests.
 */
const stubPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#cccccc' } })
  .png().toBuffer()

/** Captures what the service would write, so persistence logic is testable without a database. */
function makeFakeDb() {
  const rows = []
  const rpcCalls = []
  return {
    rows,
    rpcCalls,
    gateway: {
      service: {
        from: () => ({
          insert: (row) => { rows.push(row); return { error: null } },
          select: () => ({ eq: () => ({ maybeSingle: () => ({ data: rows[0] ?? null, error: null }) }) }),
        }),
        rpc: (name, args) => { rpcCalls.push({ name, args }); return { data: [{ id: args.p_customization_id }], error: null } },
      },
    },
  }
}

function makeFakePreviews() {
  const saved = []
  const removed = []
  return {
    saved,
    store: {
      save: async (buffer, { customizationId }) => {
        saved.push({ customizationId, bytes: buffer.length })
        return `customizations/${customizationId}/${'a'.repeat(32)}.webp`
      },
      signedUrl: async () => 'https://signed.example/preview',
      remove: async (path) => { removed.push(path); return true },
    },
    removed,
  }
}

function makeService({ enabled = true, maxRevisions = 5, dailyLimit = 25, surcharge = 0, fail = false } = {}) {
  const provider = {
    id: 'stub', model: 'stub-model', isConfigured: true, calls: 0, lastArgs: null,
    async editImage(args) {
      this.calls += 1
      this.lastArgs = args
      if (fail) throw new Error('provider exploded')
      return { image: { mimeType: 'image/png', dataBase64: stubPng.toString('base64') }, model: 'stub-model', ms: 5, usage: null }
    },
  }
  const storefront = {
    getStorefront: async () => ({
      products: [product],
      aiStudio: { products: { [product.id]: { ...DEFAULT_PRODUCT_CONFIG, enabled, maxRevisions, surcharge } } },
    }),
  }
  // The reference never goes through sharp here (dims are supplied), so it stays a cheap sentinel
  // the reference-selection test can assert on. Only the generated PREVIEW must be a real image.
  const loadReference = async () => ({ buffer: Buffer.from('original-photo'), dims: { width: 1600, height: 2400 }, ref: 'pillowStack' })
  const db = makeFakeDb()
  const previews = makeFakePreviews()
  const service = createCustomizationService({
    provider, storefront, loadReference, dailyLimit,
    gateway: db.gateway, previews: previews.store,
  })
  return { service, provider, db, previews }
}

const open = async (service) => {
  const s = await service.start({ productId: 'cloud-pillow' })
  return { id: s.sessionId, secret: s.secret }
}

describe('customization spec', () => {
  test('extracts the text from quotes or a named phrase', () => {
    assert.equal(extractText('Add the name "Sarah" in gold'), 'Sarah')
    assert.equal(extractText('embroider my initials AA please'), 'AA')
    assert.equal(extractText('make it smaller'), null)
  })

  test('each instruction updates only what it mentions — earlier choices survive', () => {
    let spec = emptySpec(product)
    spec = applyInstruction(spec, 'Add my initials AA in dark green embroidery on the upper-left corner')
    assert.equal(spec.text, 'AA')
    assert.equal(spec.threadColor, 'dark-green')
    assert.equal(spec.placement, 'upper-left')

    spec = applyInstruction(spec, 'make the embroidery smaller')
    assert.equal(spec.size, 'small')
    assert.equal(spec.text, 'AA', 'text must survive an unrelated change')
    assert.equal(spec.threadColor, 'dark-green', 'colour must survive an unrelated change')
    assert.equal(spec.placement, 'upper-left', 'placement must survive an unrelated change')

    spec = applyInstruction(spec, 'change the thread colour to beige')
    assert.equal(spec.threadColor, 'beige')
    assert.equal(spec.size, 'small', 'the size chosen a turn earlier must persist')

    spec = applyInstruction(spec, 'remove that and use the name "Sarah" instead')
    assert.equal(spec.text, 'Sarah')
    assert.equal(spec.threadColor, 'beige')
  })

  test('an instruction it cannot classify is kept verbatim rather than dropped', () => {
    const spec = applyInstruction(emptySpec(product), 'make it look hand-stitched by my grandmother')
    assert.ok(spec.notes.some((n) => /grandmother/.test(n)))
  })

  test('the prompt carries the whole design, but never the customer\u2019s text', () => {
    const spec = applyInstruction(emptySpec(product), 'initials AA in gold script lower-right')
    const prompt = buildPrompt({ product, spec, instruction: 'make it smaller', isFirstTurn: false })
    assert.ok(prompt.includes('already carries'), 'a follow-up must tell the model what is already there')
    assert.ok(prompt.includes('gold'), 'the design itself is still described')
    assert.ok(prompt.includes('Keep the product itself unchanged'))
    // The model must NOT be told the characters: it misspells them (and disjoins Arabic), which is
    // how a requested name came back wrong. They are composited afterwards from the spec.
    assert.ok(!prompt.includes('AA'), 'the requested text must not reach the image model')
    assert.ok(/Do not write, letter or spell any text/.test(prompt), 'the model is told to leave the area clear')
    // The spec and the human-facing summary still hold the exact text.
    assert.equal(spec.text, 'AA')
    assert.ok(describeSpec(spec).includes('\u201cAA\u201d'))
  })

  test('text is capped to the product limit', () => {
    const spec = applyInstruction(emptySpec(product), 'add the name "AbcdefghijklmnopqrstuvwxyZ"', { maxTextLength: 5 })
    assert.equal(spec.text.length, 5)
  })
})

describe('output sizing and reference safety', () => {
  test('the product photo aspect ratio is preserved, never squared', () => {
    const portrait = outputSize(1600, 2400)
    assert.ok(portrait.height > portrait.width, 'a portrait photo must stay portrait')
    assert.ok(Math.abs(portrait.width / portrait.height - 1600 / 2400) < 0.05)
    const landscape = outputSize(2400, 1600)
    assert.ok(landscape.width > landscape.height)
    for (const d of [portrait, landscape]) {
      assert.ok(d.width >= 256 && d.width <= 1920 && d.height >= 256 && d.height <= 1920, 'must stay inside the documented range')
    }
  })

  test('SSRF guard allows only trusted origins', () => {
    const opts = { siteUrl: 'https://flonea.example', storageUrl: 'https://proj.supabase.co' }
    assert.equal(isAllowedReferenceUrl('https://flonea.example/images/a.jpg', opts), true)
    for (const bad of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:4000/api/health', 'https://evil.example/x.png', 'file:///etc/passwd']) {
      assert.equal(isAllowedReferenceUrl(bad, opts), false, `must refuse ${bad}`)
    }
    assert.equal(resolveImageUrl('pillowStack', { siteUrl: 'https://flonea.example' }), 'https://flonea.example/images/pillowStack-lg.jpg')
  })
})

describe('customization sessions', () => {
  test('disabled by default: a product with no admin config cannot be customized', async () => {
    const storefront = { getStorefront: async () => ({ products: [product], aiStudio: { products: {} } }) }
    const service = createCustomizationService({ provider: { isConfigured: true }, storefront, loadReference: async () => ({}) })
    const a = await service.availability('cloud-pillow')
    assert.equal(a.enabled, false)
    assert.equal(a.reason, 'disabled_for_product')
    await assert.rejects(() => service.start({ productId: 'cloud-pillow' }), (e) => e.code === 'customization_disabled')
  })

  test('opening a session generates nothing', async () => {
    const { service, provider } = makeService()
    const s = await service.start({ productId: 'cloud-pillow' })
    assert.equal(provider.calls, 0, 'no image may be generated until the customer asks')
    assert.equal(s.revisions.used, 0)
    assert.equal(s.hasPreview, false)
    assert.ok(s.secret && s.sessionId)
  })

  test('a session belongs to its creator only', async () => {
    const { service } = makeService()
    const { id } = await open(service)
    await assert.rejects(() => service.send({ sessionId: id, secret: 'wrong-secret', message: 'x' }), (e) => e.code === 'session_forbidden')
    assert.throws(() => service.get(id, 'wrong-secret'), (e) => e.code === 'session_forbidden')
    assert.throws(() => service.get('11111111-1111-4111-8111-111111111111', 'x'), (e) => e.code === 'session_not_found')
  })

  test('the conversation keeps context across turns', async () => {
    const { service, provider } = makeService()
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'Add my initials AA in dark green on the upper-left corner' })
    const after = await service.send({ sessionId: id, secret, message: 'make it smaller' })

    assert.equal(after.spec.text, 'AA')
    assert.equal(after.spec.threadColor, 'dark-green')
    assert.equal(after.spec.size, 'small')
    assert.equal(after.turns.length, 4, 'both turns are kept in the transcript')
    assert.ok(!provider.lastArgs.instruction.includes('AA'), 'the follow-up must not hand the text to the model')
    assert.ok(provider.lastArgs.instruction.includes('dark green'), 'but it still describes the design')
    assert.equal(provider.calls, 2)
  })

  test('the first turn edits the product photo; later turns edit the previous preview', async () => {
    const { service, provider } = makeService()
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'add initials AA' })
    const firstRef = provider.lastArgs.reference.buffer.toString()
    assert.equal(firstRef, 'original-photo')
    await service.send({ sessionId: id, secret, message: 'make it smaller' })
    assert.notEqual(provider.lastArgs.reference.buffer.toString(), 'original-photo', 'iteration must build on the previous result')
  })

  test('the per-session revision cap is enforced server-side', async () => {
    const { service, provider } = makeService({ maxRevisions: 2 })
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'one' })
    await service.send({ sessionId: id, secret, message: 'two' })
    await assert.rejects(() => service.send({ sessionId: id, secret, message: 'three' }), (e) => e.code === 'revision_limit_reached')
    assert.equal(provider.calls, 2, 'the provider must not be called past the cap')
  })

  test('parallel requests cannot spend past the daily cap', async () => {
    const { service, provider } = makeService({ dailyLimit: 1 })
    const open = await Promise.all([1, 2, 3].map(() => service.start({ productId: 'cloud-pillow' })))
    const results = await Promise.allSettled(open.map((s) => service.send({ sessionId: s.sessionId, secret: s.secret, message: 'Add Lina in gold' })))
    assert.equal(provider.calls, 1)
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'daily_limit_reached'))
  })

  test('one session generates one image at a time, and a failure frees it again', async () => {
    const { service, provider } = makeService({ maxRevisions: 1 })
    const s = await service.start({ productId: 'cloud-pillow' })
    const send = () => service.send({ sessionId: s.sessionId, secret: s.secret, message: 'Add Lina in gold' })
    const results = await Promise.allSettled([send(), send()])
    assert.equal(provider.calls, 1)
    assert.equal(results.find((r) => r.status === 'rejected')?.reason.code, 'generation_in_progress')

    const failing = makeService({ fail: true, dailyLimit: 1 })
    const f = await failing.service.start({ productId: 'cloud-pillow' })
    for (let i = 0; i < 2; i += 1) {
      await assert.rejects(() => failing.service.send({ sessionId: f.sessionId, secret: f.secret, message: 'Add Lina in gold' }), /provider exploded/)
    }
    assert.equal(failing.provider.calls, 2)
  })

  test('the global daily cap stops generation across sessions', async () => {
    const { service, provider } = makeService({ dailyLimit: 1 })
    const a = await open(service)
    await service.send({ sessionId: a.id, secret: a.secret, message: 'one' })
    const b = await open(service)
    await assert.rejects(() => service.send({ sessionId: b.id, secret: b.secret, message: 'two' }), (e) => e.code === 'daily_limit_reached')
    assert.equal(provider.calls, 1)
  })

  test('a failed generation consumes no allowance and is not retried', async () => {
    const { service, provider } = makeService({ fail: true })
    const { id, secret } = await open(service)
    await assert.rejects(() => service.send({ sessionId: id, secret, message: 'x' }))
    assert.equal(provider.calls, 1, 'exactly one attempt — no retry')
    assert.equal(service.get(id, secret).revisions.used, 0, 'a failure must not cost a revision')
    assert.equal(service.stats().daily.used, 0)
  })

  test('approval freezes the design and blocks further edits', async () => {
    const { service } = makeService({ surcharge: 12 })
    const { id, secret } = await open(service)
    await assert.rejects(() => service.approve({ sessionId: id, secret }), (e) => e.code === 'nothing_to_approve')
    await service.send({ sessionId: id, secret, message: 'initials AA in gold' })
    const approved = await service.approve({ sessionId: id, secret })
    assert.equal(approved.approved, true)
    assert.equal(approved.surcharge, 12)
    assert.ok(approved.summary.includes('AA'))
    await assert.rejects(() => service.send({ sessionId: id, secret, message: 'more' }), (e) => e.code === 'session_approved')
  })

  test('approving saves the design: a row, a private preview, and a one-time guest token', async () => {
    const { service, db, previews } = makeService({ surcharge: 12 })
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'initials AA in gold, chest placement' })
    const approved = await service.approve({ sessionId: id, secret })

    assert.match(approved.customizationId, /^[0-9a-f-]{36}$/)
    assert.ok(approved.guestToken && approved.guestToken.length >= 20, 'the raw token is returned once')

    assert.equal(db.rows.length, 1, 'exactly one row is written')
    const row = db.rows[0]
    assert.equal(row.id, approved.customizationId)
    assert.equal(row.product_id, 'cloud-pillow')
    assert.equal(row.product_name, 'Cloud Pillow')
    assert.ok(row.approved_at, 'approved_at is stamped')
    assert.ok(row.expires_at, 'an unclaimed guest design expires')
    assert.equal(row.customer_id, undefined, 'a guest design has no customer yet')
    // The Admin must be able to tell which service made the design.
    assert.equal(row.provider, 'stub', 'the provider id is recorded (was empty: provider.name does not exist)')
    assert.equal(row.model, 'stub-model', 'the model is recorded')

    // The raw token must never be stored - only its SHA-256 digest.
    assert.match(row.guest_token_hash, /^[0-9a-f]{64}$/)
    assert.notEqual(row.guest_token_hash, approved.guestToken)
    assert.equal(row.guest_token_hash, createHash('sha256').update(approved.guestToken).digest('hex'))
    assert.ok(!JSON.stringify(row).includes(approved.guestToken), 'the raw token is nowhere in the row')

    // The preview goes to private storage as a key, and no image bytes land in the row.
    assert.equal(previews.saved.length, 1)
    assert.match(row.preview_path, /^customizations\//)
    assert.ok(!/^[a-z]+:\/\//.test(row.preview_path), 'a key, never a URL')
    assert.ok(!JSON.stringify(row).includes('base64'), 'no base64 image data in the row')
  })

  test('approving twice does not create a second row or a second token', async () => {
    const { service, db } = makeService()
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'initials AA' })
    const first = await service.approve({ sessionId: id, secret })
    const second = await service.approve({ sessionId: id, secret })
    assert.equal(db.rows.length, 1, 'idempotent: still one row')
    assert.equal(second.customizationId, first.customizationId)
    assert.equal(second.guestToken, first.guestToken)
  })

  test('the expiry sweep also removes the Storage objects, not just the rows', async () => {
    const previews = makeFakePreviews()
    const swept = [
      { id: 'a1', preview_path: 'customizations/a1/aaa.webp' },
      { id: 'b2', preview_path: 'customizations/b2/bbb.webp' },
      { id: 'c3', preview_path: '' },
    ]
    const service = createCustomizationService({
      provider: { isConfigured: true },
      storefront: { getStorefront: async () => ({ products: [], aiStudio: { products: {} } }) },
      loadReference: async () => ({}),
      previews: previews.store,
      gateway: { service: { rpc: async () => ({ data: swept, error: null }) } },
    })

    const result = await service.purgeExpired()
    assert.equal(result.removed, 3, 'every swept row is reported')
    assert.deepEqual(previews.removed, ['customizations/a1/aaa.webp', 'customizations/b2/bbb.webp'],
      'each stored preview is deleted, and a row with no preview is skipped')
  })

  test('a failing sweep is reported, never thrown: it must not take the server down', async () => {
    const service = createCustomizationService({
      provider: { isConfigured: true },
      storefront: { getStorefront: async () => ({ products: [], aiStudio: { products: {} } }) },
      loadReference: async () => ({}),
      previews: makeFakePreviews().store,
      gateway: { service: { rpc: async () => ({ data: null, error: { message: 'boom' } }) } },
    })
    assert.deepEqual(await service.purgeExpired(), { removed: 0 })
  })

  test('claiming requires a signed-in customer and passes the raw token to the database', async () => {
    const { service, db } = makeService()
    const { id, secret } = await open(service)
    await service.send({ sessionId: id, secret, message: 'initials AA' })
    const approved = await service.approve({ sessionId: id, secret })

    await assert.rejects(
      () => service.claim({ customizationId: approved.customizationId, guestToken: approved.guestToken }, null),
      (e) => e.code === 'auth_required',
    )

    const result = await service.claim(
      { customizationId: approved.customizationId, guestToken: approved.guestToken },
      { id: '11111111-2222-3333-4444-555555555555' },
    )
    assert.equal(result.claimed, true)
    const call = db.rpcCalls.find((c) => c.name === 'claim_customization')
    assert.ok(call, 'the atomic database claim is used, not a read-then-write in JS')
    assert.equal(call.args.p_customer_id, '11111111-2222-3333-4444-555555555555')
  })

  test('an empty message is refused before the provider is called', async () => {
    const { service, provider } = makeService()
    const { id, secret } = await open(service)
    await assert.rejects(() => service.send({ sessionId: id, secret, message: '   ' }), (e) => e.code === 'empty_message')
    assert.equal(provider.calls, 0)
  })

  test('the preview is only readable by the session owner', async () => {
    const { service } = makeService()
    const { id, secret } = await open(service)
    assert.throws(() => service.preview(id, secret), (e) => e.code === 'no_preview')
    await service.send({ sessionId: id, secret, message: 'initials AA' })
    assert.ok(service.preview(id, secret).buffer.length > 0)
    assert.throws(() => service.preview(id, 'someone-else'), (e) => e.code === 'session_forbidden')
  })
})
