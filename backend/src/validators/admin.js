/**
 * Admin request bodies, mirroring the database constraints (supabase/migrations) and the frontend's own
 * product model (frontend/src/store/schema.js), so a save is refused as a whole before anything is written.
 */
import { z } from 'zod'
import { HEX, isoDate, message, money, optionalImageRef, imageRef, selection, slug, text, wholeNumber, EMAIL } from './common.js'

const unique = (list, key = (x) => x) => new Set(list.map(key)).size === list.length

// A product's sizes, colours and materials are ASSIGNMENTS of Store Attributes: only the id and the
// product's own values (size price, material surcharge, on/off) are saved. Names, dimensions and swatches
// may still be sent (the frontend keeps them for display) but they belong to Store Attributes.
const material = z.object({ id: slug(80), name: z.string().max(120).optional(), short: z.string().max(60).optional(), description: z.string().max(1000).optional(), surcharge: z.number().finite().min(-100000).max(100000), enabled: z.boolean().optional().default(true) })
const color = z.object({ id: slug(80), name: z.string().max(120).optional(), hex: z.string().regex(HEX, 'Use a colour like #4D644F.').optional(), enabled: z.boolean().optional().default(true) })
const size = z.object({ id: slug(80), name: z.string().max(120).optional(), dims: z.string().max(80).optional(), price: money(1000000), enabled: z.boolean().optional().default(true) })
const rule = z
  .object({ material: slug(80).optional(), color: slug(80).optional(), size: slug(80).optional() })
  .refine((r) => r.material || r.color || r.size, 'A restriction rule needs at least one option.')
const variantSetting = z.object({
  stock: wholeNumber(0, 1000000).nullable().optional(),
  price: money(1000000).nullable().optional(),
  available: z.boolean().nullable().optional(),
})

export const product = z
  .object({
    id: slug(120),
    slug: slug(120).refine((s) => s !== 'new' && s !== 'admin', 'This URL slug is reserved.'),
    name: text(160, { required: true }),
    category: slug(80),
    tagline: z.string().max(300).optional().default(''),
    description: z.string().max(5000).optional().default(''),
    status: z.enum(['active', 'draft', 'archived']),
    featured: z.boolean().optional().default(false),
    bestSeller: z.boolean().optional().default(false),
    isNew: z.boolean().optional().default(false),
    createdAt: isoDate,
    skuPrefix: z.string().regex(/^[A-Za-z0-9-]{0,30}$/, 'Use up to 30 letters, numbers or hyphens.').optional().default(''),
    images: z.array(imageRef).max(30).optional().default([]),
    imageAlts: z.record(z.string().max(1000), z.string().max(300)).optional().default({}),
    colorImages: z.record(z.string().max(80), z.array(imageRef).max(30)).optional().default({}),
    specs: z.array(z.tuple([z.string().max(500), z.string().max(500)])).max(40).optional().default([]),
    care: z.array(z.string().max(500)).max(40).optional().default([]),
    relatedProducts: z.array(slug(120)).max(20).optional().default([]),
    rating: z.object({ average: z.number().min(0).max(5), count: wholeNumber(0, 100000000) }).optional().default({ average: 0, count: 0 }),
    setEligible: z.boolean().optional().default(true),
    materials: z.array(material).max(30).optional().default([]),
    colors: z.array(color).max(40).optional().default([]),
    sizes: z.array(size).max(30).optional().default([]),
    unavailable: z.array(rule).max(200).optional().default([]),
    variantSettings: z.record(z.string().regex(/^[a-z0-9-]+\|[a-z0-9-]+\|[a-z0-9-]+$/), variantSetting).optional().default({}),
    defaultStock: wholeNumber(0, 1000000).optional().default(10),
    bundle: z
      .object({
        components: z.array(z.object({ productId: slug(120), quantity: wholeNumber(1, 10) })).min(1, 'A ready-made set needs at least one item.').max(10),
        discountPercent: z.number().min(0).max(90),
      })
      .nullable()
      .optional(),
  })
  .superRefine((p, ctx) => {
    const issue = (path, msg) => ctx.addIssue({ code: 'custom', path, message: msg })
    if (p.bundle) {
      if (p.materials.length || p.colors.length || p.sizes.length) issue(['bundle'], 'A ready-made set has no options of its own; its options come from its items.')
      if (p.bundle.components.some((c) => c.productId === p.id)) issue(['bundle', 'components'], 'A set cannot contain itself.')
      if (!unique(p.bundle.components, (c) => c.productId)) issue(['bundle', 'components'], 'Each item can be in a set only once.')
    } else {
      for (const key of ['materials', 'colors', 'sizes']) if (!unique(p[key], (o) => o.id)) issue([key], 'Option ids must be unique.')
      const ids = { material: new Set(p.materials.map((o) => o.id)), color: new Set(p.colors.map((o) => o.id)), size: new Set(p.sizes.map((o) => o.id)) }
      p.unavailable.forEach((r, i) => {
        for (const dim of ['material', 'color', 'size']) if (r[dim] && !ids[dim].has(r[dim])) issue(['unavailable', i], `Rule ${i + 1} refers to a ${dim} the product doesn’t have.`)
      })
    }
    if (p.relatedProducts.includes(p.id)) issue(['relatedProducts'], 'A product cannot be related to itself.')
  })

