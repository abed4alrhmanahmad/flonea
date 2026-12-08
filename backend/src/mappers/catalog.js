/**
 * Database rows ⇄ the frontend's data model (frontend/src/store/seed.js productFromSeed, store/schema.js).
 * The API returns exactly the shapes the React store already uses, so no component has to change.
 */

/**
 * The storefront's "catalog order" (ties in the Featured sort, search results, admin lists) is the
 * order products were created in. The 18 original products were all inserted in one transaction, so
 * they share one created_at; this is their original order (frontend/src/data/products.js). Products
 * created later sort after them by created_at. Replace with a products.sort_order column if approved.
 */
export const ORIGINAL_CATALOG_ORDER = Object.freeze([
  'signature-duvet-cover', 'linen-duvet-cover', 'bamboo-duvet-cover', 'sateen-duvet-cover', 'percale-duvet-cover',
  'silk-blend-duvet-cover', 'signature-pillowcase-set', 'linen-pillowcase-set', 'silk-pillowcase', 'sateen-pillowcase-set',
  'cloud-pillow', 'bamboo-support-pillow', 'linen-euro-pillow', 'lumbar-pillow', 'signature-bedding-set',
  'linen-bedding-set', 'sateen-hotel-set', 'complete-sleep-set',
])
const ORIGINAL_INDEX = new Map(ORIGINAL_CATALOG_ORDER.map((id, i) => [id, i]))

/** Core collections are linked across the storefront; their ids never change. */
export const CORE_COLLECTION_IDS = Object.freeze(['duvet-covers', 'pillows', 'bedding-sets'])
export const CONTENT_SECTIONS = Object.freeze(['announcement', 'navigation', 'home', 'footer', 'about'])

const num = (v) => (v === null || v === undefined ? v : Number(v))
const time = (v) => (v ? new Date(v).getTime() : 0)

function groupBy(rows, key) {
  const map = new Map()
  for (const row of rows ?? []) {
    const k = row[key]
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(row)
  }
  return map
}

const bySort = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)
const byPosition = (a, b) => (a.position ?? 0) - (b.position ?? 0)

export function compareProductRows(a, b) {
  return time(a.created_at) - time(b.created_at) || (ORIGINAL_INDEX.get(a.id) ?? Infinity) - (ORIGINAL_INDEX.get(b.id) ?? Infinity) || a.id.localeCompare(b.id)
}

/** A product counts as "updated" once it changed after it was created (the Admin's "recently updated"). */
const updatedAt = (row) => (time(row.updated_at) > time(row.created_at) ? new Date(row.updated_at).toISOString() : null)

export const variantKey = (m, c, s) => `${m}|${c}|${s}`

function variantSettingFromRow(row) {
  const setting = {}
  if (row.stock !== null && row.stock !== undefined) setting.stock = Number(row.stock)
  if (row.price !== null && row.price !== undefined) setting.price = Number(row.price)
  if (row.is_available === false) setting.available = false
  return setting
}

// ─── Store Attributes (existing tables only) ───────────────────────────────────
//
// Categories live in `categories`. The shared size / colour / material list (names, dimensions, swatches,
// active flag, order, product types) is stored as JSON in site_content('navigation').storeAttributes,
// and every name/HEX/dimension is also written to the per-product option rows, which checkout and
// order labels read. Until something is saved centrally, the list is derived from those rows.

/** The JSON key inside site_content('navigation') that holds the shared attribute list. */
export const ATTRIBUTES_KEY = 'storeAttributes'

/**
 * Per-product AI Studio settings also ride inside site_content('navigation'), under `aiStudio`,
 * exactly like the attribute library above. Keeping them here means AI customization needs no
 * schema change and no migration: it is store configuration, not catalog structure.
 */
export const AI_STUDIO_KEY = 'aiStudio'

/** site_content('navigation').aiStudio → { products: { [productId]: config } }. Absent = feature off. */
export function mapAiStudio(rows) {
  const nav = (rows ?? []).find((r) => r.section === 'navigation')?.content ?? {}
  const raw = nav[AI_STUDIO_KEY] ?? {}
  const products = raw.products && typeof raw.products === 'object' ? raw.products : {}
  return { products }
}

