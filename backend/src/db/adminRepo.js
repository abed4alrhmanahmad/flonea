/**
 * Admin writes. Every function receives the ADMIN's own client (their JWT), so the database's RLS
 * policies and private.is_admin() authorise each statement again — the API is not the only gate.
 */
import { conflict, fromDbError, notFound } from '../lib/errors.js'
import { inList, run } from './query.js'

const OPTION_TABLES = { materials: 'product_materials', colors: 'product_colors', sizes: 'product_sizes' }

// ─── Products ──────────────────────────────────────────────────────────────────

export async function getProductHead(db, id) {
  return run(db.from('products').select('id, kind, name, status, slug').eq('id', id).maybeSingle())
}

export async function updateProduct(db, id, values, context) {
  const rows = await run(db.from('products').update(values).eq('id', id).select('id'), context)
  if (!rows?.length) throw notFound('product_not_found', 'This product no longer exists.')
  return rows[0]
}

export async function deleteProduct(db, id) {
  const rows = await run(db.from('products').delete().eq('id', id).select('id, name'), {
    referencedCode: 'product_in_set',
    referenced: 'This product is part of a ready-made set. Remove it from the set first, or archive it instead.',
  })
  if (!rows?.length) throw notFound('product_not_found', 'This product no longer exists.')
  return rows[0]
}

export async function insertProduct(db, row, context) {
  return run(db.from('products').insert(row).select('id').single(), context)
}

export async function upsertOptions(db, kind, rows) {
  if (rows.length) await run(db.from(OPTION_TABLES[kind]).upsert(rows, { onConflict: 'product_id,id' }))
}

export async function deleteOptionsExcept(db, kind, productId, keepIds) {
  let q = db.from(OPTION_TABLES[kind]).delete().eq('product_id', productId)
  if (keepIds.length) q = q.not('id', 'in', inList(keepIds))
  await run(q)
}

export async function replaceRows(db, table, column, id, rows, context) {
  await run(db.from(table).delete().eq(column, id))
  if (rows.length) await run(db.from(table).insert(rows), context)
}

export async function getVariantRows(db, productId) {
  return run(db.from('product_variant_settings').select('*').eq('product_id', productId))
}

export async function upsertVariantRows(db, rows) {
  if (rows.length) await run(db.from('product_variant_settings').upsert(rows, { onConflict: 'product_id,material_id,color_id,size_id' }))
}

export async function deleteVariantRow(db, productId, { material_id, color_id, size_id }) {
  await run(db.from('product_variant_settings').delete().eq('product_id', productId).eq('material_id', material_id).eq('color_id', color_id).eq('size_id', size_id))
}

/** One Inventory change: an upsert that writes only the column that changed (see variantPatchRow). */
export async function patchVariant(db, row, context) {
  await run(db.from('product_variant_settings').upsert(row, { onConflict: 'product_id,material_id,color_id,size_id' }), context)
  // A row without any override means "use the defaults" — the same as no row. Only removed while it
  // really has no override (a reservation made meanwhile keeps it).
  await run(
    db.from('product_variant_settings').delete()
      .eq('product_id', row.product_id).eq('material_id', row.material_id).eq('color_id', row.color_id).eq('size_id', row.size_id)
      .is('stock', null).is('price', null).eq('is_available', true),
  )
}

export async function getMemberships(db, productId) {
  const rows = await run(db.from('collection_products').select('collection_id').eq('product_id', productId))
  return rows.map((r) => r.collection_id)
}

export async function addToCollectionEnd(db, collectionId, productId) {
  const last = await run(db.from('collection_products').select('position').eq('collection_id', collectionId).order('position', { ascending: false }).limit(1))
  await run(db.from('collection_products').insert({ collection_id: collectionId, product_id: productId, position: last.length ? last[0].position + 1 : 0 }))
}

export async function removeFromCollection(db, collectionId, productId) {
  await run(db.from('collection_products').delete().eq('collection_id', collectionId).eq('product_id', productId))
}

// ─── Store Attributes (existing tables only) ───────────────────────────────────

/** Products using an attribute (the option rows, or products for a category). */
const USAGE = { categories: ['products', 'category_id'], sizes: ['product_sizes', 'id'], colors: ['product_colors', 'id'], materials: ['product_materials', 'id'] }
const ORDER_COLUMN = { sizes: 'size_id', colors: 'color_id', materials: 'material_id' }

async function headCount(query) {
  const { count, error } = await query
  if (error) throw fromDbError(error)
  return count ?? 0
}

export const countAttributeUsage = (db, kind, id) => headCount(db.from(USAGE[kind][0]).select(USAGE[kind][1], { count: 'exact', head: true }).eq(USAGE[kind][1], id))

export const countActiveInCategory = (db, id) => headCount(db.from('products').select('id', { count: 'exact', head: true }).eq('category_id', id).eq('status', 'active'))

/** True when a size / colour / material appears in any past order line or set component. */
export async function attributeInOrders(db, kind, id) {
  const col = ORDER_COLUMN[kind]
  const [lines, parts] = await Promise.all([
    headCount(db.from('order_items').select('id', { count: 'exact', head: true }).eq(col, id)),
    headCount(db.from('order_item_components').select('id', { count: 'exact', head: true }).eq(col, id)),
  ])
  return lines + parts > 0
}

