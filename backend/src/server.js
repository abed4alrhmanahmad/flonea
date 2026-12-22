/** Starts the FLONEA API: `npm run dev` (watch) or `npm start`. Configuration comes from the environment / .env. */
import { fileURLToPath } from 'node:url'
import { loadConfig } from './config.js'
import { createApp } from './app.js'
import { createLogger } from './lib/logger.js'
import { createGateway } from './lib/supabase.js'
import { createAuthApi } from './lib/authApi.js'
import { createStorefrontService } from './services/storefrontService.js'
import { createCheckoutService } from './services/checkoutService.js'
import { createNewsletterService } from './services/newsletterService.js'
import { createAuthService } from './services/authService.js'
import { createAdminService } from './services/adminService.js'
import { createAccountService } from './services/accountService.js'
import { createUploadService } from './services/uploadService.js'
import { createGeminiImageProvider } from './lib/imageProvider/gemini.js'
import { createCloudflareImageProvider } from './lib/imageProvider/cloudflare.js'
import { createAiStudioService } from './services/aiStudioService.js'
import { createCustomizationService } from './services/customizationService.js'
import { createPreviewStore } from './lib/previewStorage.js'
import { createReferenceLoader } from './lib/referenceImage.js'

let config
try {
  config = loadConfig()
} catch (error) {
  console.error(error.message)
  console.error('Copy backend/.env.example to backend/.env and fill it in (see backend/README.md).')
  process.exit(1)
}

const logger = createLogger({ json: config.isProduction })
const gateway = createGateway(config.supabase)
const authApi = createAuthApi(config.supabase)
const cloudflareProvider = createCloudflareImageProvider({ accountId: config.ai.cloudflareAccountId, apiToken: config.ai.cloudflareApiToken, model: config.ai.cloudflareImageModel })
const geminiProvider = createGeminiImageProvider({ apiKey: config.ai.geminiApiKey, model: config.ai.geminiImageModel })
const imageProviders = { gemini: geminiProvider, cloudflare: cloudflareProvider }

/**
 * The provider used when a request does not name one. AI_DEFAULT_PROVIDER decides; with it unset the
 * historical behaviour is kept (Cloudflare when configured, else Gemini).
 *
 * There is deliberately NO FALLBACK: whichever provider this resolves to is the only one the
 * customer journey uses, and if it fails the request fails with that provider's real error. Silently
 * retrying on the other one would hide quota and billing problems and spend money twice.
 */
const defaultProviderId = config.ai.defaultProvider || (config.ai.cloudflareApiToken ? 'cloudflare' : 'gemini')
const customerProvider = imageProviders[defaultProviderId]
const storefront = createStorefrontService({ gateway, cacheMs: config.storefrontCacheMs, staleMs: config.storefrontStaleMs, logger })
const services = {
  storefront,
  checkout: createCheckoutService({ gateway, storefront }),
  newsletter: createNewsletterService({ gateway }),
  // allowedOrigins: where the admin's own email-confirmation link may return to (an Admin page there).
  auth: createAuthService({ authApi, gateway, allowedOrigins: [...config.allowedOrigins, config.publicSiteUrl].filter(Boolean) }),
  account: createAccountService({ authApi, gateway, allowedOrigins: [...config.allowedOrigins, config.publicSiteUrl].filter(Boolean) }),
  // `previews` lets order details carry a short-lived signed URL for a private design preview.
  admin: createAdminService({ storefront, logger, previews: createPreviewStore({ gateway, logger }) }),
  uploads: createUploadService({ gateway, logger }),
  // AI Studio (Phase 1 spike). Always wired so /api/admin/ai/status can report "not configured";
  // every generating call refuses until GEMINI_API_KEY is set.
  // Customer-facing AI customization (public, no account). Shares the verified Cloudflare provider.
  customization: createCustomizationService({
    // The resolved provider (AI_DEFAULT_PROVIDER). Was hardwired to Cloudflare.
    provider: customerProvider,
    storefront,
    loadReference: createReferenceLoader({
      storefront,
      siteUrl: config.publicSiteUrl || (config.isProduction ? '' : 'http://127.0.0.1:5173'),
      storageUrl: config.supabase.url,
    }),
    // Saving an approved design: the row is written with the service role and the preview goes to
    // the PRIVATE previews bucket (never the public site-images bucket).
    gateway,
    previews: createPreviewStore({ gateway, logger }),
    dailyLimit: config.ai.customerDailyLimit,
    forceProducts: config.ai.forceProducts,
    // Dev-only: remembers local enablement across restarts. Null in production.
    overrideFile: config.isProduction ? null : fileURLToPath(new URL('../.ai-studio-dev.json', import.meta.url)),
    logger,
  }),
  aiStudio: createAiStudioService({
    providers: imageProviders,
    defaultProvider: defaultProviderId,
    storefront,
    siteUrl: config.publicSiteUrl || (config.isProduction ? '' : 'http://127.0.0.1:5173'),
    storageUrl: config.supabase.url,
    maxGenerations: config.ai.maxGenerations,
    logger,
  }),
}

const app = createApp({ config, services, logger })
const server = app.listen(config.port, config.host, () => {
  logger.info(`FLONEA API listening on http://${config.host}:${config.port}/api`, {
    env: config.nodeEnv,
    checkout: config.checkoutEnabled ? 'enabled' : 'disabled (no SUPABASE_SECRET_KEY)',
    aiProvider: config.aiStudioEnabled
      ? `${defaultProviderId} (${customerProvider?.model}) · configured=${customerProvider?.isConfigured}`
      : 'disabled (no provider credentials)',
    allowedOrigins: config.allowedOrigins.length,
  })
})

// Large image uploads (up to 50 MB) on slow connections: allow up to 15 minutes per request.
server.requestTimeout = 15 * 60 * 1000

/**
 * Expired, unclaimed AI designs are swept here rather than by a database cron job.
 *
 * pg_cron is available on this project and free, but it could only DELETE the rows: the preview
 * objects live in private Storage, which SQL cannot reach, so a database-side job would leave
 * orphaned files behind for ever. purgeExpired() deletes the rows AND removes their objects, so the
 * sweep belongs in the API process. No new infrastructure, nothing scheduled externally, no cost.
 *
 * `unref()` means this timer never holds the process open, so shutdown and tests are unaffected.
 */
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000
if (services.customization && config.checkoutEnabled) {
  const sweep = async () => {
    try {
      const { removed } = await services.customization.purgeExpired()
      if (removed) logger.info('expired AI designs swept', { removed })
    } catch (error) {
      // Never fatal: the next run tries again, and checkout refuses an expired design anyway.
      logger.warn('expired AI design sweep failed', { err: error.message })
    }
  }
  // A few seconds after boot, then daily. Staggered so a restart loop cannot hammer the database.
  setTimeout(sweep, 30_000).unref()
  setInterval(sweep, SWEEP_EVERY_MS).unref()
}

const shutdown = () => server.close(() => process.exit(0))
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
