import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyKind, loadConfig } from '../../src/config.js'

const jwt = (role) => `header.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.signature`
const base = { SUPABASE_URL: 'https://abcdefgh.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' }

test('recognises key kinds without exposing them', () => {
  assert.equal(keyKind('sb_publishable_x'), 'publishable')
  assert.equal(keyKind('sb_secret_x'), 'secret')
  assert.equal(keyKind(jwt('anon')), 'publishable')
  assert.equal(keyKind(jwt('service_role')), 'secret')
  assert.equal(keyKind(''), 'missing')
})

test('refuses a secret key in the publishable slot (it would give every visitor full access)', () => {
  assert.throws(() => loadConfig({ ...base, SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abc' }), /SECRET/)
  assert.throws(() => loadConfig({ ...base, SUPABASE_PUBLISHABLE_KEY: jwt('service_role') }), /SECRET/)
  assert.throws(() => loadConfig({ ...base, SUPABASE_SECRET_KEY: 'sb_publishable_abc' }), /publishable key/)
})

test('requires a project URL and a publishable key', () => {
  assert.throws(() => loadConfig({}), /SUPABASE_URL[\s\S]*SUPABASE_PUBLISHABLE_KEY/)
  assert.throws(() => loadConfig({ ...base, SUPABASE_URL: 'http://evil.example' }), /SUPABASE_URL/)
})

test('checkout is enabled only with a secret key; development allows the Vite origins', () => {
  const dev = loadConfig(base)
  assert.equal(dev.checkoutEnabled, false)
  assert.equal(dev.host, '127.0.0.1')
  assert.ok(dev.allowedOrigins.includes('http://localhost:5173'))
  const prod = loadConfig({ ...base, NODE_ENV: 'production', SUPABASE_SECRET_KEY: 'sb_secret_x', ALLOWED_ORIGINS: 'https://flonea.example/, https://www.flonea.example' })
  assert.equal(prod.checkoutEnabled, true)
  assert.equal(prod.host, '0.0.0.0')
  assert.deepEqual([...prod.allowedOrigins], ['https://flonea.example', 'https://www.flonea.example'])
  assert.deepEqual([...loadConfig({ ...base, NODE_ENV: 'production' }).allowedOrigins], [])
  assert.throws(() => loadConfig({ ...base, ALLOWED_ORIGINS: 'not an origin' }), /ALLOWED_ORIGINS/)
})

test('storefront cache settings: defaults 15 s fresh + 60 s served-while-refreshing; invalid values refused', () => {
  const c = loadConfig(base)
  assert.equal(c.storefrontCacheMs, 15000)
  assert.equal(c.storefrontStaleMs, 60000)
  assert.equal(loadConfig({ ...base, STOREFRONT_STALE_SECONDS: '0' }).storefrontStaleMs, 0)
  assert.throws(() => loadConfig({ ...base, STOREFRONT_STALE_SECONDS: '-1' }), /STOREFRONT_STALE_SECONDS/)
  assert.throws(() => loadConfig({ ...base, STOREFRONT_STALE_SECONDS: 'soon' }), /STOREFRONT_STALE_SECONDS/)
})
