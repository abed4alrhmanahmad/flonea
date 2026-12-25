/**
 * AI Studio provider spike — unit tests. No network and no credentials: `fetch` is stubbed, so these
 * verify the exact request each provider sends, the response parsing, the free-generation budget,
 * the SSRF guard, and that every failure mode degrades safely without leaking credentials.
 */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { createGeminiImageProvider, extractImage, normalizeReference, nearestAspectRatio, GEMINI_ENDPOINT, API_REVISION, DEFAULT_IMAGE_MODEL } from '../../src/lib/imageProvider/gemini.js'
import { createCloudflareImageProvider, prepareReference, CF_IMAGE_MODEL, MAX_REFERENCE_EDGE } from '../../src/lib/imageProvider/cloudflare.js'
import { createAiStudioService, buildInstruction, resolveImageUrl, isAllowedReferenceUrl } from '../../src/services/aiStudioService.js'
import { loadConfig } from '../../src/config.js'
import { HttpError } from '../../src/lib/errors.js'

const KEY = 'test-key-not-a-real-credential'
const ACCOUNT = 'test-account-id'
const TOKEN = 'test-cf-token-not-real'
const PNG_B64 = Buffer.from('fake-png-bytes').toString('base64')
const reference = { mimeType: 'image/png', dataBase64: PNG_B64 }

const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const err = (status, body = {}) => ({ ok: false, status, json: async () => body })
const geminiReply = (data = 'AAAA', id = 'int_1') => ({
  id,
  model: DEFAULT_IMAGE_MODEL,
  steps: [
    { type: 'thought', content: [{ type: 'text', text: 'thinking' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Here you go.' }, { type: 'image', mime_type: 'image/jpeg', data }] },
  ],
  usage: { total_tokens: 1234 },
})

function recorder(reply) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return typeof reply === 'function' ? reply(calls.length) : reply
  }
  return { calls, fetchImpl }
}

/** A real 900x600 PNG, so sharp actually has something to downscale. */
const bigPng = () => sharp({ create: { width: 900, height: 600, channels: 3, background: { r: 200, g: 200, b: 200 } } }).png().toBuffer()

describe('Gemini image provider', () => {
  test('extractImage reads the convenience field and raw steps, ignoring thoughts', () => {
    assert.equal(extractImage({ output_image: { mime_type: 'image/jpeg', data: 'XYZ' } }).image.dataBase64, 'XYZ')
    const fromSteps = extractImage(geminiReply('ZZZ'))
    assert.equal(fromSteps.image.dataBase64, 'ZZZ')
    assert.equal(fromSteps.text, 'Here you go.')
    assert.equal(extractImage({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'no image' }] }] }).image, null)
  })

  test('without an API key nothing is sent', async () => {
    let called = false
    const provider = createGeminiImageProvider({ apiKey: '', fetchImpl: async () => { called = true; return ok({}) } })
    assert.equal(provider.isConfigured, false)
    await assert.rejects(() => provider.editImage({ instruction: 'x', reference }), (e) => e.code === 'ai_not_configured')
    assert.equal(called, false)
  })

  test('editImage sends the documented Interactions request', async () => {
    const { calls, fetchImpl } = recorder(ok(geminiReply('IMG1')))
    const provider = createGeminiImageProvider({ apiKey: KEY, fetchImpl })
    const result = await provider.editImage({ instruction: 'add a gold monogram', reference, imageSize: '2K' })
    const body = JSON.parse(calls[0].init.body)
    assert.equal(calls[0].url, GEMINI_ENDPOINT)
    assert.equal(calls[0].init.headers['x-goog-api-key'], KEY)
    assert.equal(calls[0].init.headers['Api-Revision'], API_REVISION)
    assert.equal(body.input[1].mime_type, 'image/png')
    assert.equal(body.response_format.mime_type, 'image/jpeg', 'the API only accepts JPEG output')
    assert.equal(result.image.dataBase64, 'IMG1')
  })

  test('errors map safely and never echo the key', async () => {
    for (const [status, code] of [[429, 'ai_rate_limited'], [400, 'ai_rejected'], [401, 'ai_not_configured'], [500, 'ai_unavailable']]) {
      const provider = createGeminiImageProvider({ apiKey: KEY, fetchImpl: async () => err(status, { error: { message: `boom ${KEY}` } }) })
      await assert.rejects(() => provider.editImage({ instruction: 'x', reference }), (e) => {
        assert.equal(e.code, code)
        assert.ok(!JSON.stringify({ m: e.message, d: e.details }).includes(KEY), `key leaked on ${status}`)
        return true
      })
    }
  })
})

