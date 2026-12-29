/**
 * FLONEA frontend store — the single source of truth shared by the storefront and the Admin.
 *
 * Holds the catalog (products with their own sizes / colours / materials / variants), collections,
 * homepage & site content, store settings, Build a Set settings and — for a signed-in admin — orders
 * and the activity history. Everything the storefront shows is derived from here.
 *
 * Data comes from the FLONEA API (backend/, Express + Supabase):
 *   • Storefront: `loadStorefront()` reads the public catalog. Until it answers, the page renders from
 *     the last catalog this browser received (localStorage cache) or, on a first visit, from the
 *     bundled catalog in src/data — so the site appears instantly. Prices are always re-checked by the
 *     server at checkout.
 *   • Admin: `loadAdminData()` reads everything (drafts, disabled collections, orders, activity) with
 *     the admin's session. Every mutation below is saved through the API first and only then applied
 *     here; it resolves to { ok: true } or { ok: false, error }.
 *
 * Framework-agnostic: React reads it through the hooks in ./hooks.js (useSyncExternalStore).
 */
import { buildCatalog, buildOptionIndex, buildProduct, variantKey } from '../lib/variants.js'
import { setAttributes } from '../lib/attributes.js'
import { LEGACY_STORAGE_KEYS, readStorage, removeStorage, STORAGE_KEYS, writeStorage } from '../lib/storage.js'
import { adminRequest, storefrontApi } from '../lib/api.js'
import { CORE_COLLECTION_IDS, createSeedData, DEFAULT_SETTINGS } from './seed.js'
import { ORDER_STATUSES, sanitizeActivity, sanitizeAttributes, sanitizeOrder, sanitizeOrders, sanitizeStoreData } from './schema.js'

export const STORE_SCHEMA_VERSION = 1
const MAX_ACTIVITY = 200
const ADMIN_REFRESH_MS = 60_000
const PUBLIC_RETRY_MS = 30_000
const PUBLIC_REFRESH_AFTER_MS = 5 * 60_000
/**
 * The API's answers are a minute or two old at most. One older than this is a copy that was stored on the
 * way: Google's renderer, for example, can keep what it downloads for weeks.
 */
const OLD_ANSWER_AFTER_MS = 60 * 60_000

const clone = (v) => JSON.parse(JSON.stringify(v))
const nowIso = () => new Date().toISOString()
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const fail = (error) => ({ ok: false, error })

// The former browser-only demo kept catalog edits, demo orders and a demo login in localStorage. They
// must never mix with live data, so they are removed once.
for (const key of LEGACY_STORAGE_KEYS) removeStorage(key)

// ─── State ───────────────────────────────────────────────────────────────────

const cleanPaymentMethods = (list) =>
  Array.isArray(list)
    ? list.filter((m) => m && typeof m.id === 'string' && typeof m.name === 'string').map((m) => ({ id: m.id, name: m.name, description: typeof m.description === 'string' ? m.description : '' }))
    : []

function fromPayload(payload) {
  return sanitizeStoreData({ version: STORE_SCHEMA_VERSION, ...payload }, createSeedData(), STORE_SCHEMA_VERSION)
}

/**
 * Whether an API answer is surely the whole live catalog, so that a product or collection that isn't in it
 * doesn't exist. `read` is what the store could use of it; `issues` names missing or unreadable products.
 */
function isWholeCatalog({ collections, generatedAt }, read, issues) {
  if (issues.length || !read.products.length || !Array.isArray(collections)) return false
  const members = new Map(read.collections.map((c) => [c.id, c.productIds]))
  return (
    // When the API finds no collections, it still names the main ones, as hidden.
    collections.some((c) => c?.enabled) &&
    // Nothing was dropped: no collection, and no product that a collection names.
    collections.every((c) => members.has(c?.id) && members.get(c.id).length === c.productIds?.length) &&
    Date.now() - Date.parse(generatedAt) < OLD_ANSWER_AFTER_MS
  )
}

function initialState() {
  const cached = readStorage(STORAGE_KEYS.catalogCache, null)
  if (cached?.version === STORE_SCHEMA_VERSION && cached.data) {
    const { data: cachedData, issues } = fromPayload(cached.data)
    if (!issues.length) return { data: cachedData, paymentMethods: cleanPaymentMethods(cached.data.paymentMethods), source: 'cache' }
  }
  return { data: createSeedData(), paymentMethods: [], source: 'bundled' }
}

