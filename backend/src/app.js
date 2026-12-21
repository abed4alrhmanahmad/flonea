/**
 * Express application. Everything it depends on is passed in, so tests can run the real HTTP stack
 * (routing, validation, auth guard, errors, headers) against fake services.
 */
import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import compression from 'compression'
import { createRoutes } from './routes/index.js'
import { createRateLimits } from './middleware/rateLimits.js'
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js'
import { requestLogger } from './middleware/requestLogger.js'
import { createPublicController } from './controllers/publicController.js'
import { createAuthController } from './controllers/authController.js'
import { createAdminController } from './controllers/adminController.js'
import { createAccountController } from './controllers/accountController.js'
import { createAiStudioController } from './controllers/aiStudioController.js'
import { createCustomizationController } from './controllers/customizationController.js'

export function createApp({ config, services, logger, rateLimits = createRateLimits() }) {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxy)
  app.set('etag', 'weak')

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }))
  app.use(
    '/api',
    cors({
      // Requests without an Origin header (server-to-server, curl) are not browser cross-origin calls.
      origin: (origin, done) => done(null, !origin || config.allowedOrigins.includes(origin)),
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      // X-Customization-Secret proves ownership of a guest AI customization session;
      // X-Customization-Token authorizes the signed preview link of a saved guest design.
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Customization-Secret', 'X-Customization-Token'],
      maxAge: 600,
    }),
  )
  app.use(compression())
  app.use(requestLogger(logger))
  app.use('/api', express.json({ limit: '512kb', strict: true }))
  app.use('/api', rateLimits.api)

  const controllers = {
    pub: createPublicController({ ...services, config }),
    session: createAuthController(services),
    admin: createAdminController(services),
    customer: createAccountController(services),
    // Only mounted when an AI provider is wired in (Phase 1 spike).
    ...(services.aiStudio ? { aiStudio: createAiStudioController(services) } : {}),
    ...(services.customization ? { customization: createCustomizationController(services) } : {}),
  }
  app.use('/api', createRoutes({ controllers, auth: services.auth, account: services.account, limits: rateLimits, isProduction: config.isProduction }))
  app.use('/api', notFoundHandler)
  app.use((req, res) => res.status(404).json({ error: { code: 'not_found', message: 'This server only serves the FLONEA API under /api.' } }))
  app.use(errorHandler(logger))
  return app
}