const PRESET_ORDER = {
  sizes: ['single', 'double', 'queen', 'king', 'super-king', 'standard', 'king-pillow', 'euro', 'cushion', 'lumbar'],
  colors: ['white', 'beige', 'taupe', 'gold', 'sage', 'black'],
  materials: ['organic-cotton', 'bamboo', 'linen', 'percale', 'sateen', 'silk-blend', 'mulberry-silk', 'down-alternative'],
}
const BED_SIZES = new Set(['single', 'double', 'queen', 'king', 'super-king'])
const PILLOW_SIZES = new Set(['standard', 'king-pillow', 'euro', 'cushion', 'lumbar'])
const rank = (kind, id) => {
  const i = PRESET_ORDER[kind].indexOf(id)
  return i < 0 ? 999 : i
}

function parseDims(dims) {
  const m = /^(\d+(?:\.\d)?) × (\d+(?:\.\d)?) (cm|in)$/.exec(dims ?? '')
  return m ? { width: Number(m[1]), length: Number(m[2]), unit: m[3] } : { width: null, length: null, unit: 'cm' }
}

/** "220 × 240 cm" from width, length and unit (empty without dimensions). */
export function formatDims({ width, length, unit = 'cm' }) {
  const n = (v) => String(Math.round(Number(v) * 10) / 10)
  return width == null || length == null ? '' : `${n(width)} × ${n(length)} ${unit}`
}

/**
 * The full attribute library (internal: entries keep `suspended` = products whose option was switched
 * off when the attribute was deactivated, so reactivating restores exactly them).
 * rows: { categories, stored, sizes, colors, materials, products } (see catalogRepo.fetchAttributeRows)
 */
export function buildLibrary(rows) {
  const stored = rows?.stored && typeof rows.stored === 'object' ? rows.stored : {}
  const categoryOf = new Map((rows?.products ?? []).map((p) => [p.id, p.category_id]))
  const derived = {
    sizes: (r) => {
      const cats = BED_SIZES.has(r.id) ? ['duvet-covers'] : PILLOW_SIZES.has(r.id) ? ['pillowcases', 'pillows'] : []
      return { id: r.id, name: r.name ?? r.id, ...parseDims(r.dims), active: true, categoryIds: cats }
    },
    colors: (r) => ({ id: r.id, name: r.name ?? r.id, hex: String(r.hex ?? '#FFFFFF').toUpperCase(), active: true }),
    materials: (r) => ({ id: r.id, name: r.name ?? r.id, short: r.short_name ?? '', description: r.description ?? '', defaultSurcharge: 0, active: true }),
  }
  const lib = {}
  for (const kind of ['sizes', 'colors', 'materials']) {
    const known = (Array.isArray(stored[kind]) ? stored[kind] : []).filter((a) => a && typeof a.id === 'string').map((a) => ({ ...a, suspended: Array.isArray(a.suspended) ? a.suspended : [] }))
    const ids = new Set(known.map((a) => a.id))
    const fromRows = new Map()
    for (const r of rows?.[kind] ?? []) {
      if (ids.has(r.id)) continue
      if (!fromRows.has(r.id)) fromRows.set(r.id, { ...derived[kind](r), suspended: [] })
      // A size outside the preset groups is offered for the product types that already use it.
      const entry = fromRows.get(r.id)
      if (kind === 'sizes' && !BED_SIZES.has(r.id) && !PILLOW_SIZES.has(r.id) && categoryOf.get(r.product_id) && !entry.categoryIds.includes(categoryOf.get(r.product_id))) entry.categoryIds.push(categoryOf.get(r.product_id))
    }
    let next = known.length ? Math.max(...known.map((a) => Number(a.sortOrder) || 0)) : 0
    const extra = [...fromRows.values()].sort((a, b) => rank(kind, a.id) - rank(kind, b.id) || a.id.localeCompare(b.id))
    for (const a of extra) a.sortOrder = ++next
    lib[kind] = [...known, ...extra].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id))
  }
  const flags = stored.categories && typeof stored.categories === 'object' ? stored.categories : {}
  lib.categories = [...(rows?.categories ?? [])]
    .sort((a, b) => bySort(a, b) || a.id.localeCompare(b.id))
    .map((c) => ({
      id: c.id,
      name: c.name,
      singular: c.singular_name ?? c.name,
      blurb: c.blurb ?? '',
      image: c.image_ref ?? '',
      setRole: c.set_role ?? null,
      active: flags[c.id]?.active !== false,
      sortOrder: c.sort_order ?? 0,
    }))
  return lib
}

