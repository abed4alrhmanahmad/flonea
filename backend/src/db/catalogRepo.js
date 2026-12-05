/**
 * Catalog and site-configuration reads. The same queries serve the public storefront (anonymous client:
 * RLS returns only active products, enabled collections and enabled delivery/payment methods) and the
 * Admin (admin's client: RLS returns everything).
 */
import { fetchAll, run } from './query.js'

/**
 * Store Attributes from the existing tables: categories, the shared list stored in
 * site_content('navigation').storeAttributes, and the per-product option rows (used until anything is
 * saved centrally, and for product types of sizes). Everyone may read them: products, carts and orders
 * need their labels.
 */
export async function fetchAttributeRows(db) {
  const [categories, nav, sizes, colors, materials, products] = await Promise.all([
    run(db.from('categories').select('*').order('sort_order').order('id')),
    run(db.from('site_content').select('content').eq('section', 'navigation').maybeSingle()),
    fetchAll((o) => db.from('product_sizes').select('product_id, id, name, dims', o).order('product_id').order('id')),
    fetchAll((o) => db.from('product_colors').select('product_id, id, name, hex', o).order('product_id').order('id')),
    fetchAll((o) => db.from('product_materials').select('product_id, id, name, short_name, description', o).order('product_id').order('id')),
    fetchAll((o) => db.from('products').select('id, category_id', o).order('id')),
  ])
  return { categories, stored: nav?.content?.storeAttributes ?? null, sizes, colors, materials, products }
}

/**
 * Each product's own rows, embedded in the products request (one round trip instead of eight). The
 * foreign key is named because some tables reach products by more than one path. Child rows are
 * filtered by their own RLS exactly as when read separately (visible only with their product).
 */
const PRODUCT_CHILDREN = {
  materials: { table: 'product_materials!product_materials_product_id_fkey', order: ['id'] },
  colors: { table: 'product_colors!product_colors_product_id_fkey', order: ['id'] },
  sizes: { table: 'product_sizes!product_sizes_product_id_fkey', order: ['id'] },
  variantSettings: { table: 'product_variant_settings!product_variant_settings_product_id_fkey', order: ['material_id', 'color_id', 'size_id'] },
  restrictions: { table: 'product_variant_restrictions!product_variant_restrictions_product_id_fkey', order: ['id'] },
  bundleComponents: { table: 'bundle_components!bundle_components_bundle_product_id_fkey', order: ['position'] },
  related: { table: 'product_related!product_related_product_id_fkey', order: ['position'] },
}
const PRODUCT_SELECT = ['*', ...Object.entries(PRODUCT_CHILDREN).map(([alias, c]) => `${alias}:${c.table}(*)`)].join(',')

/**
 * Products and their options, variant settings, restrictions, set contents and related links, as flat
 * row lists ordered by product, then as before (the mappers' input is unchanged).
 */
export async function fetchCatalogRows(db, { productId } = {}) {
  const rows = await fetchAll((o) => {
    let q = db.from('products').select(PRODUCT_SELECT, o)
    if (productId) q = q.eq('id', productId)
    q = q.order('id')
    for (const [alias, c] of Object.entries(PRODUCT_CHILDREN)) for (const column of c.order) q = q.order(column, { referencedTable: alias })
    return q
  })
  const out = { products: [], ...Object.fromEntries(Object.keys(PRODUCT_CHILDREN).map((alias) => [alias, []])) }
  for (const row of rows) {
    const product = { ...row }
    for (const alias of Object.keys(PRODUCT_CHILDREN)) {
      out[alias].push(...(row[alias] ?? []))
      delete product[alias]
    }
    out.products.push(product)
  }
  return out
}

export async function fetchCollectionRows(db) {
  const rows = await fetchAll((o) =>
    db
      .from('collections')
      .select('*, collection_products!collection_products_collection_id_fkey(*)', o)
      .order('sort_order')
      .order('id')
      .order('position', { referencedTable: 'collection_products' })
      .order('product_id', { referencedTable: 'collection_products' }),
  )
  return {
    collections: rows.map(({ collection_products: _members, ...collection }) => collection),
    collectionProducts: rows.flatMap((c) => c.collection_products ?? []),
  }
}

export const fetchCategories = (db) => run(db.from('categories').select('*').order('sort_order').order('id'))

/** Store Attributes input built from rows the storefront load already has (no extra reads but categories). */
export function attributeRowsFrom(catalog, siteContent, categories) {
  const nav = siteContent.find((r) => r.section === 'navigation')
  return { categories, stored: nav?.content?.storeAttributes ?? null, sizes: catalog.sizes, colors: catalog.colors, materials: catalog.materials, products: catalog.products }
}

export async function fetchSiteRows(db) {
  const [content, store, shipping, payments, roles] = await Promise.all([
    run(db.from('site_content').select('section, content').order('section')),
    run(db.from('store_settings').select('*').maybeSingle()),
    run(db.from('shipping_methods').select('*').order('sort_order').order('id')),
    run(db.from('payment_methods').select('*').order('sort_order').order('id')),
    run(db.from('set_builder_roles').select('*').order('role')),
  ])
  return { content, store, shipping, payments, roles }
}