const productIdParam = z.object({ id: slug(120) })
export const productParams = productIdParam

export const createProductBody = z.object({ product, collectionIds: z.array(slug(120)).max(100).optional().default([]), message })
export const updateProductBody = z.object({
  product,
  /** The variant settings the admin started from — only fields changed since then are written. */
  base: z.object({ variantSettings: z.record(z.string(), z.any()).optional().default({}) }).optional().default({ variantSettings: {} }),
  collectionIds: z.array(slug(120)).max(100).optional(),
  message,
})

export const patchProductBody = z.object({
  patch: z
    .object({
      status: z.enum(['active', 'draft', 'archived']).optional(),
      featured: z.boolean().optional(),
      bestSeller: z.boolean().optional(),
      isNew: z.boolean().optional(),
      setEligible: z.boolean().optional(),
    })
    .refine((p) => Object.keys(p).length > 0, 'Nothing to change.'),
  message,
})

export const variantBody = z
  .object({
    selection,
    stock: wholeNumber(0, 1000000).nullable().optional(),
    available: z.boolean().optional(),
    message,
  })
  .refine((v) => 'stock' in v || 'available' in v, 'Send a stock level or availability.')

export const deleteBody = z.object({ message }).optional().default({})

// ─── Store Attributes ────────────────────────────────────────────────────────

export const ATTRIBUTE_KINDS = Object.freeze(['categories', 'sizes', 'colors', 'materials'])
const active = z.boolean().optional().default(true)
const dimension = z.number().finite().positive('Use a number above 0.').max(10000).nullable().optional().default(null)

/** One schema per kind (the same limits as the database CHECK constraints). */
export const ATTRIBUTE_SCHEMAS = {
  categories: z.object({
    id: slug(80),
    name: text(80, { required: true }),
    singular: z.string().trim().max(80).optional().default(''),
    blurb: z.string().trim().max(200).optional().default(''),
    image: optionalImageRef.optional().default(''),
    active,
  }),
  sizes: z
    .object({
      id: slug(80),
      name: text(120, { required: true }),
      width: dimension,
      length: dimension,
      unit: z.enum(['cm', 'in']).optional().default('cm'),
      active,
      categoryIds: z.array(slug(80)).max(50).optional().default([]),
    })
    .refine((s) => (s.width === null) === (s.length === null), { message: 'Enter both width and length, or leave both empty.', path: ['width'] })
    .refine((s) => unique(s.categoryIds), { message: 'Each product type can be chosen once.', path: ['categoryIds'] }),
  colors: z.object({ id: slug(80), name: text(120, { required: true }), hex: z.string().trim().regex(HEX, 'Use a colour like #4D644F.'), active }),
  materials: z.object({
    id: slug(80),
    name: text(120, { required: true }),
    short: z.string().trim().max(60).optional().default(''),
    description: z.string().trim().max(1000).optional().default(''),
    defaultSurcharge: z.number().finite().min(-100000).max(100000).optional().default(0),
    active,
  }),
}