/** Library → what is stored in site_content('navigation').storeAttributes. */
export function storedLibrary(lib) {
  const strip = (a) => {
    const { dims: _d, ...rest } = a
    return rest
  }
  return {
    categories: Object.fromEntries(lib.categories.map((c) => [c.id, { active: c.active !== false }])),
    sizes: lib.sizes.map(strip),
    colors: lib.colors.map(strip),
    materials: lib.materials.map(strip),
  }
}

/** Library → the frontend's `attributes` ({ categories, sizes, colors, materials }, each in display order). */
export function publicAttributes(lib) {
  const clean = ({ suspended: _s, ...a }) => a
  return {
    categories: lib.categories,
    sizes: lib.sizes.map((s) => ({ ...clean(s), dims: formatDims(s), categoryIds: [...(s.categoryIds ?? [])].sort() })),
    colors: lib.colors.map(clean),
    materials: lib.materials.map(clean),
  }
}

export const mapAttributes = (rows) => publicAttributes(buildLibrary(rows))

/** All catalog rows → editable products in catalog order. */
export function mapProducts(rows) {
  const materials = groupBy(rows.materials, 'product_id')
  const colors = groupBy(rows.colors, 'product_id')
  const sizes = groupBy(rows.sizes, 'product_id')
  const settings = groupBy(rows.variantSettings, 'product_id')
  const restrictions = groupBy(rows.restrictions, 'product_id')
  const bundles = groupBy(rows.bundleComponents, 'bundle_product_id')
  const related = groupBy(rows.related, 'product_id')

  return [...(rows.products ?? [])].sort(compareProductRows).map((p) => {
    const productColors = [...(colors.get(p.id) ?? [])].sort(bySort)
    const isBundle = p.kind === 'bundle'
    const common = {
      id: p.id,
      slug: p.slug,
      name: p.name,
      category: p.category_id,
      tagline: p.tagline ?? '',
      description: p.description ?? '',
      status: p.status,
      featured: Boolean(p.is_featured),
      bestSeller: Boolean(p.is_best_seller),
      isNew: Boolean(p.is_new),
      createdAt: String(p.release_date ?? '').slice(0, 10),
      updatedAt: updatedAt(p),
      skuPrefix: p.sku_prefix ?? '',
      images: p.images ?? [],
      imageAlts: p.image_alts ?? {},
      colorImages: isBundle
        ? (p.bundle_color_images ?? {})
        : Object.fromEntries(productColors.filter((c) => c.images?.length).map((c) => [c.id, c.images])),
      specs: p.specs ?? [],
      care: p.care ?? [],
      relatedProducts: [...(related.get(p.id) ?? [])].sort(byPosition).map((r) => r.related_product_id),
      rating: { average: num(p.rating_average) ?? 0, count: p.rating_count ?? 0 },
      setEligible: Boolean(p.set_eligible),
    }
    if (isBundle) {
      return {
        ...common,
        bundle: {
          components: [...(bundles.get(p.id) ?? [])].sort(byPosition).map((c) => ({ productId: c.component_product_id, quantity: c.quantity })),
          discountPercent: num(p.bundle_discount_percent) ?? 0,
        },
        materials: [],
        colors: [],
        sizes: [],
        unavailable: [],
        variantSettings: {},
        defaultStock: p.default_stock ?? 0,
      }
    }
    return {
      ...common,
      materials: [...(materials.get(p.id) ?? [])].sort(bySort).map((m) => ({ id: m.id, name: m.name, short: m.short_name ?? '', description: m.description ?? '', surcharge: num(m.surcharge) ?? 0, enabled: Boolean(m.is_enabled) })),
      colors: productColors.map((c) => ({ id: c.id, name: c.name, hex: c.hex, enabled: Boolean(c.is_enabled) })),
      sizes: [...(sizes.get(p.id) ?? [])].sort(bySort).map((s) => ({ id: s.id, name: s.name, dims: s.dims ?? '', price: num(s.price) ?? 0, enabled: Boolean(s.is_enabled) })),
      unavailable: [...(restrictions.get(p.id) ?? [])]
        .sort((a, b) => Number(a.id) - Number(b.id))
        .map((r) => Object.fromEntries([['material', r.material_id], ['color', r.color_id], ['size', r.size_id]].filter(([, v]) => v))),
      variantSettings: Object.fromEntries(
        (settings.get(p.id) ?? [])
          .map((row) => [variantKey(row.material_id, row.color_id, row.size_id), variantSettingFromRow(row)])
          .filter(([, v]) => Object.keys(v).length),
      ),
      defaultStock: p.default_stock ?? 0,
    }
  })
}

