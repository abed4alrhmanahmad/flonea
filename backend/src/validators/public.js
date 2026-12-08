/**
 * Storefront request bodies. Shapes and sizes are checked here; prices, stock and every business rule
 * are re-checked by the database (quote_order / place_order), which is authoritative.
 */
import { z } from 'zod'
import { EMAIL, selection } from './common.js'

const id = z.string().min(1).max(120)
const quantity = z.number().int().min(1).max(10)

// customizationId is only an IDENTIFIER. price_cart looks up the surcharge from store settings and
// place_order re-checks ownership, approval, variant, expiry and single use, so a forged or
// borrowed id buys nothing. Only single products can carry one (price_cart refuses it on a set).
const productLine = z.object({
  type: z.enum(['product', 'set']),
  productId: id,
  selection,
  quantity,
  customizationId: z.uuid().optional(),
})
const customSetLine = z.object({
  type: z.literal('custom-set'),
  quantity,
  components: z.array(z.object({ role: z.string().min(1).max(20), productId: id, selection, quantity })).min(1).max(5),
})
export const cartLines = z.array(z.union([productLine, customSetLine])).min(1, 'Your cart is empty.').max(50, 'A cart can hold at most 50 lines.')

export const quoteBody = z.object({
  lines: cartLines,
  shippingMethodId: z.string().max(60).optional(),
})

export const orderBody = z.object({
  checkoutToken: z.uuid(),
  customer: z.object({
    email: z.string().trim().max(254),
    phone: z.string().trim().max(40),
    firstName: z.string().trim().max(80),
    lastName: z.string().trim().max(80),
  }),
  shippingAddress: z.object({
    address: z.string().trim().max(200),
    apartment: z.string().trim().max(120).optional().default(''),
    city: z.string().trim().max(100),
    postalCode: z.string().trim().max(10).optional().default(''),
    country: z.string().trim().max(80),
  }),
  shippingMethodId: z.string().min(1).max(60),
  paymentMethodId: z.string().max(60).optional(),
  notes: z.string().max(1000).optional().default(''),
  expectedTotal: z.number().finite().min(0).max(100000000),
  lines: cartLines,
})

export const newsletterBody = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .regex(EMAIL, 'Please enter a valid email address, e.g. name@example.com.'),
})