describe('Cloudflare Workers AI provider', () => {
  test('prepareReference downscales below the documented 512x512 limit', async () => {
    const prepared = await prepareReference(await bigPng())
    assert.ok(prepared.width <= MAX_REFERENCE_EDGE && prepared.height <= MAX_REFERENCE_EDGE, `${prepared.width}x${prepared.height} must fit in ${MAX_REFERENCE_EDGE}`)
    assert.ok(prepared.width < 512 && prepared.height < 512)
  })

  test('without credentials nothing is sent', async () => {
    let called = false
    const provider = createCloudflareImageProvider({ accountId: '', apiToken: '', fetchImpl: async () => { called = true; return ok({}) } })
    assert.equal(provider.isConfigured, false)
    await assert.rejects(() => provider.editImage({ instruction: 'x', reference: { buffer: Buffer.from('x') } }), (e) => e.code === 'ai_not_configured')
    assert.equal(called, false)
  })

  test('editImage posts multipart with the documented field names', async () => {
    const { calls, fetchImpl } = recorder(ok({ result: { image: 'CFIMG' }, success: true }))
    const provider = createCloudflareImageProvider({ accountId: ACCOUNT, apiToken: TOKEN, fetchImpl })
    const result = await provider.editImage({ instruction: 'embroider AA', reference: { buffer: await bigPng() }, width: 1024, height: 1024 })

    const { url, init } = calls[0]
    assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/${CF_IMAGE_MODEL}`)
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`)
    assert.ok(!('Content-Type' in init.headers), 'fetch must set the multipart boundary itself')
    assert.ok(init.body instanceof FormData)
    assert.equal(init.body.get('prompt'), 'embroider AA')
    assert.ok(init.body.get('input_image_0'), 'reference must be sent as input_image_0')
    assert.equal(init.body.get('width'), '1024')
    assert.equal(init.body.get('height'), '1024')
    assert.equal(init.body.get('steps'), null, 'steps is not an accepted parameter for this distilled model')
    assert.equal(result.image.dataBase64, 'CFIMG')
    assert.ok(result.reference.width <= MAX_REFERENCE_EDGE)
  })

  test('response parses with or without the result envelope', async () => {
    for (const payload of [{ result: { image: 'A' } }, { image: 'A' }]) {
      const provider = createCloudflareImageProvider({ accountId: ACCOUNT, apiToken: TOKEN, fetchImpl: async () => ok(payload) })
      const r = await provider.editImage({ instruction: 'x', reference: { buffer: await bigPng() } })
      assert.equal(r.image.dataBase64, 'A')
    }
  })

  test('errors map safely and never echo account id or token', async () => {
    const png = await bigPng()
    for (const [status, code] of [[429, 'ai_rate_limited'], [400, 'ai_rejected'], [403, 'ai_not_configured'], [500, 'ai_unavailable']]) {
      const provider = createCloudflareImageProvider({
        accountId: ACCOUNT, apiToken: TOKEN,
        fetchImpl: async () => err(status, { errors: [{ code: 1000, message: `bad ${TOKEN} for ${ACCOUNT}` }] }),
      })
      await assert.rejects(() => provider.editImage({ instruction: 'x', reference: { buffer: png } }), (e) => {
        assert.equal(e.code, code)
        const serialized = JSON.stringify({ m: e.message, d: e.details })
        assert.ok(!serialized.includes(TOKEN), `token leaked on ${status}`)
        assert.ok(!serialized.includes(ACCOUNT), `account id leaked on ${status}`)
        return true
      })
    }
  })

  test('a failed call is never retried', async () => {
    const png = await bigPng()
    let n = 0
    const provider = createCloudflareImageProvider({ accountId: ACCOUNT, apiToken: TOKEN, fetchImpl: async () => { n += 1; return err(500, {}) } })
    await assert.rejects(() => provider.editImage({ instruction: 'x', reference: { buffer: png } }))
    assert.equal(n, 1, 'exactly one request, no retry')
  })

  test('a reply without an image fails rather than returning nothing', async () => {
    const png = await bigPng()
    const provider = createCloudflareImageProvider({ accountId: ACCOUNT, apiToken: TOKEN, fetchImpl: async () => ok({ result: {} }) })
    await assert.rejects(() => provider.editImage({ instruction: 'x', reference: { buffer: png } }), (e) => e.code === 'ai_no_image')
  })
})