/**
 * Collections in their configured order. For the public storefront, core collections hidden by RLS
 * (switched off in the Admin) are returned as disabled placeholders, so the storefront treats them as
 * switched off instead of falling back to its bundled defaults.
 */
export function mapCollections(collectionRows, collectionProductRows, { addHiddenCore = false } = {}) {
  const members = groupBy(collectionProductRows, 'collection_id')
  const list = [...(collectionRows ?? [])].sort((a, b) => bySort(a, b) || a.id.localeCompare(b.id)).map((c) => ({
    id: c.id,
    title: c.title,
    subtitle: c.subtitle ?? '',
    image: c.image_ref ?? '',
    enabled: Boolean(c.is_enabled),
    listed: Boolean(c.is_listed),
    productIds: [...(members.get(c.id) ?? [])].sort(byPosition).map((m) => m.product_id),
  }))
  if (addHiddenCore) {
    for (const id of CORE_COLLECTION_IDS) {
      if (!list.some((c) => c.id === id)) list.push({ id, title: id, subtitle: '', image: '', enabled: false, listed: false, productIds: [] })
    }
  }
  return list
}

const written = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * The About page's FAQ as visitors may receive it: unpublished questions, questions with no answer
 * written yet and hidden categories are removed here, so a draft answer never leaves the server.
 * Each question is rebuilt from known fields only, so nothing else an editor stored can leak either.
 */
function publicFaq(faq) {
  if (!faq || typeof faq !== 'object' || Array.isArray(faq)) return faq
  const categories = (Array.isArray(faq.categories) ? faq.categories : []).filter((c) => c && c.enabled !== false && written(c.name))
  const shown = new Set(categories.map((c) => c.id))
  const items = (Array.isArray(faq.items) ? faq.items : [])
    .filter((i) => i && i.published === true && written(i.question) && written(i.answer))
    .map((i) => ({ id: i.id, categoryId: shown.has(i.categoryId) ? i.categoryId : '', question: i.question, answer: i.answer, published: true }))
  return { ...faq, categories, items }
}

/** Site copy per section. `publicView` strips what only an admin may see (today: unpublished FAQs). */
export function mapContent(rows, { publicView = false } = {}) {
  return Object.fromEntries(
    (rows ?? [])
      .filter((r) => CONTENT_SECTIONS.includes(r.section))
      .map((r) => {
        const { [ATTRIBUTES_KEY]: _attributes, [AI_STUDIO_KEY]: _aiStudio, ...content } = r.content ?? {}
        if (publicView && content.faq !== undefined) content.faq = publicFaq(content.faq)
        return [r.section, content]
      }),
  )
}

export function mapSettings(storeRow, shippingRows) {
  const s = storeRow ?? {}
  return {
    storeName: s.store_name ?? 'FLONEA',
    logoUrl: s.logo_url ?? '',
    contact: { email: s.contact_email ?? '', phone: s.contact_phone ?? '', hours: s.contact_hours ?? '' },
    social: { instagram: s.social_instagram ?? '', facebook: s.social_facebook ?? '', pinterest: s.social_pinterest ?? '' },
    currency: { code: s.currency_code ?? 'USD' },
    shipping: {
      freeThreshold: num(s.free_shipping_threshold) ?? 0,
      methods: [...(shippingRows ?? [])]
        .sort((a, b) => bySort(a, b) || a.id.localeCompare(b.id))
        .map((m) => ({ id: m.id, name: m.name, eta: m.eta ?? '', price: num(m.price) ?? 0, freeOverThreshold: Boolean(m.free_over_threshold), enabled: Boolean(m.is_enabled) })),
    },
    inventory: { lowStockThreshold: s.low_stock_threshold ?? 4 },
    checkout: { defaultCountry: s.default_country ?? '', countries: s.checkout_countries ?? [] },
  }
}

export function mapSetBuilder(roleRows) {
  const roles = Object.fromEntries((roleRows ?? []).map((r) => [r.role, { hint: r.hint ?? '', maxQuantity: r.max_quantity }]))
  return { roles }
}

export function mapPaymentMethods(rows, { enabledOnly = true } = {}) {
  return [...(rows ?? [])]
    .filter((m) => !enabledOnly || m.is_enabled)
    .sort((a, b) => bySort(a, b) || a.id.localeCompare(b.id))
    .map((m) => ({ id: m.id, name: m.name, description: m.description ?? '', ...(enabledOnly ? {} : { enabled: Boolean(m.is_enabled) }) }))
}

