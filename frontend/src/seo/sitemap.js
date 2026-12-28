/**
 * Builds /sitemap.xml. Used at build time only (the `flonea-sitemap` plugin in vite.config.js); nothing
 * here is part of the browser bundle.
 *
 * The site is a static site whose host rewrites unknown paths to index.html, so /sitemap.xml must be a
 * real file in dist/: a file that exists is always served before that rewrite.
 *
 * Products and collections come from the live public API and go through the same rules as the storefront,
 * so a draft, archived or unbuyable product and a disabled collection are never listed.
 */
import { HELP_PAGES } from '../data/content.js'
import { setAttributes } from '../lib/attributes.js'
import { buildCatalog } from '../lib/variants.js'

/** The canonical production origin: https, no www, punycode (flōnea.com). public/robots.txt uses it too. */
export const SITE_ORIGIN = 'https://xn--flnea-h9a.com'

/**
 * Public pages that don't come from the catalog. An allow-list on purpose: a new route is only submitted
 * to search engines when someone adds it here. Left out: /admin, /account, sign-in pages, /cart,
 * /checkout, /wishlist, /products/:slug/customize (a tool) and /bedding-sets (a redirect).
 */
export const STATIC_PATHS = ['/', '/shop', '/bedding-sets/builder', '/about', ...Object.keys(HELP_PAGES).map((topic) => `/help/${topic}`)]

/** Storefront payload → [{ path, lastmod? }] for the collections and products a visitor can open. */
export function catalogEntries(payload) {
  if (!Array.isArray(payload?.products) || !Array.isArray(payload?.collections)) throw new Error('unexpected storefront response')
  if (payload.attributes) setAttributes(payload.attributes)
  const products = buildCatalog(payload.products).filter((p) => p.isPurchasable && p.slug)
  const visible = new Set(products.map((p) => p.id))
  const collections = payload.collections.filter((c) => c.id && c.enabled !== false && (c.productIds ?? []).some((id) => visible.has(id)))
  return [
    ...collections.map((c) => ({ path: `/collections/${encodeURIComponent(c.id)}` })),
    ...products.map((p) => ({ path: `/products/${encodeURIComponent(p.slug)}`, lastmod: p.updatedAt })),
  ]
}

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/** Entries → sitemap XML. Each URL appears once; `lastmod` is written only when the date is real. */
export function renderSitemap(entries, origin = SITE_ORIGIN) {
  const urls = new Map()
  for (const { path, lastmod } of entries) if (!urls.has(path)) urls.set(path, lastmod)
  const rows = [...urls].map(([path, lastmod]) => {
    const date = lastmod && !Number.isNaN(Date.parse(lastmod)) ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ''
    return `  <url><loc>${escapeXml(origin + path)}</loc>${date}</url>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join('\n')}\n</urlset>\n`
}

/**
 * The complete sitemap. The API may be asleep (free plan), so it gets several patient attempts. If it
 * still doesn't answer, the static pages are listed alone and `warn` says so: an API outage must not
 * block a deploy, and guessing product URLs could submit pages that don't exist.
 */
export async function createSitemap({ api, warn = () => {}, fetchImpl = fetch, attempts = 3, timeoutMs = 60_000, retryDelayMs = 5_000 }) {
  const pages = STATIC_PATHS.map((path) => ({ path }))
  if (!api) {
    warn('VITE_API_URL is not set, so sitemap.xml lists the static pages only (no products or collections).')
    return renderSitemap(pages)
  }
  let problem
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetchImpl(`${api.replace(/\/+$/, '')}/api/storefront`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return renderSitemap([...pages, ...catalogEntries(await res.json())])
    } catch (error) {
      problem = error.message
      if (i < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    }
  }
  warn(`The catalog could not be loaded (${problem}), so sitemap.xml lists the static pages only. Redeploy when the API is up.`)
  return renderSitemap(pages)
}