export const attributeKindParams = z.object({ kind: z.enum(ATTRIBUTE_KINDS) })
export const attributeParams = z.object({ kind: z.enum(ATTRIBUTE_KINDS), id: slug(80) })
/** The attribute itself is checked against its kind's schema in the service (the kind is in the URL). */
export const attributeBody = z.object({ attribute: z.record(z.string(), z.unknown()), message })
export const reorderBody = z.object({
  ids: z.array(slug(80)).min(1).max(500).refine((ids) => unique(ids), 'Each item can be listed once.'),
  message,
})

const collection = z
  .object({
    id: slug(120),
    title: text(120, { required: true }),
    subtitle: z.string().max(400).optional().default(''),
    image: optionalImageRef.optional().default(''),
    enabled: z.boolean(),
    listed: z.boolean(),
    productIds: z.array(slug(120)).max(500),
  })
  .refine((c) => unique(c.productIds), { message: 'A product can be in a collection only once.', path: ['productIds'] })

export const collectionParams = z.object({ id: slug(120) })
export const createCollectionBody = z.object({ collection, message })
export const updateCollectionBody = z.object({ collection, message })

export const contentParams = z.object({ section: z.enum(['announcement', 'navigation', 'home', 'footer', 'about']) })

/**
 * The About page's FAQ (Admin → FAQ), stored inside the About content — see
 * frontend/src/data/content.js and frontend/src/lib/faq.js. Unlike the rest of the site copy this part
 * decides what customers are shown, so it is checked field by field and normalised before it is
 * written: text is trimmed and length-capped, ids must be unique, a question may only point at a
 * category that exists, and a question cannot be published without an answer.
 */
const faqCategory = z.object({ id: slug(80), name: text(60, { required: true }), enabled: z.boolean().optional().default(true) })
const faqItem = z.object({
  id: slug(80),
  categoryId: z.union([z.literal(''), slug(80)]).optional().default(''),
  question: text(200, { required: true }),
  answer: z.string().trim().max(2000).optional().default(''),
  published: z.boolean().optional().default(false),
})
export const faq = z
  .object({
    enabled: z.boolean().optional().default(true),
    heading: text(80, { required: true }),
    intro: z.string().trim().max(300).optional().default(''),
    groupByCategory: z.boolean().optional().default(true),
    categories: z.array(faqCategory).max(12).optional().default([]),
    items: z.array(faqItem).max(200).optional().default([]),
  })
  .refine((v) => unique(v.categories, (c) => c.id), 'Two FAQ categories have the same id.')
  .refine((v) => unique(v.items, (i) => i.id), 'Two FAQ questions have the same id.')
  .refine((v) => v.items.every((i) => !i.categoryId || v.categories.some((c) => c.id === i.categoryId)), 'A question is assigned to a category that no longer exists.')
  .refine((v) => v.items.every((i) => !i.published || i.answer), 'A published question needs an answer.')

/**
 * The homepage hero's display mode (Admin → Content → Hero). Only these fields are checked here; the
 * slides are stored as before. `mode` is 'slideshow' (the default — also what an older save without
 * it means) or 'video'; 'video' needs an uploaded video. The controller additionally requires the
 * address to be in this project's site-videos bucket. Unknown extra fields are dropped.
 */
const SHA256 = /^[0-9a-f]{64}$/
export const heroVideo = z
  .object({
    src: z.string().trim().max(1000).optional().default(''),
    name: z.string().trim().max(200).optional().default(''),
    type: z.union([z.literal(''), z.enum(['video/mp4', 'video/webm'])]).optional().default(''),
    bytes: z.number().int().min(0).max(50 * 1024 * 1024).optional().default(0),
    sha256: z.union([z.literal(''), z.string().regex(SHA256)]).optional().default(''),
    uploadedAt: z.string().trim().max(40).optional().default(''),
  })
  .refine((v) => v.src === '' || /^https:\/\/\S+\/storage\/v1\/object\/public\/site-videos\/uploads\/\S+$/.test(v.src), { message: 'The hero video must be one uploaded in the Admin.', path: ['src'] })
