/**
 * Catalog + site data in the frontend's shape: one request gives the storefront everything it renders.
 * Public data is read with the anonymous client (RLS shows only what visitors may see) and cached
 * briefly; any Admin change, new order or cancellation clears the cache so customers see it on their
 * next load. Prices, stock and totals are re-checked by the database at checkout either way.
 *
 * Freshness: a copy younger than `cacheMs` is served as is (and renewed in the background near the end
 * of that time). A copy up to `staleMs` older is still served at once while a fresh one loads in the
 * background, so a visitor never waits for the database because the cache just expired. Only changes
 * made outside the API (e.g. directly in the database) can therefore appear up to cacheMs + staleMs late.
 */
import { attributeRowsFrom, fetchCatalogRows, fetchCategories, fetchCollectionRows, fetchSiteRows } from '../db/catalogRepo.js'
import { mapAiStudio, mapAttributes, mapCollections, mapContent, mapPaymentMethods, mapProducts, mapSetBuilder, mapSettings } from '../mappers/catalog.js'

export async function loadStoreData(db, { publicView }) {
  const [catalog, collections, site, categories] = await Promise.all([fetchCatalogRows(db), fetchCollectionRows(db), fetchSiteRows(db), fetchCategories(db)])
  return {
    // Store Attributes: the one source of category, size, colour and material labels and swatches.
    attributes: mapAttributes(attributeRowsFrom(catalog, site.content, categories)),
    products: mapProducts(catalog),
    collections: mapCollections(collections.collections, collections.collectionProducts, { addHiddenCore: publicView }),
    // Public view: unpublished FAQ answers (Admin → FAQ) are removed before the content is sent out.
    content: mapContent(site.content, { publicView }),
    settings: mapSettings(site.store, site.shipping),
    setBuilder: mapSetBuilder(site.roles),
    paymentMethods: mapPaymentMethods(site.payments, { enabledOnly: publicView }),
    // Per-product AI customization settings (site_content('navigation').aiStudio) — no schema change.
    aiStudio: mapAiStudio(site.content),
  }
}

/** Share of the cache lifetime after which a request also starts a background refresh. */
const REFRESH_AHEAD = 0.6

export function createStorefrontService({ gateway, cacheMs, staleMs = 0, logger }) {
  let cache = null
  let cachedAt = 0
  let pending = null
  let generation = 0

  function load() {
    const started = generation
    const promise = loadStoreData(gateway.public, { publicView: true })
      .then((result) => {
        const data = { ...result, generatedAt: new Date().toISOString() }
        // Don't cache a result that was being built while an Admin change cleared the cache.
        if (started === generation) {
          cache = data
          cachedAt = Date.now()
        }
        return data
      })
      .finally(() => {
        if (pending === promise) pending = null
      })
    pending = promise
    return promise
  }

  return {
    async getStorefront() {
      const age = Date.now() - cachedAt
      const refresh = () => {
        if (!pending) load().catch((error) => logger?.warn?.('storefront refresh failed', { message: error.message }))
      }
      if (cache && age < cacheMs) {
        // Refresh-ahead: under steady traffic the cache is renewed before it expires.
        if (age >= cacheMs * REFRESH_AHEAD) refresh()
        return cache
      }
      if (cache && age < cacheMs + staleMs) {
        refresh()
        return cache
      }
      return pending ?? load()
    },
    invalidate() {
      generation += 1
      cache = null
      cachedAt = 0
      // A load that started before the change must not be handed to later requests.
      pending = null
    },
  }
}