describe('AI Studio service', () => {
  const product = { id: 'signature-duvet-cover', slug: 'signature-duvet-cover', name: 'Signature Duvet Cover', category: 'duvet-covers', images: ['duvetWhite3'] }
  const storefront = { getStorefront: async () => ({ products: [product] }) }
  const siteUrl = 'https://flonea.example'
  const storageUrl = 'https://proj.supabase.co'

  const stubProvider = (id = 'cloudflare') => ({
    id, model: 'test-model', isConfigured: true, calls: 0,
    async editImage() { this.calls += 1; return { interactionId: null, image: { mimeType: 'image/png', dataBase64: 'OUT' }, text: '', model: 'test-model', usage: null, ms: 5 } },
  })
  const imgFetch = async () => ({ ok: true, status: 200, headers: new Map([['content-type', 'image/jpeg']]), arrayBuffer: async () => Buffer.from('jpegbytes') })

  test('the instruction pins the product and demands exact text', () => {
    const text = buildInstruction({ product, request: 'embroider "Sarah" in gold' })
    assert.ok(text.includes('Signature Duvet Cover') && text.includes('embroider "Sarah" in gold'))
    for (const phrase of ['Keep the product itself unchanged', 'Do not restyle', 'spelled character for character']) assert.ok(text.includes(phrase))
  })

  test('image references resolve for keys, paths and absolute URLs', () => {
    assert.equal(resolveImageUrl('duvetWhite3', { siteUrl }), `${siteUrl}/images/duvetWhite3-lg.jpg`)
    assert.equal(resolveImageUrl('/images/x.jpg', { siteUrl }), `${siteUrl}/images/x.jpg`)
    assert.equal(resolveImageUrl('https://cdn.example/a.webp', { siteUrl }), 'https://cdn.example/a.webp')
  })

  test('SSRF guard allows only the storefront and Supabase Storage origins', () => {
    assert.equal(isAllowedReferenceUrl(`${siteUrl}/images/a.jpg`, { siteUrl, storageUrl }), true)
    assert.equal(isAllowedReferenceUrl(`${storageUrl}/storage/v1/object/public/x.webp`, { siteUrl, storageUrl }), true)
    for (const bad of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:4000/api/health', 'https://evil.example/x.png', 'file:///etc/passwd', 'not a url']) {
      assert.equal(isAllowedReferenceUrl(bad, { siteUrl, storageUrl }), false, `must refuse ${bad}`)
    }
  })

  test('parallel requests cannot spend past the generation cap', async () => {
    const provider = stubProvider()
    const service = createAiStudioService({ providers: { cloudflare: provider }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 1 })
    const results = await Promise.allSettled(['a', 'b', 'c'].map((request) => service.customize({ productId: 'signature-duvet-cover', request })))
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'ai_test_limit_reached'))
  })

  test('the generation budget is enforced server-side and only success consumes it', async () => {
    const provider = stubProvider()
    const service = createAiStudioService({ providers: { cloudflare: provider }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 2 })
    assert.equal(service.status().generations.remaining, 2)
    await service.customize({ productId: 'signature-duvet-cover', request: 'a' })
    await service.customize({ productId: 'signature-duvet-cover', request: 'b' })
    assert.equal(service.status().generations.remaining, 0)
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: 'c' }), (e) => e.status === 403 && e.code === 'ai_test_limit_reached')
    assert.equal(provider.calls, 2, 'the provider must not be called once the budget is spent')
  })

  test('a failed generation does not consume the budget', async () => {
    const failing = { id: 'cloudflare', model: 'm', isConfigured: true, editImage: async () => { throw new Error('upstream down') } }
    const service = createAiStudioService({ providers: { cloudflare: failing }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 2 })
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: 'x' }))
    assert.equal(service.status().generations.remaining, 2)
  })

  test('provider selection is explicit and never silently falls back', async () => {
    const cf = stubProvider('cloudflare')
    const gem = stubProvider('gemini')
    const service = createAiStudioService({ providers: { cloudflare: cf, gemini: gem }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 5 })
    await service.customize({ productId: 'signature-duvet-cover', request: 'x', provider: 'cloudflare' })
    assert.equal(cf.calls, 1)
    assert.equal(gem.calls, 0, 'selecting cloudflare must never call gemini')
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: 'x', provider: 'nope' }), (e) => e.code === 'ai_unknown_provider')
  })

  test('an unconfigured provider is refused before any budget is spent', async () => {
    const off = { id: 'cloudflare', model: 'm', isConfigured: false, editImage: async () => { throw new Error('should not run') } }
    const service = createAiStudioService({ providers: { cloudflare: off }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 2 })
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: 'x' }), (e) => e.code === 'ai_not_configured')
    assert.equal(service.status().generations.remaining, 2)
  })

  test('unknown product, empty request and an unreachable image fail cleanly', async () => {
    const service = createAiStudioService({
      providers: { cloudflare: stubProvider() }, defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, maxGenerations: 2,
      fetchImpl: async () => ({ ok: false, status: 404, headers: new Map(), arrayBuffer: async () => Buffer.alloc(0) }),
    })
    await assert.rejects(() => service.customize({ productId: 'nope', request: 'x' }), (e) => e.code === 'product_not_found')
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: '  ' }), (e) => e.code === 'ai_bad_request')
    await assert.rejects(() => service.customize({ productId: 'signature-duvet-cover', request: 'x' }), (e) => e.code === 'reference_unavailable')
  })

  test('status reports both providers without revealing anything secret', () => {
    const service = createAiStudioService({
      providers: {
        gemini: createGeminiImageProvider({ apiKey: KEY, fetchImpl: async () => ok({}) }),
        cloudflare: createCloudflareImageProvider({ accountId: ACCOUNT, apiToken: TOKEN, fetchImpl: async () => ok({}) }),
      },
      defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, maxGenerations: 2,
    })
    const status = service.status()
    assert.equal(status.providers.cloudflare.configured, true)
    assert.equal(status.providers.cloudflare.model, CF_IMAGE_MODEL)
    const s = JSON.stringify(status)
    assert.ok(!s.includes(KEY) && !s.includes(TOKEN) && !s.includes(ACCOUNT), 'status must not leak credentials')
  })
})