const initial = initialState()
let data = initial.data
let paymentMethods = initial.paymentMethods
/** 'bundled' | 'cache' (placeholder data) → 'api' (live public data) | 'admin' (live admin data). */
let source = initial.source
let loadIssues = []
let wholeCatalog = false
let publicLoadedAt = 0
let publicError = null
let admin = { status: 'idle', error: null }
let orders = []
let activity = []
let lastSave = { ok: true, at: null }
let snapshot = makeSnapshot()
const listeners = new Set()

function makeCatalog(d) {
  // Store Attributes first: every label, swatch, category and "active" check below reads from them.
  setAttributes(d.attributes)
  const all = buildCatalog(d.products)
  const allById = Object.fromEntries(all.map((p) => [p.id, p]))
  // Storefront view: active products that can actually be bought.
  const products = all.filter((p) => p.isPurchasable)
  const byId = Object.fromEntries(products.map((p) => [p.id, p]))
  const collections = d.collections.map((c) => ({
    ...c,
    core: CORE_COLLECTION_IDS.includes(c.id),
    products: c.productIds.map((id) => byId[id]).filter(Boolean),
  }))
  return {
    all,
    allById,
    products,
    byId,
    bySlug: Object.fromEntries(products.map((p) => [p.slug, p])),
    collections,
    collectionsById: Object.fromEntries(collections.map((c) => [c.id, c])),
    optionIndex: buildOptionIndex(products),
    /** Store Attributes ({ categories, sizes, colors, materials }) and categories by id. */
    attributes: d.attributes,
    categoriesById: Object.fromEntries(d.attributes.categories.map((c) => [c.id, c])),
  }
}

function makeSnapshot(previous) {
  // The catalog is rebuilt only when the data changed (orders / activity updates don't rebuild it).
  const catalog = previous && previous.data === data ? previous.catalog : makeCatalog(data)
  return {
    data,
    catalog,
    orders,
    activity,
    lastSave,
    loadIssues,
    paymentMethods,
    status: {
      source,
      /** True once live data from the API is shown (carts and set drafts are then checked against it). */
      ready: source === 'api' || source === 'admin',
      /** True when that data is surely the whole live catalog: what isn't in it doesn't exist (seo/pageMeta.js). */
      complete: source === 'api' && wholeCatalog,
      publicError,
      admin: admin.status,
      adminError: admin.error,
    },
  }
}

function emit() {
  snapshot = makeSnapshot(snapshot)
  for (const fn of listeners) fn()
}

/** Keeps unchanged parts of the data identical, so screens and editors don't re-render or reset. */
function mergeData(prev, next) {
  const products = next.products.map((p) => {
    const old = prev.products.find((x) => x.id === p.id)
    return old && sameJson(old, p) ? old : p
  })
  const merged = {
    attributes: sameJson(prev.attributes, next.attributes) ? prev.attributes : next.attributes,
    products: products.length === prev.products.length && products.every((p, i) => p === prev.products[i]) ? prev.products : products,
    collections: sameJson(prev.collections, next.collections) ? prev.collections : next.collections,
    content: Object.fromEntries(Object.keys(next.content).map((k) => [k, sameJson(prev.content[k], next.content[k]) ? prev.content[k] : next.content[k]])),
    settings: sameJson(prev.settings, next.settings) ? prev.settings : next.settings,
    setBuilder: sameJson(prev.setBuilder, next.setBuilder) ? prev.setBuilder : next.setBuilder,
  }
  if (Object.keys(merged.content).every((k) => merged.content[k] === prev.content[k])) merged.content = prev.content
  return Object.keys(merged).every((k) => merged[k] === prev[k]) ? prev : merged
}

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export const getSnapshot = () => snapshot
export const getCatalog = () => snapshot.catalog
export const getStoreData = () => data
export const getSettings = () => data.settings
export const getContent = () => data.content
/** Payment methods customers can choose at checkout (from the database; today Cash on Delivery). */
export const getPaymentMethods = () => paymentMethods