// ─── Frontend → database rows (Admin writes) ──────────────────────────────────

export function productRow(product) {
  const isBundle = Boolean(product.bundle)
  return {
    id: product.id,
    slug: product.slug,
    kind: isBundle ? 'bundle' : 'single',
    category_id: product.category,
    name: product.name.trim(),
    tagline: product.tagline ?? '',
    description: product.description ?? '',
    status: product.status,
    is_featured: Boolean(product.featured),
    is_best_seller: Boolean(product.bestSeller),
    is_new: Boolean(product.isNew),
    set_eligible: product.setEligible !== false,
    sku_prefix: product.skuPrefix ?? '',
    images: product.images ?? [],
    image_alts: product.imageAlts ?? {},
    specs: product.specs ?? [],
    care: product.care ?? [],
    rating_average: product.rating?.average ?? 0,
    rating_count: product.rating?.count ?? 0,
    default_stock: isBundle ? 0 : product.defaultStock,
    bundle_discount_percent: isBundle ? product.bundle.discountPercent : null,
    release_date: product.createdAt,
    bundle_color_images: isBundle ? (product.colorImages ?? {}) : {},
  }
}

export const optionRows = (product) => ({
  materials: product.materials.map((m, i) => ({ product_id: product.id, id: m.id, name: m.name.trim(), short_name: m.short ?? '', description: m.description ?? '', surcharge: m.surcharge ?? 0, is_enabled: m.enabled !== false, sort_order: i })),
  colors: product.colors.map((c, i) => ({ product_id: product.id, id: c.id, name: c.name.trim(), hex: c.hex, images: product.colorImages?.[c.id] ?? [], is_enabled: c.enabled !== false, sort_order: i })),
  sizes: product.sizes.map((s, i) => ({ product_id: product.id, id: s.id, name: s.name.trim(), dims: s.dims ?? '', price: s.price, is_enabled: s.enabled !== false, sort_order: i })),
})

export const restrictionRows = (product) =>
  (product.unavailable ?? []).map((r) => ({ product_id: product.id, material_id: r.material ?? null, color_id: r.color ?? null, size_id: r.size ?? null }))

export const bundleRows = (product) =>
  (product.bundle?.components ?? []).map((c, i) => ({ bundle_product_id: product.id, position: i, component_product_id: c.productId, quantity: c.quantity }))

export const relatedRows = (product) =>
  [...new Set(product.relatedProducts ?? [])].filter((id) => id !== product.id).slice(0, 20).map((id, i) => ({ product_id: product.id, related_product_id: id, position: i }))

const normalizeSetting = (v) => ({ stock: v?.stock ?? null, price: v?.price ?? null, available: v?.available === false ? false : null })
const isDefaultSetting = (v) => v.stock === null && v.price === null && v.available === null

/**
 * Plans the per-variant writes of a product save as a 3-way merge: only the fields the admin actually
 * changed (base → next) are written; every other field keeps its CURRENT database value. Stock reserved
 * by orders placed while the admin was editing is therefore never overwritten.
 *
 * base:    variantSettings the admin started from   next: what they saved   current: database rows now
 */
export function planVariantSettings(product, { base = {}, current = {} } = {}) {
  const next = product.variantSettings ?? {}
  const ids = {
    material: new Set(product.materials.map((o) => o.id)),
    color: new Set(product.colors.map((o) => o.id)),
    size: new Set(product.sizes.map((o) => o.id)),
  }
  const upserts = []
  const deletes = []
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const [m, c, s] = key.split('|')
    if (!ids.material.has(m) || !ids.color.has(c) || !ids.size.has(s)) continue // options removed: rows cascade away
    const before = normalizeSetting(base[key])
    const after = normalizeSetting(next[key])
    const changed = ['stock', 'price', 'available'].filter((f) => before[f] !== after[f])
    if (!changed.length) continue
    const now = normalizeSetting(current[key])
    const target = { ...now }
    for (const f of changed) target[f] = after[f]
    if (isDefaultSetting(target)) {
      if (current[key]) deletes.push({ material_id: m, color_id: c, size_id: s })
    } else {
      upserts.push({ product_id: product.id, material_id: m, color_id: c, size_id: s, stock: target.stock, price: target.price, is_available: target.available !== false })
    }
  }
  return { upserts, deletes }
}