describe('generation budget: configurable and unlimited', () => {
  const product = { id: 'cloud-pillow', slug: 'cloud-pillow', name: 'Cloud Pillow', category: 'pillows', images: ['pillowStack'] }
  const storefront = { getStorefront: async () => ({ products: [product] }) }
  const siteUrl = 'https://flonea.example'
  const storageUrl = 'https://proj.supabase.co'
  const stubProvider = (id = 'cloudflare') => ({
    id, model: 'test-model', isConfigured: true, calls: 0,
    async editImage() { this.calls += 1; return { interactionId: null, image: { mimeType: 'image/png', dataBase64: 'OUT' }, text: '', model: 'test-model', usage: null, ms: 5 } },
  })
  const imgFetch = async () => ({ ok: true, status: 200, headers: new Map([['content-type', 'image/jpeg']]), arrayBuffer: async () => Buffer.from('jpegbytes') })

  const base = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  }

  test('the default is still a cap of 2 — unlimited is opt-in', () => {
    assert.equal(loadConfig({ ...base }).ai.maxGenerations, 2)
    assert.equal(loadConfig({ ...base }).ai.customerDailyLimit, 25)
  })

  test('an explicit number is honoured', () => {
    assert.equal(loadConfig({ ...base, AI_MAX_GENERATIONS: '7' }).ai.maxGenerations, 7)
    assert.equal(loadConfig({ ...base, AI_CUSTOMER_DAILY_LIMIT: '500' }).ai.customerDailyLimit, 500)
  })

  test('0 and "unlimited" both mean no local cap', () => {
    for (const value of ['0', 'unlimited', 'UNLIMITED']) {
      assert.equal(loadConfig({ ...base, AI_MAX_GENERATIONS: value }).ai.maxGenerations, Infinity, value)
      assert.equal(loadConfig({ ...base, AI_CUSTOMER_DAILY_LIMIT: value }).ai.customerDailyLimit, Infinity, value)
    }
  })

  test('unlimited is REFUSED in production, so a stray 0 cannot uncap a public server', () => {
    assert.throws(
      () => loadConfig({ ...base, NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://x.example', AI_MAX_GENERATIONS: '0' }),
      /AI_MAX_GENERATIONS cannot be unlimited in production/,
    )
    assert.throws(
      () => loadConfig({ ...base, NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://x.example', AI_CUSTOMER_DAILY_LIMIT: 'unlimited' }),
      /AI_CUSTOMER_DAILY_LIMIT cannot be unlimited in production/,
    )
  })

  test('nonsense values are rejected, not silently treated as unlimited', () => {
    for (const bad of ['abc', '-1', '2.5', '9999']) {
      assert.throws(() => loadConfig({ ...base, AI_MAX_GENERATIONS: bad }), /AI_MAX_GENERATIONS must be/, bad)
    }
  })

  test('AI_DEFAULT_PROVIDER selects the default provider, and is validated', () => {
    assert.equal(loadConfig({ ...base }).ai.defaultProvider, '', 'unset keeps the historical behaviour')
    assert.equal(loadConfig({ ...base, AI_DEFAULT_PROVIDER: 'gemini' }).ai.defaultProvider, 'gemini')
    assert.equal(loadConfig({ ...base, AI_DEFAULT_PROVIDER: 'GEMINI' }).ai.defaultProvider, 'gemini', 'case-insensitive')
    assert.throws(() => loadConfig({ ...base, AI_DEFAULT_PROVIDER: 'openai' }), /AI_DEFAULT_PROVIDER must be/)
  })

  test('the default provider is used when a request names none, with NO fallback on failure', async () => {
    const gemini = stubProvider('gemini')
    const cloudflare = stubProvider('cloudflare')
    const service = createAiStudioService({
      providers: { gemini, cloudflare }, defaultProvider: 'gemini',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    const res = await service.customize({ productId: 'cloud-pillow', request: 'x' })
    assert.equal(res.provider, 'gemini', 'the response reports the provider actually used')
    assert.equal(gemini.calls, 1)
    assert.equal(cloudflare.calls, 0, 'the other provider must not be touched')

    // A failing default must NOT silently fall back to the other provider.
    const angry = { id: 'gemini', model: 'g', isConfigured: true, calls: 0,
      async editImage() { this.calls += 1; throw new HttpError(429, 'ai_rate_limited', 'Google says no.') } }
    const noFallback = createAiStudioService({
      providers: { gemini: angry, cloudflare }, defaultProvider: 'gemini',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    await assert.rejects(() => noFallback.customize({ productId: 'cloud-pillow', request: 'x' }), (e) => e.code === 'ai_rate_limited')
    assert.equal(cloudflare.calls, 0, 'a Gemini failure must never spend money on Cloudflare')
  })

  test('a request can still name a provider explicitly, overriding the default', async () => {
    const gemini = stubProvider('gemini')
    const cloudflare = stubProvider('cloudflare')
    const service = createAiStudioService({
      providers: { gemini, cloudflare }, defaultProvider: 'gemini',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    const res = await service.customize({ productId: 'cloud-pillow', request: 'x', provider: 'cloudflare' })
    assert.equal(res.provider, 'cloudflare')
    assert.equal(gemini.calls, 0)
  })

  test('with a cap, the service still refuses past the budget', async () => {
    const provider = stubProvider('cloudflare')
    const service = createAiStudioService({
      providers: { cloudflare: provider }, defaultProvider: 'cloudflare',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: 1,
    })
    await service.customize({ productId: 'cloud-pillow', request: 'one' })
    await assert.rejects(
      () => service.customize({ productId: 'cloud-pillow', request: 'two' }),
      (e) => e.code === 'ai_test_limit_reached',
    )
    assert.equal(provider.calls, 1, 'the provider must not be called past the cap')
  })

  test('unlimited: the counter never rejects, and the status says so', async () => {
    const provider = stubProvider('cloudflare')
    const service = createAiStudioService({
      providers: { cloudflare: provider }, defaultProvider: 'cloudflare',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    for (let i = 0; i < 12; i += 1) await service.customize({ productId: 'cloud-pillow', request: 'go ' + i })
    assert.equal(provider.calls, 12, 'every request reached the provider')

    const status = service.status()
    assert.equal(status.generations.unlimited, true)
    assert.equal(status.generations.used, 12, 'usage is still counted for visibility')
    assert.equal(status.generations.max, null, 'JSON-safe: never Infinity')
    assert.equal(status.generations.remaining, null)
    assert.equal(JSON.parse(JSON.stringify(status)).generations.max, null, 'survives serialisation')
  })

  test('unlimited does NOT weaken provider errors: a 429 still surfaces', async () => {
    const angry = {
      id: 'cloudflare', model: 'm', isConfigured: true, calls: 0,
      async editImage() { this.calls += 1; throw new HttpError(429, 'ai_rate_limited', 'Provider says no.') },
    }
    const service = createAiStudioService({
      providers: { cloudflare: angry }, defaultProvider: 'cloudflare',
      storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    await assert.rejects(() => service.customize({ productId: 'cloud-pillow', request: 'x' }), (e) => e.code === 'ai_rate_limited')
    assert.equal(service.status().generations.used, 0, 'a failed call consumes nothing')
  })

  test('unlimited does not change the default provider or bypass "not configured"', async () => {
    const service = createAiStudioService({
      providers: { cloudflare: stubProvider('cloudflare'), gemini: { id: 'gemini', model: 'g', isConfigured: false, calls: 0, async editImage() { this.calls += 1 } } },
      defaultProvider: 'cloudflare', storefront, siteUrl, storageUrl, fetchImpl: imgFetch, maxGenerations: Infinity,
    })
    assert.equal(service.status().defaultProvider, 'cloudflare')
    await assert.rejects(
      () => service.customize({ productId: 'cloud-pillow', request: 'x', provider: 'gemini' }),
      (e) => e.code === 'ai_not_configured',
    )
  })
})


describe('Gemini accepts both reference dialects', () => {
  test('a raw buffer is sniffed and base64-encoded; the admin dialect passes through', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ccc' } }).png().toBuffer()
    const fromBuffer = await normalizeReference({ buffer: png })
    assert.equal(fromBuffer.mimeType, 'image/png', 'the real type is detected, not assumed')
    assert.ok(fromBuffer.dataBase64.length > 0)

    const jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#ccc' } }).jpeg().toBuffer()
    assert.equal((await normalizeReference({ buffer: jpeg })).mimeType, 'image/jpeg')

    const untouched = await normalizeReference({ dataBase64: 'AAA', mimeType: 'image/jpeg' })
    assert.equal(untouched.dataBase64, 'AAA')
  })

  test('an unsupported image type is refused before any request is made', async () => {
    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ccc' } }).gif().toBuffer()
    await assert.rejects(() => normalizeReference({ buffer: gif }), (e) => e.code === 'ai_bad_image')
  })

  test('width/height become the nearest supported aspect ratio', () => {
    assert.equal(nearestAspectRatio(1536, 1024), '3:2')
    assert.equal(nearestAspectRatio(1024, 1536), '2:3')
    assert.equal(nearestAspectRatio(1000, 1000), '1:1')
    assert.equal(nearestAspectRatio(1920, 1080), '16:9')
    assert.equal(nearestAspectRatio(0, 0), undefined)
  })

  test('the CUSTOMER dialect ({buffer}, width, height) produces a valid Gemini request', async () => {
    const png = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#ccc' } }).png().toBuffer()
    const calls = []
    const provider = createGeminiImageProvider({
      apiKey: 'test-key',
      fetchImpl: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return ok(geminiReply('IMG')) },
    })
    // This is exactly how customizationService calls it - it used to throw 'A reference image is required.'
    const res = await provider.editImage({ instruction: 'add initials AA', reference: { buffer: png }, width: 1536, height: 1024 })
    assert.equal(res.image.dataBase64, 'IMG')
    const body = calls[0].body
    const imagePart = body.input.find((i) => i.type === 'image')
    assert.ok(imagePart, 'the reference image is actually sent to Gemini')
    assert.equal(imagePart.mime_type, 'image/png')
    assert.ok(imagePart.data.length > 100, 'the image bytes are included, not a placeholder')
    assert.equal(body.response_format.aspect_ratio, '3:2', 'framing is preserved')
    assert.equal(body.response_format.mime_type, 'image/jpeg')
  })
})