/** Storefront lookups: only active, purchasable products. */
export const getProducts = () => snapshot.catalog.products
export const getProductById = (id) => snapshot.catalog.byId[id] ?? null
export const getProductBySlug = (slug) => snapshot.catalog.bySlug[slug] ?? null
/** Any product, whatever its status (Admin, and labels for items set aside in a cart). */
export const getAnyProductById = (id) => snapshot.catalog.allById[id] ?? null

// ─── Loading ─────────────────────────────────────────────────────────────────

let publicPromise = null
let publicRetry = null

/** Loads (or refreshes) the public catalog. Never replaces the Admin's fuller data. */
export function loadStorefront({ force = false } = {}) {
  if (source === 'admin') return Promise.resolve(snapshot)
  if (publicPromise && !force) return publicPromise
  clearTimeout(publicRetry)
  publicPromise = storefrontApi
    .load()
    .then((payload) => {
      if (source === 'admin') return
      const { data: next, issues } = fromPayload(payload)
      data = mergeData(data, next)
      paymentMethods = cleanPaymentMethods(payload.paymentMethods)
      loadIssues = issues
      wholeCatalog = isWholeCatalog(payload, next, issues)
      source = 'api'
      publicError = null
      publicLoadedAt = Date.now()
      const { attributes, products, collections, content, settings, setBuilder } = payload
      writeStorage(STORAGE_KEYS.catalogCache, { version: STORE_SCHEMA_VERSION, savedAt: nowIso(), data: { attributes, products, collections, content, settings, setBuilder, paymentMethods: payload.paymentMethods } })
      emit()
    })
    .catch((error) => {
      // The site keeps working from the data it has; try again shortly.
      publicError = error.message
      publicRetry = setTimeout(() => loadStorefront(), PUBLIC_RETRY_MS)
      emit()
    })
    .finally(() => {
      publicPromise = null
    })
  return publicPromise
}

let adminRefreshTimer = null
let adminPoll = null
let adminLoading = null

/** Loads everything the Admin manages, with the signed-in admin's session (one load at a time). */
export function loadAdminData({ silent = false } = {}) {
  adminLoading ??= fetchAdminData({ silent }).finally(() => {
    adminLoading = null
  })
  return adminLoading
}

async function fetchAdminData({ silent }) {
  if (!silent) {
    admin = { status: 'loading', error: null }
    emit()
  }
  try {
    const [store, orderList, activityList] = await Promise.all([adminRequest('/store'), adminRequest('/orders'), adminRequest('/activity')])
    const { data: next, issues } = fromPayload(store)
    data = mergeData(data, next)
    loadIssues = issues
    const nextOrders = sanitizeOrders(orderList.orders)
    if (!sameJson(nextOrders, orders)) orders = nextOrders
    const nextActivity = sanitizeActivity(activityList.activity)
    if (!sameJson(nextActivity, activity)) activity = nextActivity
    source = 'admin'
    admin = { status: 'ready', error: null }
    startAdminPolling()
  } catch (error) {
    // A silent refresh keeps showing what is loaded; a first load shows the error.
    admin = silent && admin.status === 'ready' ? admin : { status: 'error', error: error.message }
  }
  emit()
  return snapshot
}

function startAdminPolling() {
  if (adminPoll || typeof document === 'undefined') return
  adminPoll = setInterval(() => {
    if (source === 'admin' && document.visibilityState === 'visible') loadAdminData({ silent: true })
  }, ADMIN_REFRESH_MS)
}

/** Reconciles with the database shortly after a change (other tabs, orders placed meanwhile). */
function scheduleAdminRefresh() {
  clearTimeout(adminRefreshTimer)
  adminRefreshTimer = setTimeout(() => {
    if (source === 'admin') loadAdminData({ silent: true })
  }, 1500)
}

/** Signing out: forget admin-only data (drafts, orders, activity) and show public data again. */
export function clearAdminData() {
  clearInterval(adminPoll)
  clearTimeout(adminRefreshTimer)
  adminPoll = null
  const wasAdmin = source === 'admin'
  orders = []
  activity = []
  admin = { status: 'idle', error: null }
  lastSave = { ok: true, at: null }
  if (wasAdmin) {
    source = 'cache'
    emit()
    loadStorefront({ force: true })
  } else emit()
}

