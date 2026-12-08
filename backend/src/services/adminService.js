/**
 * Admin operations. Each one mirrors a mutation of the frontend store (frontend/src/store/store.js):
 * same rules, same activity messages, but written to Supabase with the admin's own JWT (`admin.db`), so
 * RLS checks every statement. Every change records an activity entry and clears the storefront cache.
 */
import * as repo from '../db/adminRepo.js'
import { fetchAttributeRows, fetchCatalogRows } from '../db/catalogRepo.js'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import {
  AI_STUDIO_KEY,
  ATTRIBUTES_KEY,
  attributeEntry,
  buildLibrary,
  bundleRows,
  currentSettingsByKey,
  formatDims,
  mapCollections,
  mapProducts,
  mapSetBuilder,
  mapSettings,
  optionLabelColumns,
  optionRows,
  planVariantSettings,
  productRow,
  publicAttributes,
  relatedRows,
  removeCollectionFromHome,
  removeProductFromHome,
  renameCollectionInHome,
  restrictionRows,
  settingsRows,
  storedLibrary,
  variantPatchRow,
} from '../mappers/catalog.js'
import { ATTRIBUTE_SCHEMAS } from '../validators/admin.js'
import { mapActivity, mapOrder, customizationPreviewPaths } from '../mappers/orders.js'
import { loadStoreData } from './storefrontService.js'
import { run } from '../db/query.js'

const PRODUCT_DUPLICATE = { duplicateCode: 'product_exists', duplicate: 'A product with this id or URL slug already exists.' }
const SLUG_TAKEN = { duplicateCode: 'slug_taken', duplicate: 'Another product already uses this URL slug.' }
const LINKS = { referencedCode: 'missing_reference', referenced: 'A related product, set item, category, size, colour or material no longer exists. Reload and try again.' }
const ATTRIBUTE_LABEL = { categories: 'category', sizes: 'size', colors: 'colour', materials: 'material' }
/** Categories that Build a Set and ready-made sets depend on: they can be edited, never deleted. */
const isProtectedCategory = (row) => Boolean(row?.set_role) || row?.id === 'bedding-sets'
const STATUS_LABEL = { placed: 'placed', processing: 'processing', shipped: 'shipped', delivered: 'delivered', cancelled: 'cancelled' }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Checks an attribute against its kind's schema (the kind comes from the URL). */
function parseAttribute(kind, attribute) {
  const result = ATTRIBUTE_SCHEMAS[kind].safeParse(attribute)
  if (!result.success) {
    throw badRequest('invalid_request', 'Some fields are missing or not valid.', {
      fields: result.error.issues.slice(0, 25).map((issue) => ({ path: ['attribute', ...issue.path].join('.'), message: issue.message })),
    })
  }
  return result.data
}