export const hero = z
  .object({
    mode: z.enum(['slideshow', 'video']).optional().default('slideshow'),
    video: heroVideo.optional().default({}),
  })
  .passthrough()
  .refine((v) => v.mode !== 'video' || v.video.src !== '', { message: 'Video Hero needs a video. Upload one, or choose Image Slideshow.', path: ['video'] })

/** Checks a sub-object of the content with `schema`; reports problems under its key. */
function checkPart(v, key, schema, ctx) {
  if (v[key] === undefined) return v
  const result = schema.safeParse(v[key])
  if (!result.success) {
    for (const issue of result.error.issues) ctx.addIssue({ code: 'custom', path: [key, ...issue.path], message: issue.message })
    return z.NEVER
  }
  return { ...v, [key]: result.data }
}

export const contentBody = z.object({
  value: z
    .record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= 300000, 'This content is too large.')
    .transform((v, ctx) => {
      const withFaq = checkPart(v, 'faq', faq, ctx)
      if (withFaq === z.NEVER) return z.NEVER
      return checkPart(withFaq, 'hero', hero, ctx)
    }),
  message,
})

const httpsOrEmpty = z.string().trim().max(300).refine((v) => v === '' || /^https:\/\/\S+$/.test(v), 'Use a full https:// address, or leave it empty.')
export const settingsBody = z.object({
  settings: z
    .object({
      storeName: text(60, { required: true }),
      logoUrl: z.string().trim().max(1000).refine((v) => v === '' || /^(https:\/\/\S+|\/(?!\/)\S*)$/.test(v), 'Use an https:// image or a /site/path image.'),
      contact: z.object({
        email: z.string().trim().max(160).refine((v) => v === '' || EMAIL.test(v), 'Please enter a valid email address.'),
        phone: z.string().trim().max(40),
        hours: z.string().trim().max(160),
      }),
      social: z.object({ instagram: httpsOrEmpty, facebook: httpsOrEmpty, pinterest: httpsOrEmpty }),
      currency: z.object({ code: z.enum(['USD', 'EUR', 'GBP', 'AED', 'SAR', 'LBP']) }),
      shipping: z.object({
        freeThreshold: money(1000000),
        methods: z
          .array(z.object({ id: slug(60), name: text(80, { required: true }), eta: z.string().max(80), price: money(100000), freeOverThreshold: z.boolean(), enabled: z.boolean() }))
          .min(1, 'Keep at least one delivery method.')
          .max(10),
      }),
      inventory: z.object({ lowStockThreshold: wholeNumber(0, 100000) }),
      checkout: z.object({
        defaultCountry: z.string().trim().min(1).max(80),
        countries: z.array(z.string().trim().min(1).max(80)).min(1).max(250),
      }),
    })
    .superRefine((s, ctx) => {
      if (!unique(s.shipping.methods, (m) => m.id)) ctx.addIssue({ code: 'custom', path: ['shipping', 'methods'], message: 'Delivery method ids must be unique.' })
      if (!s.shipping.methods.some((m) => m.enabled)) ctx.addIssue({ code: 'custom', path: ['shipping', 'methods'], message: 'Keep at least one delivery method enabled.' })
      if (!s.checkout.countries.includes(s.checkout.defaultCountry)) ctx.addIssue({ code: 'custom', path: ['checkout', 'defaultCountry'], message: 'The default country must be in the list.' })
    }),
  message,
})

export const setBuilderBody = z.object({
  setBuilder: z.object({
    roles: z.object({
      pillow: z.object({ hint: z.string().max(300), maxQuantity: wholeNumber(1, 10) }),
      duvet: z.object({ hint: z.string().max(300), maxQuantity: z.literal(1) }),
    }),
  }),
  message,
})

export const orderParams = z.object({ id: z.uuid() })
export const orderStatusBody = z.object({
  status: z.enum(['placed', 'processing', 'shipped', 'delivered', 'cancelled']),
  note: z.string().max(500).optional().default(''),
})

export const uploadDeleteBody = z.object({ url: z.string().url().max(1000) })