if (typeof document !== 'undefined') {
  // Long-open storefront tabs pick up Admin changes when the visitor comes back to them.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && source !== 'admin' && Date.now() - publicLoadedAt > PUBLIC_REFRESH_AFTER_MS) loadStorefront()
  })
}

// ─── Saving ──────────────────────────────────────────────────────────────────

function pushActivity(entry) {
  if (!entry) return
  const [clean] = sanitizeActivity([entry])
  if (clean) activity = [clean, ...activity.filter((a) => a.id !== clean.id)].slice(0, MAX_ACTIVITY)
}

/** Runs one API save; on success applies the change locally, records it and schedules a re-sync. */
async function save(call, apply) {
  try {
    const response = await call()
    const extra = apply(response) ?? {}
    pushActivity(response?.activity)
    lastSave = { ok: true, at: nowIso() }
    emit()
    scheduleAdminRefresh()
    return { ok: true, persisted: true, ...extra }
  } catch (error) {
    lastSave = { ok: false, at: nowIso(), error: error.message }
    emit()
    if (error.status === 409 || error.status === 404) scheduleAdminRefresh()
    return fail(error.message || 'The change could not be saved. Please try again.')
  }
}

const setData = (next) => {
  data = next
}

// ─── Products ────────────────────────────────────────────────────────────────

export const findEditableProduct = (id) => data.products.find((p) => p.id === id) ?? null

/** Builds the storefront view of an unsaved draft (Admin preview). */
export function previewProduct(draft) {
  const byId = { ...snapshot.catalog.allById }
  return buildProduct(draft, byId)
}

/** A slug-safe id that no product uses yet. */
export function uniqueProductId(base) {
  const root = base || 'product'
  let id = root
  for (let n = 2; data.products.some((p) => p.id === id || p.slug === id); n++) id = `${root}-${n}`
  return id
}

/** Removes per-variant settings for option ids the product no longer has. */
function pruneVariantSettings(product) {
  if (product.bundle) return { ...product, variantSettings: {} }
  const ids = { material: new Set(product.materials.map((o) => o.id)), color: new Set(product.colors.map((o) => o.id)), size: new Set(product.sizes.map((o) => o.id)) }
  const variantSettings = Object.fromEntries(
    Object.entries(product.variantSettings ?? {}).filter(([key, v]) => {
      const [m, c, sz] = key.split('|')
      return ids.material.has(m) && ids.color.has(c) && ids.size.has(sz) && Object.keys(v).length
    }),
  )
  const colorImages = Object.fromEntries(Object.entries(product.colorImages ?? {}).filter(([colorId, list]) => ids.color.has(colorId) && list.length))
  return { ...product, variantSettings, colorImages }
}

/** Keeps collection membership in sync with the product's chosen collections. */
function withCollectionMembership(collections, productId, collectionIds) {
  if (!collectionIds) return collections
  return collections.map((c) => {
    const has = c.productIds.includes(productId)
    const wants = collectionIds.includes(c.id)
    if (has === wants) return c
    return { ...c, productIds: wants ? [...c.productIds, productId] : c.productIds.filter((id) => id !== productId) }
  })
}

const replaceProduct = (product) => {
  if (!product) return
  const exists = data.products.some((p) => p.id === product.id)
  setData({ ...data, products: exists ? data.products.map((p) => (p.id === product.id ? product : p)) : [...data.products, product] })
}

const forApi = ({ updatedAt: _u, ...product }) => product

export function createProduct(product, { collectionIds, message } = {}) {
  if (data.products.some((p) => p.id === product.id)) return Promise.resolve(fail('A product with this id already exists.'))
  if (data.products.some((p) => p.slug === product.slug)) return Promise.resolve(fail('Another product already uses this URL slug.'))
  const next = pruneVariantSettings(clone(product))
  return save(
    () => adminRequest('/products', { method: 'POST', body: { product: forApi(next), collectionIds: collectionIds ?? [], message } }),
    (res) => {
      replaceProduct(res.product)
      setData({ ...data, collections: withCollectionMembership(data.collections, next.id, collectionIds ?? []) })
      return { id: next.id }
    },
  )
}

