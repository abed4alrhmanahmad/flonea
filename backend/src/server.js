/** Starts the FLONEA API: `npm run dev` (watch) or `npm start`. Configuration comes from the environment / .env. */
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
const storefront = createStorefrontService({ gateway, cacheMs: config.storefrontCacheMs, staleMs: config.storefrontStaleMs, logger })
const services = {
  storefront,
  checkout: createCheckoutService({ gateway, storefront }),
  newsletter: createNewsletterService({ gateway }),
  auth: createAuthService({ authApi, gateway }),
  account: createAccountService({ authApi, gateway, allowedOrigins: [...config.allowedOrigins, config.publicSiteUrl].filter(Boolean) }),
  admin: createAdminService({ storefront, logger }),
  uploads: createUploadService({ gateway, logger }),
}

const app = createApp({ config, services, logger })
const server = app.listen(config.port, config.host, () => {
  logger.info(`FLONEA API listening on http://${config.host}:${config.port}/api`, {
    env: config.nodeEnv,
    checkout: config.checkoutEnabled ? 'enabled' : 'disabled (no SUPABASE_SECRET_KEY)',
    allowedOrigins: config.allowedOrigins.length,
  })
})

// Large image uploads (up to 50 MB) on slow connections: allow up to 15 minutes per request.
server.requestTimeout = 15 * 60 * 1000

const shutdown = () => server.close(() => process.exit(0))
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
