/** Storefront endpoints: catalog data, price check, order placement, newsletter sign-up. */
export function createPublicController({ storefront, checkout, newsletter, config }) {
  return {
    health: (_req, res) => {
      res.set('Cache-Control', 'no-store').json({ status: 'ok', checkoutEnabled: config.checkoutEnabled })
    },

    storefront: async (_req, res) => {
      const data = await storefront.getStorefront()
      // Browsers revalidate every time (cheap 304 with the ETag) so Admin changes appear immediately.
      res.set('Cache-Control', 'no-cache').json(data)
    },

    quote: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await checkout.quote(req.body))
    },

    placeOrder: async (req, res) => {
      // The order's owner is the VERIFIED session's user, never an id sent by the browser.
      const summary = await checkout.placeOrder(req.body, req.customer)
      res.set('Cache-Control', 'no-store').status(summary?.duplicate ? 200 : 201).json({ order: summary })
    },

    subscribe: async (req, res) => {
      await newsletter.subscribe(req.body.email)
      res.set('Cache-Control', 'no-store').status(201).json({ subscribed: true })
    },
  }
}