/**
 * Saves a product. `base` is the product as the editor first loaded it: only the variant settings the
 * admin changed since then are written, so stock that orders reserved meanwhile is never overwritten.
 */
export function updateProduct(id, product, { collectionIds, message, base } = {}) {
  const current = findEditableProduct(id)
  if (!current) return Promise.resolve(fail('This product no longer exists.'))
  if (data.products.some((p) => p.id !== id && p.slug === product.slug)) return Promise.resolve(fail('Another product already uses this URL slug.'))
  const next = pruneVariantSettings({ ...clone(product), id })
  return save(
    () => adminRequest(`/products/${encodeURIComponent(id)}`, { method: 'PUT', body: { product: forApi(next), base: { variantSettings: (base ?? current).variantSettings ?? {} }, collectionIds, message } }),
    (res) => {
      replaceProduct(res.product)
      setData({ ...data, collections: withCollectionMembership(data.collections, id, collectionIds) })
    },
  )
}

const PATCHABLE = ['status', 'featured', 'bestSeller', 'isNew', 'setEligible']

/** Small field changes from lists (status, flags, eligibility) without opening the editor. */
export function patchProduct(id, patch, message) {
  const current = findEditableProduct(id)
  if (!current) return Promise.resolve(fail('This product no longer exists.'))
  if (!Object.keys(patch).every((k) => PATCHABLE.includes(k))) return updateProduct(id, { ...current, ...patch }, { message })
  return save(
    () => adminRequest(`/products/${encodeURIComponent(id)}`, { method: 'PATCH', body: { patch, message } }),
    (res) => replaceProduct(res.product ?? { ...current, ...patch }),
  )
}

export function duplicateProduct(id) {
  const original = findEditableProduct(id)
  if (!original) return Promise.resolve(fail('This product no longer exists.'))
  const newId = uniqueProductId(`${original.slug}-copy`)
  const copy = { ...clone(original), id: newId, slug: newId, name: `${original.name} (Copy)`, status: 'draft', createdAt: nowIso().slice(0, 10) }
  const collectionIds = data.collections.filter((c) => c.productIds.includes(id)).map((c) => c.id)
  return createProduct(copy, { collectionIds })
}

/** Ready-made sets that contain a product (a product can't be deleted while a set needs it). */
export const bundlesUsing = (id) => data.products.filter((p) => p.bundle?.components.some((c) => c.productId === id))

export function deleteProduct(id) {
  const current = findEditableProduct(id)
  if (!current) return Promise.resolve(fail('This product no longer exists.'))
  const sets = bundlesUsing(id)
  if (sets.length) return Promise.resolve(fail(`“${current.name}” is part of ${sets.map((s) => `“${s.name}”`).join(', ')}. Remove it from those sets first, or archive it instead.`))
  return save(
    () => adminRequest(`/products/${encodeURIComponent(id)}`, { method: 'DELETE', body: { message: `Deleted product “${current.name}”.` } }),
    () => {
      const products = data.products.filter((p) => p.id !== id).map((p) => (p.relatedProducts.includes(id) ? { ...p, relatedProducts: p.relatedProducts.filter((r) => r !== id) } : p))
      const collections = data.collections.map((c) => (c.productIds.includes(id) ? { ...c, productIds: c.productIds.filter((p) => p !== id) } : c))
      const content = clone(data.content)
      for (const tab of content.home.popular.tabs) tab.order = tab.order.filter((p) => p !== id)
      setData({ ...data, products, collections, content })
    },
  )
}

// ─── Variants & inventory ────────────────────────────────────────────────────

function updateVariantSetting(productId, selection, patch, message) {
  const product = findEditableProduct(productId)
  if (!product || product.bundle) return Promise.resolve(fail('Stock for ready-made sets comes from the products they contain.'))
  return save(
    () => adminRequest(`/products/${encodeURIComponent(productId)}/variant`, { method: 'PATCH', body: { selection, ...patch, message } }),
    (res) => replaceProduct(res.product),
  )
}

