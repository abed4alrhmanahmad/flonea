/**
 * Environment configuration. Fails fast with a clear message instead of starting half-configured, and
 * refuses key mix-ups that would be dangerous (a secret key in the publishable-key slot would give every
 * public request full database access).
 */

const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173', 'http://127.0.0.1:4173']

function jwtRole(key) {
  const parts = key.split('.')
  if (parts.length !== 3) return null
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role ?? null
  } catch {
    return null
  }
}

/** 'publishable' | 'secret' | 'unknown' | 'missing' — never logs or returns the key itself. */
export function keyKind(key) {
  if (!key) return 'missing'
  if (key.startsWith('sb_publishable_')) return 'publishable'
  if (key.startsWith('sb_secret_')) return 'secret'
  const role = jwtRole(key)
  if (role === 'anon') return 'publishable'
  if (role === 'service_role') return 'secret'
  return 'unknown'
}

const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean)

export function loadConfig(env = process.env) {
  const errors = []
  const nodeEnv = env.NODE_ENV || 'development'
  const isProduction = nodeEnv === 'production'

  const url = String(env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) {
    errors.push('SUPABASE_URL must be the project URL, e.g. https://<project-ref>.supabase.co')
  }

  const publishableKey = String(env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || '').trim()
  const secretKey = String(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  const publishableKind = keyKind(publishableKey)
  if (publishableKind === 'missing') errors.push('SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY) is required')
  if (publishableKind === 'secret') errors.push('SUPABASE_PUBLISHABLE_KEY contains a SECRET / service_role key. Put the publishable (anon) key there.')
  if (secretKey && keyKind(secretKey) === 'publishable') errors.push('SUPABASE_SECRET_KEY contains a publishable key. Put the secret (service_role) key there, or leave it empty.')

  // AI Studio (optional). Server-side only — never expose this key to the browser or a VITE_* variable.
  const geminiApiKey = String(env.GEMINI_API_KEY ?? '').trim()
  const geminiImageModel = String(env.GEMINI_IMAGE_MODEL ?? '').trim() || 'gemini-nano-banana-2.1'
  const cloudflareAccountId = String(env.CLOUDFLARE_ACCOUNT_ID ?? '').trim()
  const cloudflareApiToken = String(env.CLOUDFLARE_API_TOKEN ?? '').trim()
  const cloudflareImageModel = String(env.CLOUDFLARE_IMAGE_MODEL ?? '').trim() || '@cf/black-forest-labs/flux-2-klein-9b'
  // Hard cap on paid/metered image generations per server process (free-allowance protection).
  const aiMaxGenerations = Number(env.AI_MAX_GENERATIONS ?? 2)
  // Customer-facing limits, separate from the admin test counter above.
  const aiCustomerDailyLimit = Number(env.AI_CUSTOMER_DAILY_LIMIT ?? 25)
  // LOCAL DEVELOPMENT ONLY: enable AI customization for these product ids without writing to the
  // database. Lets the feature be exercised locally while production content stays untouched.
  // Ignored in production, where the admin per-product setting is the only switch.
  const aiForceProducts = isProduction ? [] : list(env.AI_CUSTOMIZATION_FORCE_PRODUCTS)
  if (!Number.isInteger(aiMaxGenerations) || aiMaxGenerations < 0 || aiMaxGenerations > 50) {
    errors.push('AI_MAX_GENERATIONS must be a whole number between 0 and 50')
  }
  if (!Number.isInteger(aiCustomerDailyLimit) || aiCustomerDailyLimit < 0 || aiCustomerDailyLimit > 1000) {
    errors.push('AI_CUSTOMER_DAILY_LIMIT must be a whole number between 0 and 1000')
  }

  const port = Number(env.PORT || 4000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.push('PORT must be a number between 1 and 65535')

  const trustProxy = env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? 0 : Number(env.TRUST_PROXY)
  if (!Number.isInteger(trustProxy) || trustProxy < 0) errors.push('TRUST_PROXY must be the number of proxies in front of the API (0, 1, …)')

  const allowedOrigins = env.ALLOWED_ORIGINS !== undefined ? list(env.ALLOWED_ORIGINS) : isProduction ? [] : DEV_ORIGINS
  for (const origin of allowedOrigins) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) errors.push(`ALLOWED_ORIGINS entry is not an origin: ${origin}`)
  }

  // Public address of the storefront, used for links in account e-mails (confirm, reset password).
  const publicSiteUrl = String(env.PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '')
  if (publicSiteUrl && !/^https:\/\/[^/\s]+$/.test(publicSiteUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicSiteUrl)) {
    errors.push('PUBLIC_SITE_URL must be the storefront origin, e.g. https://flonea.com')
  }

  const cacheSeconds = Number(env.STOREFRONT_CACHE_SECONDS ?? 15)
  if (!Number.isFinite(cacheSeconds) || cacheSeconds < 0 || cacheSeconds > 3600) errors.push('STOREFRONT_CACHE_SECONDS must be between 0 and 3600')
  const staleSeconds = Number(env.STOREFRONT_STALE_SECONDS ?? 60)
  if (!Number.isFinite(staleSeconds) || staleSeconds < 0 || staleSeconds > 3600) errors.push('STOREFRONT_STALE_SECONDS must be between 0 and 3600')

  if (errors.length) {
    const error = new Error(`Invalid backend configuration:\n  - ${errors.join('\n  - ')}`)
    error.code = 'CONFIG_INVALID'
    throw error
  }

  return Object.freeze({
    nodeEnv,
    isProduction,
    host: env.HOST || (isProduction ? '0.0.0.0' : '127.0.0.1'),
    port,
    trustProxy,
    allowedOrigins: Object.freeze(allowedOrigins),
    publicSiteUrl,
    storefrontCacheMs: Math.round(cacheSeconds * 1000),
    storefrontStaleMs: Math.round(staleSeconds * 1000),
    supabase: Object.freeze({ url, publishableKey, secretKey }),
    /** Order placement and newsletter sign-ups need the secret key; everything else works without it. */
    checkoutEnabled: Boolean(secretKey),
    ai: Object.freeze({ geminiApiKey, geminiImageModel, cloudflareAccountId, cloudflareApiToken, cloudflareImageModel, maxGenerations: aiMaxGenerations, customerDailyLimit: aiCustomerDailyLimit, forceProducts: Object.freeze(aiForceProducts) }),
    /** AI Studio reports "not configured" per provider; nothing else in the API is affected. */
    aiStudioEnabled: Boolean(geminiApiKey || (cloudflareAccountId && cloudflareApiToken)),
  })
}
