/**
 * API routes (all under /api). Every route exists because a feature of the current website needs it —
 * see docs/BACKEND_INTEGRATION.md for the feature → endpoint map.
 */
import { Router } from 'express'
import { requireAdmin, requireCustomer } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import { newsletterBody, orderBody, quoteBody } from '../validators/public.js'
import { loginBody, refreshBody } from '../validators/auth.js'
import * as a from '../validators/admin.js'
import * as c from '../validators/account.js'

export function createRoutes({ controllers, auth, account, limits }) {
  const { pub, session, admin, customer } = controllers
  const signedIn = requireCustomer(account)
  const router = Router()

  // ─── Storefront ────────────────────────────────────────────────────────────
  router.get('/health', pub.health)
  router.get('/storefront', pub.storefront)
  router.post('/checkout/quote', limits.quote, validate({ body: quoteBody }), pub.quote)
  // Orders can only be placed by a signed-in customer (browsing, the cart and price checks stay open).
  router.post('/orders', limits.orders, requireCustomer(account, 'Please sign in or create an account to place your order.'), validate({ body: orderBody }), pub.placeOrder)
  router.post('/newsletter', limits.newsletter, validate({ body: newsletterBody }), pub.subscribe)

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
  adminRouter.get('/store', admin.store)
  adminRouter.get('/orders', admin.orders)
  adminRouter.get('/activity', admin.activity)
  // Image upload from the Admin's device: the raw file (≤ 50 MB) is the body, streamed to disk, type checked
  // from its bytes. Deleting removes an uploaded image (original + optimized copies) — Admin only.
  adminRouter.post('/uploads', limits.uploads, admin.uploadImage)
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
  adminRouter.put('/settings', validate({ body: a.settingsBody }), admin.updateSettings)
  adminRouter.put('/set-builder', validate({ body: a.setBuilderBody }), admin.updateSetBuilder)

  adminRouter.post('/orders/:id/status', validate({ params: a.orderParams, body: a.orderStatusBody }), admin.setOrderStatus)
  adminRouter.delete('/orders/:id', validate({ params: a.orderParams }), admin.deleteOrder)
  adminRouter.delete('/activity', admin.clearActivity)

  router.use('/admin', adminRouter)
  return router
}