/** Sets a variant's stock. Quantities must be whole numbers ≥ 0. */
export function setVariantStock(productId, selection, quantity) {
  const qty = Number(quantity)
  if (!Number.isInteger(qty) || qty < 0) return Promise.resolve(fail('Stock must be a whole number of 0 or more.'))
  const product = findEditableProduct(productId)
  return updateVariantSetting(productId, selection, { stock: qty }, `Set stock of “${product?.name}” ${variantKey(selection).replaceAll('|', ' / ')} to ${qty}.`)
}

/** Offers or withdraws one variant (withdrawn variants can't be selected or bought). */
export function setVariantAvailable(productId, selection, available) {
  const product = findEditableProduct(productId)
  return updateVariantSetting(productId, selection, { available: Boolean(available) }, `${available ? 'Offered' : 'Withdrew'} “${product?.name}” ${variantKey(selection).replaceAll('|', ' / ')}.`)
}

// ─── Store Attributes ────────────────────────────────────────────────────────

const ATTRIBUTE_NOUN = { categories: 'category', sizes: 'size', colors: 'colour', materials: 'material' }

/** Applies the attributes the server returned after a change (labels everywhere update at once). */
function applyAttributes(res) {
  setData({ ...data, attributes: sanitizeAttributes(res?.attributes, data.attributes) })
}

/** Creates (`isNew`) or updates a category, size, colour or material. Ids never change. */
export function saveAttribute(kind, attribute, { isNew = false } = {}) {
  const list = data.attributes[kind]
  if (!list) return Promise.resolve(fail('Unknown attribute type.'))
  const exists = list.some((a) => a.id === attribute.id)
  if (isNew && exists) return Promise.resolve(fail(`Another ${ATTRIBUTE_NOUN[kind]} already uses the id “${attribute.id}”. Choose another name.`))
  if (!isNew && !exists) return Promise.resolve(fail('This item no longer exists.'))
  const body = { attribute: clone(attribute) }
  return save(
    () => (isNew ? adminRequest(`/attributes/${kind}`, { method: 'POST', body }) : adminRequest(`/attributes/${kind}/${encodeURIComponent(attribute.id)}`, { method: 'PUT', body })),
    applyAttributes,
  )
}