export function createAdminService({ storefront, logger, previews = null }) {
  async function record(admin, type, message, target) {
    try {
      const row = await repo.insertActivity(admin.db, {
        actor_id: admin.id,
        actor_label: String(admin.name || admin.email || 'admin').slice(0, 160),
        event_type: type,
        message: String(message).trim().slice(0, 400) || type,
        target_kind: target?.kind ?? '',
        target_id: String(target?.id ?? '').slice(0, 200),
      })
      return mapActivity(row)
    } catch (error) {
      // The change itself succeeded; a missing history line must not turn it into a failure.
      logger.warn('admin activity not recorded', { type, code: error.code })
      return null
    }
  }

  const changed = () => storefront.invalidate()

  async function getProduct(admin, id) {
    return mapProducts(await fetchCatalogRows(admin.db, { productId: id }))[0] ?? null
  }

  async function getCollection(admin, id) {
    const [row, members] = await Promise.all([repo.getCollection(admin.db, id), run(admin.db.from('collection_products').select('*').eq('collection_id', id).order('position'))])
    return row ? mapCollections([row], members)[0] : null
  }

  async function updateHome(admin, transform) {
    const home = await repo.getContent(admin.db, 'home')
    if (!home) return
    const next = transform(home)
    if (!same(next, home)) await repo.upsertContent(admin.db, 'home', next)
  }

  // ─── Store Attributes library (categories table + site_content('navigation').storeAttributes) ───
  const loadLibrary = async (admin) => buildLibrary(await fetchAttributeRows(admin.db))

  async function saveLibrary(admin, lib) {
    const nav = (await repo.getContent(admin.db, 'navigation')) ?? {}
    await repo.upsertContent(admin.db, 'navigation', { ...nav, [ATTRIBUTES_KEY]: storedLibrary(lib) })
  }

  const OPTION_KINDS = ['sizes', 'colors', 'materials']
  const labelsFor = (kind, a) => (kind === 'sizes' ? { name: a.name, dims: formatDims(a) } : kind === 'colors' ? { name: a.name, hex: a.hex } : { name: a.name, short: a.short, description: a.description })

  /**
   * Store Attributes rules for a product save: categories and options must exist; inactive ones can stay
   * but not be newly chosen; names and swatches always come from Store Attributes; an inactive option is
   * stored switched off (and switched back on when the attribute is reactivated).
   */
  function applyLibrary(product, lib, before) {
    const category = lib.categories.find((c) => c.id === product.category)
    if (!category) throw badRequest('unknown_category', 'Choose a category from Store Attributes.')
    if (!category.active && product.status === 'active') throw conflict('category_inactive', `“${category.name}” is inactive, so its products can’t be active. Choose an active category, or save as a draft.`)
    if (!category.active && before?.category !== product.category) throw conflict('category_inactive', 'This category is inactive. Choose an active category, or reactivate it in Store Attributes.')
    const suspend = { sizes: [], colors: [], materials: [] }
    if (product.bundle) return { product, suspend }
    const next = structuredClone(product)
    for (const kind of OPTION_KINDS) {
      const byId = new Map(lib[kind].map((a) => [a.id, a]))
      const had = new Set((before?.[kind] ?? []).map((o) => o.id))
      next[kind] = next[kind].map((o) => {
        const a = byId.get(o.id)
        if (!a) throw conflict('attribute_missing', `“${o.name || o.id}” no longer exists in Store Attributes. Reload and try again.`)
        if (!a.active && !had.has(o.id)) throw conflict('attribute_inactive', 'An inactive size, colour or material can’t be added to a product. Reactivate it in Store Attributes first.')
        let enabled = o.enabled !== false
        if (!a.active && enabled) {
          suspend[kind].push(o.id)
          enabled = false
        }
        return { ...o, ...labelsFor(kind, a), enabled }
      })
    }
    return { product: next, suspend }
  }

  async function rememberSuspended(admin, lib, productId, suspend) {
    let changed = false
    for (const kind of OPTION_KINDS) {
      for (const id of suspend[kind]) {
        const entry = lib[kind].find((a) => a.id === id)
        if (entry && !entry.suspended.includes(productId)) {
          entry.suspended.push(productId)
          changed = true
        }
      }
    }
    if (changed) await saveLibrary(admin, lib)
  }

  async function writeProductChildren(db, product, { base, current }) {
    if (product.bundle) {
      await repo.replaceRows(db, 'bundle_components', 'bundle_product_id', product.id, bundleRows(product), { ...LINKS, constraint: 'A ready-made set can only contain single products.' })
    } else {
      const options = optionRows(product)
      await Promise.all(OPTION_KINDS.map((kind) => repo.upsertOptions(db, kind, options[kind])))
      await Promise.all(OPTION_KINDS.map((kind) => repo.deleteOptionsExcept(db, kind, product.id, options[kind].map((o) => o.id))))
      await repo.replaceRows(db, 'product_variant_restrictions', 'product_id', product.id, restrictionRows(product))
      const plan = planVariantSettings(product, { base, current })
      await repo.upsertVariantRows(db, plan.upserts)
      for (const row of plan.deletes) await repo.deleteVariantRow(db, product.id, row)
    }
    await repo.replaceRows(db, 'product_related', 'product_id', product.id, relatedRows(product), LINKS)
  }

  async function syncMemberships(db, productId, collectionIds) {
    const current = await repo.getMemberships(db, productId)
    for (const id of collectionIds) if (!current.includes(id)) await repo.addToCollectionEnd(db, id, productId)
    for (const id of current) if (!collectionIds.includes(id)) await repo.removeFromCollection(db, id, productId)
  }

  return {
    // ─── Reads ────────────────────────────────────────────────────────────────
    loadStore: (admin) => loadStoreData(admin.db, { publicView: false }),
    listOrders: async (admin) => {
      const rows = await repo.listOrders(admin.db)
      const orders = rows.map(mapOrder)
      if (!previews) return orders
      // Mint one short-lived signed URL per personalised line. The private storage key itself is
      // never sent to the browser, and there is no public URL for any preview.
      await Promise.all(rows.map(async (row, index) => {
        for (const { id, path } of customizationPreviewPaths(row)) {
          const url = await previews.signedUrl(path).catch(() => null)
          const item = orders[index].items.find((i) => i.customization?.id === id)
          if (item?.customization) item.customization.previewUrl = url
        }
      }))
      return orders
    },
    listActivity: async (admin) => (await repo.listActivity(admin.db)).map(mapActivity),

    // ─── Products ─────────────────────────────────────────────────────────────
    async createProduct(admin, { product: input, collectionIds, message }) {
      const lib = await loadLibrary(admin)
      const { product, suspend } = applyLibrary(input, lib, null)
      const row = productRow(product)
      await repo.insertProduct(admin.db, row, { ...PRODUCT_DUPLICATE, ...LINKS })
      try {
        await writeProductChildren(admin.db, product, { base: {}, current: {} })
        await syncMemberships(admin.db, product.id, collectionIds ?? [])
        // Marks the product as "updated" so it appears under the Dashboard's recently updated products.
        await repo.updateProduct(admin.db, product.id, { name: row.name })
      } catch (error) {
        // Never leave a half-created product behind.
        await repo.deleteProduct(admin.db, product.id).catch(() => {})
        throw error
      }
      await rememberSuspended(admin, lib, product.id, suspend)
      changed()
      const activity = await record(admin, 'product.create', message || `Created product “${row.name}” (${row.status}).`, { kind: 'product', id: product.id })
      return { product: await getProduct(admin, product.id), activity }
    },

    async updateProduct(admin, id, { product: input, base, collectionIds, message }) {
      if (input.id !== id) throw badRequest('id_mismatch', 'The product id in the address and in the data differ.')
      const head = await repo.getProductHead(admin.db, id)
      if (!head) throw notFound('product_not_found', 'This product no longer exists.')
      if ((input.bundle ? 'bundle' : 'single') !== head.kind) throw conflict('kind_locked', 'A product can’t switch between a single item and a ready-made set. Create a new product instead.')
      const [lib, before] = await Promise.all([loadLibrary(admin), getProduct(admin, id)])
      const { product, suspend } = applyLibrary(input, lib, before)
      const row = productRow(product)
      // `base` = the variant settings the admin started from: only fields changed since then are written,
      // so stock reserved by orders placed meanwhile is kept.
      const current = row.kind === 'single' ? currentSettingsByKey(await repo.getVariantRows(admin.db, id)) : {}
      const { id: _id, kind: _kind, ...values } = row
      await repo.updateProduct(admin.db, id, values, { ...SLUG_TAKEN, ...LINKS })
      await writeProductChildren(admin.db, product, { base: base?.variantSettings ?? {}, current })
      if (collectionIds) await syncMemberships(admin.db, id, collectionIds)
      await rememberSuspended(admin, lib, id, suspend)
      changed()
      const activity = await record(admin, 'product.update', message || `Updated product “${row.name}”.`, { kind: 'product', id })
      return { product: await getProduct(admin, id), activity }
    },

    async patchProduct(admin, id, { patch, message }) {
      const columns = { status: 'status', featured: 'is_featured', bestSeller: 'is_best_seller', isNew: 'is_new', setEligible: 'set_eligible' }
      const values = Object.fromEntries(Object.entries(patch).map(([k, v]) => [columns[k], v]))
      const head = await repo.getProductHead(admin.db, id)
      if (!head) throw notFound('product_not_found', 'This product no longer exists.')
      if (patch.status === 'active') {
        const product = await getProduct(admin, id)
        const category = (await loadLibrary(admin)).categories.find((c) => c.id === product?.category)
        if (category && !category.active) throw conflict('category_inactive', `“${category.name}” is inactive, so its products can’t be active. Reactivate it in Store Attributes first.`)
      }
      await repo.updateProduct(admin.db, id, values)
      changed()
      const activity = await record(admin, 'product.update', message || `Updated product “${head.name}”.`, { kind: 'product', id })
      return { product: await getProduct(admin, id), activity }
    },

    async deleteProduct(admin, id, { message } = {}) {
      const deleted = await repo.deleteProduct(admin.db, id)
      await updateHome(admin, (home) => removeProductFromHome(home, id))
      changed()
      const activity = await record(admin, 'product.delete', message || `Deleted product “${deleted.name}”.`, { kind: 'product', id })
      return { deletedId: id, activity }
    },

    async setVariant(admin, id, { selection, message, ...fields }) {
      const head = await repo.getProductHead(admin.db, id)
      if (!head) throw notFound('product_not_found', 'This product no longer exists.')
      if (head.kind === 'bundle') throw conflict('bundle_stock', 'Stock for ready-made sets comes from the products they contain.')
      await repo.patchVariant(admin.db, variantPatchRow(id, selection, fields), { referencedCode: 'option_missing', referenced: 'This size, colour or material no longer exists on the product.' })
      changed()
      const label = `${selection.material} / ${selection.color} / ${selection.size}`
      const activity = await record(admin, 'inventory.update', message || `Updated “${head.name}” ${label}.`, { kind: 'product', id })
      return { product: await getProduct(admin, id), activity }
    },

    // ─── Store Attributes ─────────────────────────────────────────────────────
    async createAttribute(admin, kind, { attribute, message }) {
      const value = parseAttribute(kind, attribute)
      const lib = await loadLibrary(admin)
      if (lib[kind].some((a) => a.id === value.id)) throw conflict('attribute_exists', 'An item with this id already exists. Choose another name.')
      const entry = attributeEntry(kind, value)
      const nextOrder = Math.max(0, ...lib[kind].map((a) => Number(a.sortOrder) || 0)) + 1
      if (kind === 'categories') {
        await repo.insertCategory(admin.db, { ...entry, sort_order: nextOrder })
        lib.categories.push({ id: entry.id, name: entry.name, active: value.active, sortOrder: nextOrder })
      } else {
        lib[kind].push({ ...entry, sortOrder: nextOrder, suspended: [] })
      }
      await saveLibrary(admin, lib)
      changed()
      const activity = await record(admin, 'attribute.create', message || `Added ${ATTRIBUTE_LABEL[kind]} “${entry.name}”.`, { kind: `attribute.${kind}`, id: entry.id })
      return { attributes: publicAttributes(await loadLibrary(admin)), activity }
    },

    async updateAttribute(admin, kind, id, { attribute, message }) {
      const value = parseAttribute(kind, attribute)
      if (value.id !== id) throw badRequest('id_mismatch', 'An item’s id can’t be changed.')
      const lib = await loadLibrary(admin)
      const index = lib[kind].findIndex((a) => a.id === id)
      if (index < 0) throw notFound('attribute_not_found', 'This item no longer exists.')
      const existing = lib[kind][index]
      const entry = attributeEntry(kind, value)
      const deactivate = existing.active !== false && value.active === false
      const activate = existing.active === false && value.active !== false
      if (kind === 'categories') {
        if (deactivate) {
          const n = await repo.countActiveInCategory(admin.db, id)
          if (n) throw conflict('category_in_use', `${n} active ${n === 1 ? 'product' : 'products'} still ${n === 1 ? 'uses' : 'use'} this category. Move these products to another category or set them to Draft before deactivating it.`)
        }
        const { id: _id, ...values } = entry
        await repo.updateCategory(admin.db, id, values)
        lib.categories[index] = { ...existing, active: value.active !== false }
        await saveLibrary(admin, lib)
      } else {
        const next = { ...existing, ...entry, sortOrder: existing.sortOrder, suspended: existing.suspended }
        const offering = deactivate ? await repo.productsOfferingOption(admin.db, kind, id) : []
        if (deactivate) next.suspended = [...new Set([...existing.suspended, ...offering])]
        if (activate) next.suspended = []
        lib[kind][index] = next
        // The list first (it remembers which products to switch back on), then the product rows that
        // checkout and order labels read. If the rows can't be written, the list is put back.
        await saveLibrary(admin, lib)
        try {
          await repo.updateOptionLabels(admin.db, kind, id, optionLabelColumns(kind, next))
          if (deactivate) await repo.setOptionEnabled(admin.db, kind, id, false)
          if (activate) await repo.setOptionEnabled(admin.db, kind, id, true, existing.suspended)
        } catch (error) {
          lib[kind][index] = existing
          await saveLibrary(admin, lib).catch(() => {})
          throw error
        }
      }
      changed()
      const status = deactivate ? ' (deactivated)' : activate ? ' (activated)' : ''
      const activity = await record(admin, 'attribute.update', message || `Updated ${ATTRIBUTE_LABEL[kind]} “${entry.name}”${status}.`, { kind: `attribute.${kind}`, id })
      return { attributes: publicAttributes(await loadLibrary(admin)), activity }
    },

    async deleteAttribute(admin, kind, id, { message } = {}) {
      const lib = await loadLibrary(admin)
      const existing = lib[kind].find((a) => a.id === id)
      if (!existing) throw notFound('attribute_not_found', 'This item no longer exists.')
      if (kind === 'categories' && isProtectedCategory({ id, set_role: existing.setRole })) throw conflict('category_protected', 'Build a Set and ready-made sets depend on this category, so it can’t be deleted. Deactivate it instead.')
      const used = await repo.countAttributeUsage(admin.db, kind, id)
      if (used) throw conflict('attribute_in_use', `“${existing.name}” is used by ${used} product${used === 1 ? '' : 's'}, so it can’t be deleted. Deactivate it instead.`)
      if (kind !== 'categories' && (await repo.attributeInOrders(admin.db, kind, id))) throw conflict('attribute_in_orders', `“${existing.name}” appears in past orders, so it can’t be deleted. Deactivate it instead.`)
      if (kind === 'categories') await repo.deleteCategory(admin.db, id)
      lib[kind] = lib[kind].filter((a) => a.id !== id)
      await saveLibrary(admin, lib)
      changed()
      const activity = await record(admin, 'attribute.delete', message || `Deleted ${ATTRIBUTE_LABEL[kind]} “${existing.name}”.`, { kind: `attribute.${kind}`, id })
      return { attributes: publicAttributes(await loadLibrary(admin)), activity }
    },

    async reorderAttributes(admin, kind, { ids, message }) {
      const lib = await loadLibrary(admin)
      const order = new Map(ids.map((id, i) => [id, i + 1]))
      const rest = lib[kind].filter((a) => !order.has(a.id))
      rest.forEach((a, i) => order.set(a.id, ids.length + i + 1))
      if (kind === 'categories') {
        for (const c of lib.categories) if (c.sortOrder !== order.get(c.id)) await repo.updateCategory(admin.db, c.id, { sort_order: order.get(c.id) })
      } else {
        for (const a of lib[kind]) a.sortOrder = order.get(a.id)
        await saveLibrary(admin, lib)
      }
      changed()
      const what = kind === 'categories' ? 'categories' : `${ATTRIBUTE_LABEL[kind]}s`
      const activity = await record(admin, 'attribute.reorder', message || `Changed the order of ${what}.`, { kind: `attribute.${kind}`, id: '' })
      return { attributes: publicAttributes(await loadLibrary(admin)), activity }
    },

    // ─── Collections ──────────────────────────────────────────────────────────
    async createCollection(admin, { collection, message }) {
      await repo.insertCollection(admin.db, {
        id: collection.id,
        title: collection.title,
        subtitle: collection.subtitle.trim(),
        image_ref: collection.image,
        is_enabled: collection.enabled,
        is_listed: collection.listed,
        is_core: false,
        sort_order: await repo.nextCollectionSortOrder(admin.db),
      })
      try {
        await repo.replaceRows(admin.db, 'collection_products', 'collection_id', collection.id, collection.productIds.map((p, i) => ({ collection_id: collection.id, product_id: p, position: i })), LINKS)
      } catch (error) {
        await repo.deleteCollection(admin.db, collection.id).catch(() => {})
        throw error
      }
      changed()
      const activity = await record(admin, 'collection.create', message || `Created collection “${collection.title}”.`, { kind: 'collection', id: collection.id })
      return { collection: await getCollection(admin, collection.id), activity }
    },

    async updateCollection(admin, previousId, { collection, message }) {
      const existing = await repo.getCollection(admin.db, previousId)
      if (!existing) throw notFound('collection_not_found', 'This collection no longer exists.')
      const renamed = previousId !== collection.id
      if (renamed && existing.is_core) throw conflict('core_collection', 'Core collection URLs can’t change — they are linked across the storefront.')
      const values = { title: collection.title, subtitle: collection.subtitle.trim(), image_ref: collection.image, is_enabled: collection.enabled, is_listed: collection.listed }
      await repo.updateCollection(admin.db, previousId, renamed ? { id: collection.id, ...values } : values)
      await repo.replaceRows(admin.db, 'collection_products', 'collection_id', collection.id, collection.productIds.map((p, i) => ({ collection_id: collection.id, product_id: p, position: i })), LINKS)
      if (renamed) await updateHome(admin, (home) => renameCollectionInHome(home, previousId, collection.id))
      changed()
      const text = message || `Updated collection “${collection.title}”${renamed ? ` (URL /collections/${previousId} → /collections/${collection.id})` : ''}.`
      const activity = await record(admin, 'collection.update', text, { kind: 'collection', id: collection.id })
      return { collection: await getCollection(admin, collection.id), activity }
    },

    async deleteCollection(admin, id, { message } = {}) {
      const existing = await repo.getCollection(admin.db, id)
      if (!existing) throw notFound('collection_not_found', 'This collection no longer exists.')
      if (existing.is_core) throw conflict('core_collection', 'Core collections are linked across the storefront and can’t be deleted. Disable it instead.')
      await repo.deleteCollection(admin.db, id)
      await updateHome(admin, (home) => removeCollectionFromHome(home, id))
      changed()
      const activity = await record(admin, 'collection.delete', message || `Deleted collection “${existing.title}”.`, { kind: 'collection', id })
      return { deletedId: id, activity }
    },

    /** Saves one product's AI customization config (site_content('navigation').aiStudio). No schema change. */
    async updateAiStudioProduct(admin, productId, { config, message }) {
      const nav = (await repo.getContent(admin.db, 'navigation')) ?? {}
      const current = nav[AI_STUDIO_KEY] ?? {}
      const products = { ...(current.products ?? {}), [productId]: config }
      await repo.upsertContent(admin.db, 'navigation', { ...nav, [AI_STUDIO_KEY]: { ...current, products } })
      changed()
      const activity = await record(admin, 'content.update', message || `Updated AI customization for ${productId}.`, { kind: 'product', id: productId })
      return { productId, config, activity }
    },

    // ─── Content, settings, Build a Set ───────────────────────────────────────
    async updateContent(admin, section, { value, message }) {
      // The navigation row also holds the Store Attributes list; a Content save keeps it.
      if (section === 'navigation') {
        const current = await repo.getContent(admin.db, section)
        if (current?.[ATTRIBUTES_KEY]) value = { ...value, [ATTRIBUTES_KEY]: current[ATTRIBUTES_KEY] }
        // The same row also holds the AI customization settings; a Content save must keep them.
        if (current?.[AI_STUDIO_KEY]) value = { ...value, [AI_STUDIO_KEY]: current[AI_STUDIO_KEY] }
      }
      await repo.upsertContent(admin.db, section, value)
      changed()
      const activity = await record(admin, 'content.update', message || `Updated ${section} content.`, { kind: 'content', id: section })
      const { [ATTRIBUTES_KEY]: _attributes, [AI_STUDIO_KEY]: _ai, ...saved } = (await repo.getContent(admin.db, section)) ?? {}
      return { section, value: saved, activity }
    },

    async updateSettings(admin, { settings, message }) {
      const rows = settingsRows(settings)
      await repo.updateStoreSettings(admin.db, rows.store)
      const existing = await repo.getShippingIds(admin.db)
      await repo.upsertShippingMethods(admin.db, rows.shipping)
      await repo.deleteShippingMethods(admin.db, existing.filter((id) => !rows.shipping.some((m) => m.id === id)))
      changed()
      const activity = await record(admin, 'settings.update', message || 'Updated store settings.', { kind: 'settings', id: '' })
      const [store, shipping] = await Promise.all([run(admin.db.from('store_settings').select('*').maybeSingle()), run(admin.db.from('shipping_methods').select('*').order('sort_order'))])
      return { settings: mapSettings(store, shipping), activity }
    },

    async updateSetBuilder(admin, { setBuilder, message }) {
      for (const role of ['pillow', 'duvet']) {
        await repo.updateSetBuilderRole(admin.db, role, { hint: setBuilder.roles[role].hint.trim(), max_quantity: setBuilder.roles[role].maxQuantity })
      }
      changed()
      const activity = await record(admin, 'setBuilder.update', message || 'Updated Build a Set settings.', { kind: 'setBuilder', id: '' })
      const roles = await run(admin.db.from('set_builder_roles').select('*'))
      return { setBuilder: mapSetBuilder(roles), activity }
    },

    // ─── Orders & activity ────────────────────────────────────────────────────
    async setOrderStatus(admin, id, { status, note }) {
      const before = await repo.getOrder(admin.db, id)
      if (!before) throw notFound('order_not_found', 'This order no longer exists.')
      await repo.setOrderStatus(admin.db, id, status, note)
      const after = await repo.getOrder(admin.db, id)
      if (status === 'cancelled' && before.status !== 'cancelled') changed() // stock was returned
      const text = before.status === status ? `Added a note to order ${before.order_number}.` : `Marked order ${before.order_number} as ${STATUS_LABEL[status]}.`
      const activity = await record(admin, 'order.status', text, { kind: 'order', id })
      return { order: mapOrder(after), activity }
    },

    async deleteOrder(admin, id) {
      const deleted = await repo.deleteCancelledOrder(admin.db, id)
      if (!deleted?.length) {
        const existing = await repo.getOrder(admin.db, id)
        if (!existing) throw notFound('order_not_found', 'This order no longer exists.')
        throw conflict('order_not_cancelled', 'Only cancelled orders can be deleted. Cancel the order first — that also returns its stock.')
      }
      const activity = await record(admin, 'order.delete', `Deleted order ${deleted[0].order_number}.`, { kind: 'order', id })
      return { deletedId: id, activity }
    },

    async clearActivity(admin) {
      await repo.clearActivity(admin.db)
      return { cleared: true }
    },
  }
}
