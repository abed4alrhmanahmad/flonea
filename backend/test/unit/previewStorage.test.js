import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPreviewPath, assertSafePreviewPath, assertPreviewBytes,
  createPreviewStore, PREVIEW_BUCKET, MAX_PREVIEW_BYTES,
} from '../../src/lib/previewStorage.js'

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'
const BS = String.fromCharCode(92)
/** HttpError carries the machine-readable reason on `.code`, not in the message. */
const code = (expected) => (err) => err.code === expected

test('the bucket is a dedicated private one, not the public image bucket', () => {
  assert.equal(PREVIEW_BUCKET, 'customization-previews')
  assert.notEqual(PREVIEW_BUCKET, 'site-images')
})

test('a preview path is inside the prefix and carries unguessable randomness', () => {
  const a = buildPreviewPath(ID)
  const b = buildPreviewPath(ID)
  assert.match(a, /^customizations\/3f2504e0-4f89-11d3-9a0c-0305e82c3301\/[0-9a-f]{32}\.webp$/)
  assert.notEqual(a, b, 'two paths for the same id must differ')
  assert.doesNotThrow(() => assertSafePreviewPath(a))
})

test('a path is refused unless the id is a real uuid', () => {
  for (const bad of ['', null, 'not-a-uuid', '../../etc/passwd', '3f2504e0']) {
    assert.throws(() => buildPreviewPath(bad), code('customization_invalid'))
  }
})

test('only webp, png and jpeg are accepted', () => {
  assert.match(buildPreviewPath(ID, 'image/png'), /\.png$/)
  assert.match(buildPreviewPath(ID, 'image/jpeg'), /\.jpg$/)
  for (const bad of ['image/svg+xml', 'text/html', 'image/gif', 'application/octet-stream']) {
    assert.throws(() => buildPreviewPath(ID, bad), code('preview_type'))
  }
})

test('path traversal and URL values are refused', () => {
  const rejected = [
    'customizations/../../secrets.webp',
    'customizations//double.webp',
    '/customizations/leading-slash.webp',
    'https://evil.example/x.webp',
    'http://localhost/x.webp',
    'site-images/logo.png',
    `customizations/a${BS}..${BS}b.webp`,
    `customizations/sub${BS}escape.webp`,
    `customizations/${'a'.repeat(400)}.webp`,
    'customizations/null\u0000byte.webp',
    '',
  ]
  for (const path of rejected) {
    assert.throws(() => assertSafePreviewPath(path), code('preview_path'),
      `should reject: ${JSON.stringify(path)}`)
  }
})

test('size and emptiness are enforced', () => {
  assert.throws(() => assertPreviewBytes(Buffer.alloc(0), 'image/webp'), code('preview_empty'))
  assert.throws(() => assertPreviewBytes(Buffer.alloc(MAX_PREVIEW_BYTES + 1), 'image/webp'), code('preview_too_large'))
  assert.throws(() => assertPreviewBytes(Buffer.alloc(16), 'image/svg+xml'), code('preview_type'))
  assert.doesNotThrow(() => assertPreviewBytes(Buffer.alloc(64), 'image/webp'))
})

test('save uploads without overwriting and returns the key', async () => {
  const calls = []
  const store = createPreviewStore({
    gateway: { service: { storage: { from: (b) => ({
      upload: (path, body, opts) => { calls.push({ b, path, opts, size: body.length }); return { error: null } },
    }) } } },
  })
  const path = await store.save(Buffer.alloc(32), { customizationId: ID })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].b, PREVIEW_BUCKET)
  assert.equal(calls[0].opts.upsert, false, 'must never overwrite an existing preview')
  assert.match(calls[0].opts.cacheControl, /no-store/)
  assert.equal(calls[0].path, path)
})

test('signedUrl refuses an unsafe path before Storage is ever called', async () => {
  let called = false
  const store = createPreviewStore({
    gateway: { service: { storage: { from: () => ({
      createSignedUrl: () => { called = true; return { data: { signedUrl: 'x' } } },
    }) } } },
  })
  await assert.rejects(() => store.signedUrl('../escape.webp'), code('preview_path'))
  assert.equal(called, false, 'Storage must not be reached with an unsafe path')
})

test('signedUrl asks for a short expiry and returns the url', async () => {
  let ttl = null
  const store = createPreviewStore({
    gateway: { service: { storage: { from: () => ({
      createSignedUrl: (_p, seconds) => { ttl = seconds; return { data: { signedUrl: 'https://signed.example/x' } } },
    }) } } },
  })
  const url = await store.signedUrl(buildPreviewPath(ID))
  assert.equal(url, 'https://signed.example/x')
  assert.ok(ttl > 0 && ttl <= 600, `expiry should be short, got ${ttl}`)
})

test('a failed signing returns null rather than leaking a broken url', async () => {
  const store = createPreviewStore({
    gateway: { service: { storage: { from: () => ({
      createSignedUrl: () => ({ data: null, error: { message: 'nope' } }),
    }) } } },
  })
  assert.equal(await store.signedUrl(buildPreviewPath(ID)), null)
})

test('without a service key nothing is uploaded and the failure is clean', async () => {
  const store = createPreviewStore({ gateway: { service: null } })
  await assert.rejects(() => store.save(Buffer.alloc(8), { customizationId: ID }), code('previews_unavailable'))
})
