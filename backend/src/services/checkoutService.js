/**
 * Checkout. Prices, discounts, stock, shipping and totals are decided ONLY by the database functions
 * (quote_order / place_order); the browser sends identifiers and quantities, never prices.
 */
import { unauthorized, unavailable } from '../lib/errors.js'
import { run } from '../db/query.js'

export function createCheckoutService({ gateway, storefront }) {
  return {
    /** Read-only, validated totals for the Review step (anonymous role). */
    async quote({ lines, shippingMethodId }) {
      return run(gateway.public.rpc('quote_order', { p_order: { lines, ...(shippingMethodId ? { shippingMethodId } : {}) } }))
    },

    /**
     * Places a signed-in customer's order with the service role (the only role allowed to run place_order).
     * The owner comes from the verified session (`customer.id`); any customerId in the body is replaced. The
     * same checkoutToken never creates a second order, so retries and double clicks are safe.
     */
    async placeOrder(order, customer) {
      if (!customer?.id) throw unauthorized('auth_required', 'Please sign in or create an account to place your order.')
      if (!gateway.service) throw unavailable('checkout_unavailable', 'Ordering is not available right now. Please try again later.')
      const summary = await run(gateway.service.rpc('place_order', { p_order: { ...order, customerId: customer.id } }))
      // The order reserved stock: the next storefront load shows the new availability.
      if (!summary?.duplicate) storefront?.invalidate()
      return summary
    },
  }
}