/** Deletes an attribute nothing uses (the server and database refuse anything in use). */
export function deleteAttribute(kind, id) {
  return save(() => adminRequest(`/attributes/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' }), applyAttributes)
}

/** Saves a new display order for one attribute list. */
export function reorderAttributes(kind, ids) {
  return save(() => adminRequest(`/attributes/${kind}/reorder`, { method: 'POST', body: { ids } }), applyAttributes)
}

// ─── Collections ─────────────────────────────────────────────────────────────

/**
 * Creates or updates a collection. `previousId` renames a (non-core) collection's slug and updates
 * homepage references to it.
 */
export function saveCollection(collection, { isNew = false, previousId = collection.id } = {}) {
  const exists = (id) => data.collections.some((c) => c.id === id)
  if (isNew && exists(collection.id)) return Promise.resolve(fail('Another collection already uses this URL slug.'))
  if (!isNew && !exists(previousId)) return Promise.resolve(fail('This collection no longer exists.'))
  const renamed = !isNew && previousId !== collection.id
  if (renamed && CORE_COLLECTION_IDS.includes(previousId)) return Promise.resolve(fail('Core collection URLs can’t change — they are linked across the storefront.'))
  if (renamed && exists(collection.id)) return Promise.resolve(fail('Another collection already uses this URL slug.'))
  const next = clone(collection)
  const message = `${isNew ? 'Created' : 'Updated'} collection “${next.title}”${renamed ? ` (URL /collections/${previousId} → /collections/${next.id})` : ''}.`
  return save(
    () =>
      isNew
        ? adminRequest('/collections', { method: 'POST', body: { collection: next, message } })
        : adminRequest(`/collections/${encodeURIComponent(previousId)}`, { method: 'PUT', body: { collection: next, message } }),
    (res) => {
      const saved = res.collection ?? next
      const collections = isNew ? [...data.collections, saved] : data.collections.map((c) => (c.id === previousId ? saved : c))
      let content = data.content
      if (renamed) {
        content = clone(data.content)
        for (const card of content.home.categories.cards) if (card.collectionId === previousId) card.collectionId = saved.id
        for (const chip of content.home.colors.chips) if (chip.collectionId === previousId) chip.collectionId = saved.id
      }
      setData({ ...data, collections, content })
    },
  )
}

export function deleteCollection(id) {
  if (CORE_COLLECTION_IDS.includes(id)) return Promise.resolve(fail('Core collections are linked across the storefront and can’t be deleted. Disable it instead.'))
  const current = data.collections.find((c) => c.id === id)
  if (!current) return Promise.resolve(fail('This collection no longer exists.'))
  return save(
    () => adminRequest(`/collections/${encodeURIComponent(id)}`, { method: 'DELETE', body: { message: `Deleted collection “${current.title}”.` } }),
    () => {
      const content = clone(data.content)
      content.home.categories.cards = content.home.categories.cards.filter((card) => card.collectionId !== id)
      for (const chip of content.home.colors.chips) if (chip.collectionId === id) chip.collectionId = ''
      setData({ ...data, collections: data.collections.filter((c) => c.id !== id), content })
    },
  )
}

// ─── Content, settings, Build a Set ──────────────────────────────────────────

export function updateContent(section, value, message) {
  const next = clone(value)
  return save(
    () => adminRequest(`/content/${encodeURIComponent(section)}`, { method: 'PUT', body: { value: next, message: message ?? `Updated ${section} content.` } }),
    () => setData({ ...data, content: { ...data.content, [section]: next } }),
  )
}

export function updateSettings(settings, message = 'Updated store settings.') {
  const next = clone(settings)
  return save(
    () => adminRequest('/settings', { method: 'PUT', body: { settings: next, message } }),
    (res) => setData({ ...data, settings: res.settings ?? next }),
  )
}

export function updateSetBuilder(setBuilder, message = 'Updated Build a Set settings.') {
  const next = clone(setBuilder)
  return save(
    () => adminRequest('/set-builder', { method: 'PUT', body: { setBuilder: next, message } }),
    () => setData({ ...data, setBuilder: next }),
  )
}

/** Restores the default store settings (the only factory reset available on live data). */
export function resetToDefaults(part = 'settings') {
  if (part !== 'settings') return Promise.resolve(fail('Only the store settings can be restored to their defaults.'))
  return updateSettings(clone(DEFAULT_SETTINGS), 'Restored the default store settings.')
}

/** Everything the Admin can export as JSON (a backup of what is loaded right now). */
export const exportStoreData = () => ({ version: STORE_SCHEMA_VERSION, exportedAt: nowIso(), ...clone(data), orders: clone(orders) })

// ─── Orders ──────────────────────────────────────────────────────────────────

/** Changes an order's status (cancelling returns its stock). Customers are not e-mailed. */
export function updateOrderStatus(id, status, note = '') {
  if (!ORDER_STATUSES.includes(status)) return Promise.resolve(fail('Unknown order status.'))
  if (!orders.some((o) => o.id === id)) return Promise.resolve(fail('This order no longer exists.'))
  return save(
    () => adminRequest(`/orders/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status, note: note.trim().slice(0, 500) } }),
    (res) => {
      const updated = sanitizeOrder(res.order)
      if (updated) orders = orders.map((o) => (o.id === id ? updated : o))
    },
  )
}

/** Deletes a cancelled order (the database only allows deleting cancelled orders). */
export function deleteOrder(id) {
  if (!orders.some((o) => o.id === id)) return Promise.resolve(fail('This order no longer exists.'))
  return save(
    () => adminRequest(`/orders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    () => {
      orders = orders.filter((o) => o.id !== id)
    },
  )
}

export function clearActivity() {
  return save(
    () => adminRequest('/activity', { method: 'DELETE' }),
    () => {
      activity = []
    },
  )
}

// ─── Test helper ─────────────────────────────────────────────────────────────

/** Puts the store back to its first-load state (tests). */
export function resetStoreForTests(state = initialState()) {
  data = state.data
  paymentMethods = state.paymentMethods
  source = state.source
  loadIssues = []
  wholeCatalog = false
  publicLoadedAt = 0
  publicError = null
  admin = { status: 'idle', error: null }
  orders = []
  activity = []
  lastSave = { ok: true, at: null }
  clearInterval(adminPoll)
  clearTimeout(adminRefreshTimer)
  clearTimeout(publicRetry)
  adminPoll = null
  emit()
}