/** Current database rows of one product's variant settings, keyed like the frontend. */
export const currentSettingsByKey = (rows) => Object.fromEntries((rows ?? []).map((r) => [variantKey(r.material_id, r.color_id, r.size_id), variantSettingFromRow(r)]))

/**
 * One Inventory change as a single upsert that names ONLY the changed column, so a stock reservation
 * made by a checkout at the same moment is never replaced by a stale value.
 */
export function variantPatchRow(productId, selection, patch) {
  return {
    product_id: productId,
    material_id: selection.material,
    color_id: selection.color,
    size_id: selection.size,
    ...('stock' in patch ? { stock: patch.stock ?? null } : {}),
    ...('available' in patch ? { is_available: patch.available !== false } : {}),
  }
}

const trimmed = (v) => String(v ?? '').trim()
const oneDecimal = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10)

/** A validated attribute (frontend shape) → library entry / category row. Ids never change. */
export function attributeEntry(kind, a) {
  switch (kind) {
    case 'categories':
      return { id: a.id, name: trimmed(a.name), singular_name: trimmed(a.singular) || trimmed(a.name), blurb: trimmed(a.blurb), image_ref: a.image ?? '' }
    case 'sizes':
      return { id: a.id, name: trimmed(a.name), width: oneDecimal(a.width), length: oneDecimal(a.length), unit: a.unit ?? 'cm', active: a.active !== false, categoryIds: [...new Set(a.categoryIds ?? [])].sort() }
    case 'colors':
      return { id: a.id, name: trimmed(a.name), hex: trimmed(a.hex).toUpperCase(), active: a.active !== false }
    case 'materials':
      return { id: a.id, name: trimmed(a.name), short: trimmed(a.short) || trimmed(a.name), description: trimmed(a.description), defaultSurcharge: a.defaultSurcharge ?? 0, active: a.active !== false }
    default:
      throw new Error(`Unknown attribute kind ${kind}`)
  }
}

/** The label columns of the per-product option rows for one shared attribute. */
export function optionLabelColumns(kind, entry) {
  if (kind === 'sizes') return { name: entry.name, dims: formatDims(entry) }
  if (kind === 'colors') return { name: entry.name, hex: entry.hex }
  return { name: entry.name, short_name: entry.short, description: entry.description }
}

export function settingsRows(settings) {
  return {
    store: {
      store_name: settings.storeName.trim(),
      logo_url: settings.logoUrl.trim(),
      contact_email: settings.contact.email.trim(),
      contact_phone: settings.contact.phone.trim(),
      contact_hours: settings.contact.hours.trim(),
      social_instagram: settings.social.instagram.trim(),
      social_facebook: settings.social.facebook.trim(),
      social_pinterest: settings.social.pinterest.trim(),
      currency_code: settings.currency.code,
      free_shipping_threshold: settings.shipping.freeThreshold,
      low_stock_threshold: settings.inventory.lowStockThreshold,
      checkout_countries: settings.checkout.countries,
      default_country: settings.checkout.defaultCountry,
    },
    shipping: settings.shipping.methods.map((m, i) => ({ id: m.id, name: m.name.trim(), eta: m.eta.trim(), price: m.price, free_over_threshold: Boolean(m.freeOverThreshold), is_enabled: Boolean(m.enabled), sort_order: i + 1 })),
  }
}

/** Homepage references to a collection follow a rename (category cards and colour chips). */
export function renameCollectionInHome(home, fromId, toId) {
  const next = structuredClone(home)
  for (const card of next?.categories?.cards ?? []) if (card.collectionId === fromId) card.collectionId = toId
  for (const chip of next?.colors?.chips ?? []) if (chip.collectionId === fromId) chip.collectionId = toId
  return next
}

/** Homepage after a collection is deleted: its category cards go, colour chips fall back to the shop. */
export function removeCollectionFromHome(home, id) {
  const next = structuredClone(home)
  if (next?.categories?.cards) next.categories.cards = next.categories.cards.filter((card) => card.collectionId !== id)
  for (const chip of next?.colors?.chips ?? []) if (chip.collectionId === id) chip.collectionId = ''
  return next
}

/** Homepage after a product is deleted: it leaves the Featured / New / Best Sellers manual order. */
export function removeProductFromHome(home, id) {
  const next = structuredClone(home)
  for (const tab of next?.popular?.tabs ?? []) if (Array.isArray(tab.order)) tab.order = tab.order.filter((p) => p !== id)
  return next
}