export async function insertCategory(db, row) {
  return run(db.from('categories').insert(row).select('id').single(), { duplicateCode: 'attribute_exists', duplicate: 'A category with this id already exists. Choose another name.' })
}

export async function updateCategory(db, id, values) {
  const rows = await run(db.from('categories').update(values).eq('id', id).select('id'))
  if (!rows?.length) throw notFound('attribute_not_found', 'This category no longer exists.')
}

export async function deleteCategory(db, id) {
  await run(db.from('categories').delete().eq('id', id), { referencedCode: 'attribute_in_use', referenced: 'Products still use this category, so it can’t be deleted. Deactivate it instead.' })
}

/** Writes a shared attribute's labels into every product option row that uses it (one statement). */
export async function updateOptionLabels(db, kind, id, values) {
  await run(db.from(OPTION_TABLES[kind]).update(values).eq('id', id))
}

/** Products whose option row for this attribute is currently switched on. */
export async function productsOfferingOption(db, kind, id) {
  const rows = await run(db.from(OPTION_TABLES[kind]).select('product_id').eq('id', id).eq('is_enabled', true))
  return rows.map((r) => r.product_id)
}

/** Switches an attribute's option rows on/off (optionally only for some products). */
export async function setOptionEnabled(db, kind, id, enabled, productIds = null) {
  let q = db.from(OPTION_TABLES[kind]).update({ is_enabled: enabled }).eq('id', id)
  if (productIds) {
    if (!productIds.length) return
    q = q.in('product_id', productIds)
  }
  await run(q)
}

// ─── Collections ───────────────────────────────────────────────────────────────

export async function getCollection(db, id) {
  return run(db.from('collections').select('*').eq('id', id).maybeSingle())
}

export async function nextCollectionSortOrder(db) {
  const rows = await run(db.from('collections').select('sort_order').order('sort_order', { ascending: false }).limit(1))
  return rows.length ? rows[0].sort_order + 1 : 1
}

export async function insertCollection(db, row) {
  return run(db.from('collections').insert(row).select('*').single(), { duplicateCode: 'collection_exists', duplicate: 'Another collection already uses this URL slug.' })
}

export async function updateCollection(db, id, values) {
  const rows = await run(db.from('collections').update(values).eq('id', id).select('*'), { duplicateCode: 'collection_exists', duplicate: 'Another collection already uses this URL slug.' })
  if (!rows?.length) throw notFound('collection_not_found', 'This collection no longer exists.')
  return rows[0]
}

export async function deleteCollection(db, id) {
  const rows = await run(db.from('collections').delete().eq('id', id).select('id, title'))
  if (!rows?.length) throw notFound('collection_not_found', 'This collection no longer exists.')
  return rows[0]
}

// ─── Content, settings, Build a Set ────────────────────────────────────────────

export async function getContent(db, section) {
  const row = await run(db.from('site_content').select('content').eq('section', section).maybeSingle())
  return row?.content ?? null
}

export async function upsertContent(db, section, content) {
  await run(db.from('site_content').upsert({ section, content }, { onConflict: 'section' }))
}

export async function updateStoreSettings(db, values) {
  const rows = await run(db.from('store_settings').update(values).eq('id', true).select('id'), { constraint: 'Some settings are not valid.' })
  if (!rows?.length) throw conflict('store_not_configured', 'The store settings row is missing.')
}

export async function getShippingIds(db) {
  return (await run(db.from('shipping_methods').select('id'))).map((r) => r.id)
}

export async function upsertShippingMethods(db, rows) {
  if (rows.length) await run(db.from('shipping_methods').upsert(rows, { onConflict: 'id' }))
}

export async function deleteShippingMethods(db, ids) {
  if (ids.length) await run(db.from('shipping_methods').delete().in('id', ids))
}

export async function updateSetBuilderRole(db, role, values) {
  const rows = await run(db.from('set_builder_roles').update(values).eq('role', role).select('role'), { constraint: 'One duvet cover per set is fixed.' })
  if (!rows?.length) throw conflict('set_builder_missing', `The Build a Set step “${role}” is missing.`)
}

// ─── Orders & activity ─────────────────────────────────────────────────────────

// customizations is embedded through order_items.customization_id. Admins can read it (RLS policy
// "Admins can read customizations"); the preview itself stays private and is served as a
// short-lived signed URL, never a public link.
const ORDER_SELECT =
  '*, order_items(*, order_item_components(*), customizations(*)), order_status_history(*)'

export async function listOrders(db, limit = 500) {
  return run(db.from('orders').select(ORDER_SELECT).order('created_at', { ascending: false }).limit(limit))
}

export async function getOrder(db, id) {
  return run(db.from('orders').select(ORDER_SELECT).eq('id', id).maybeSingle())
}

export async function setOrderStatus(db, id, status, note) {
  return run(db.rpc('update_order_status', { p_order_id: id, p_status: status, p_note: note ?? '' }), { notFoundCode: 'order_not_found', notFound: 'This order no longer exists.' })
}

export async function deleteCancelledOrder(db, id) {
  return run(db.from('orders').delete().eq('id', id).eq('status', 'cancelled').select('id, order_number'))
}

export async function listActivity(db, limit = 200) {
  return run(db.from('admin_activity').select('*').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit))
}

export async function insertActivity(db, row) {
  return run(db.from('admin_activity').insert(row).select('*').single())
}

export async function clearActivity(db) {
  await run(db.from('admin_activity').delete().gt('id', 0))
}
