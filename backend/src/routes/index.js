/**
 * API routes (all under /api). Every route exists because a feature of the current website needs it —
 * see docs/BACKEND_INTEGRATION.md for the feature → endpoint map.
 */
import { Router } from 'express'
import { requireAdmin, requireCustomer, optionalCustomer } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { newsletterBody, orderBody, quoteBody } from '../validators/public.js'
import { adminEmailChangeBody, adminPasswordChangeBody, loginBody, refreshBody } from '../validators/auth.js'
import * as a from '../validators/admin.js'
import * as c from '../validators/account.js'
import * as ai from '../validators/ai.js'

export function createRoutes({ controllers, auth, account, limits, isProduction = false }) {
  const { pub, session, admin, customer, aiStudio, customization } = controllers
  const signedIn = requireCustomer(account)
  const router = Router()

  // ─── Storefront ────────────────────────────────────────────────────────────
  router.get('/health', pub.health)
  router.get('/storefront', pub.storefront)
  router.post('/checkout/quote', limits.quote, validate({ body: quoteBody }), pub.quote)
  // Orders can only be placed by a signed-in customer (browsing, the cart and price checks stay open).
  router.post('/orders', limits.orders, requireCustomer(account, 'Please sign in or create an account to place your order.'), validate({ body: orderBody }), pub.placeOrder)
  router.post('/newsletter', limits.newsletter, validate({ body: newsletterBody }), pub.subscribe)

  // ─── AI customization (customers; no account needed) ──────────────────────
  // Ownership is the session secret in X-Customization-Secret, so one shopper can never read or
  // continue another's session. Generating costs money, so it is rate limited and capped server-side.
  if (customization) {
    router.get('/customization/availability/:productId', validate({ params: ai.customizationProductParams }), customization.availability)
    router.post('/customization/sessions', limits.customizationStart, validate({ body: ai.customizationStartBody }), customization.start)
    router.get('/customization/sessions/:id', validate({ params: ai.customizationParams }), customization.get)
    router.get('/customization/sessions/:id/preview', validate({ params: ai.customizationParams }), customization.preview)
    router.post('/customization/sessions/:id/messages', limits.customizationGenerate, validate({ params: ai.customizationParams, body: ai.customizationMessageBody }), customization.send)
    router.post('/customization/sessions/:id/approve', validate({ params: ai.customizationParams }), customization.approve)

    // ── Saved designs (after approval) ──────────────────────────────────────
    // Claiming needs a real session: this is the moment a guest design becomes the customer's.
    router.post('/customization/:id/claim', limits.customizationStart,
      requireCustomer(account, 'Please sign in to keep your personalised design.'),
      validate({ params: ai.customizationParams, body: ai.customizationClaimBody }), customization.claim)
    // Readable by the design's owner: a guest with the token, or the customer who claimed it.
    router.get('/customization/:id/preview-url', optionalCustomer(account),
      validate({ params: ai.customizationParams }), customization.previewUrl)
  }

  // ─── Customer accounts (Supabase Auth; separate from the Admin) ────────────
  router.post('/account/register', limits.register, validate({ body: c.registerBody }), customer.register)
  router.post('/account/session', limits.accountLogin, validate({ body: c.customerLoginBody }), customer.login)
  router.post('/account/session/refresh', limits.refresh, validate({ body: c.customerRefreshBody }), customer.refresh)
  router.delete('/account/session', customer.logout)
  router.post('/account/password/forgot', limits.recover, validate({ body: c.forgotPasswordBody }), customer.forgotPassword)
  router.post('/account/password/reset', limits.recover, validate({ body: c.resetPasswordBody }), customer.resetPassword)
  router.get('/account/me', signedIn, customer.me)
  router.put('/account/profile', signedIn, validate({ body: c.profileBody }), customer.updateProfile)
  router.put('/account/email', limits.recover, signedIn, validate({ body: c.changeEmailBody }), customer.changeEmail)
  router.put('/account/password', limits.accountLogin, signedIn, validate({ body: c.changePasswordBody }), customer.changePassword)
  router.get('/account/orders', signedIn, customer.orders)
  router.get('/account/orders/:id', signedIn, validate({ params: c.orderIdParams }), customer.order)

  // ─── Admin session (Supabase Auth) ─────────────────────────────────────────
  router.post('/admin/session', limits.login, validate({ body: loginBody }), session.login)
  router.post('/admin/session/refresh', limits.refresh, validate({ body: refreshBody }), session.refresh)
  router.get('/admin/session', requireAdmin(auth), session.me)
  router.delete('/admin/session', session.logout)

  // ─── Admin (every route below requires a signed-in admin) ──────────────────
  const adminRouter = Router()
  adminRouter.use(requireAdmin(auth))
  // The signed-in admin's own sign-in details (Admin → Settings). Both changes re-check the current password.
  adminRouter.get('/account', session.account)
  adminRouter.put('/account/email', limits.adminAccount, validate({ body: adminEmailChangeBody }), session.changeEmail)
  adminRouter.put('/account/password', limits.adminAccount, validate({ body: adminPasswordChangeBody }), session.changePassword)

  adminRouter.get('/store', admin.store)
  adminRouter.get('/orders', admin.orders)
  adminRouter.get('/activity', admin.activity)
  // Image upload from the Admin's device: the raw file (≤ 50 MB) is the body, streamed to disk, type checked
  // from its bytes. Deleting removes an uploaded image (original + optimized copies) — Admin only.
  adminRouter.post('/uploads', limits.uploads, admin.uploadImage)
  // Hero video (Admin → Content → Hero): MP4/WebM up to 50 MB, type checked from its bytes, stored in the
  // site-videos bucket. Videos are never deleted from here — removing one only clears the hero setting.
  adminRouter.post('/uploads/video', limits.uploads, admin.uploadVideo)
  adminRouter.delete('/uploads', validate({ body: a.uploadDeleteBody }), admin.deleteUpload)

  adminRouter.post('/products', validate({ body: a.createProductBody }), admin.createProduct)
  adminRouter.put('/products/:id', validate({ params: a.productParams, body: a.updateProductBody }), admin.updateProduct)
  adminRouter.patch('/products/:id', validate({ params: a.productParams, body: a.patchProductBody }), admin.patchProduct)
  adminRouter.delete('/products/:id', validate({ params: a.productParams, body: a.deleteBody }), admin.deleteProduct)
  adminRouter.patch('/products/:id/variant', validate({ params: a.productParams, body: a.variantBody }), admin.setVariant)

  // Store Attributes: categories | sizes | colors | materials. Ids never change; in-use items can't be deleted.
  adminRouter.post('/attributes/:kind', validate({ params: a.attributeKindParams, body: a.attributeBody }), admin.createAttribute)
  adminRouter.post('/attributes/:kind/reorder', validate({ params: a.attributeKindParams, body: a.reorderBody }), admin.reorderAttributes)
  adminRouter.put('/attributes/:kind/:id', validate({ params: a.attributeParams, body: a.attributeBody }), admin.updateAttribute)
  adminRouter.delete('/attributes/:kind/:id', validate({ params: a.attributeParams, body: a.deleteBody }), admin.deleteAttribute)

  adminRouter.post('/collections', validate({ body: a.createCollectionBody }), admin.createCollection)
  adminRouter.put('/collections/:id', validate({ params: a.collectionParams, body: a.updateCollectionBody }), admin.updateCollection)
  adminRouter.delete('/collections/:id', validate({ params: a.collectionParams, body: a.deleteBody }), admin.deleteCollection)

  adminRouter.put('/content/:section', validate({ params: a.contentParams, body: a.contentBody }), admin.updateContent)
  // Per-product AI customization settings (stored in site_content; no schema change).
  adminRouter.put('/ai-studio/products/:id', validate({ params: a.productParams, body: ai.aiProductConfigBody }), admin.updateAiStudioProduct)
  // DEVELOPMENT ONLY. In-memory product enablement for local testing — writes nothing to the
  // database and is not mounted at all when the API runs in production.
  if (!isProduction && customization) {
    adminRouter.put('/ai-studio/products/:id/dev-override', validate({ params: a.productParams, body: ai.aiDevOverrideBody }), customization.setDevOverride)
    adminRouter.delete('/ai-studio/products/:id/dev-override', validate({ params: a.productParams }), customization.clearDevOverride)
  }
  adminRouter.put('/settings', validate({ body: a.settingsBody }), admin.updateSettings)
  adminRouter.put('/set-builder', validate({ body: a.setBuilderBody }), admin.updateSetBuilder)

  // AI Studio (Phase 1 spike): admin-only provider evaluation. Previews are returned inline and
  // never stored, so nothing here is publicly reachable.
  if (aiStudio) {
    adminRouter.get('/ai/status', aiStudio.status)
    adminRouter.post('/ai/customize', limits.ai, validate({ body: ai.aiCustomizeBody }), aiStudio.customize)
  }

  adminRouter.post('/orders/:id/status', validate({ params: a.orderParams, body: a.orderStatusBody }), admin.setOrderStatus)
  adminRouter.delete('/orders/:id', validate({ params: a.orderParams }), admin.deleteOrder)
  adminRouter.delete('/activity', admin.clearActivity)

  router.use('/admin', adminRouter)
  return router
}
