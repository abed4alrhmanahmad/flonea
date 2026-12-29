/**
 * What search engines are told about an address: its one canonical URL and its description, or noindex.
 * HeadTags.jsx puts the answer in <head>. Page titles stay with the pages (hooks/useDocumentTitle.js).
 *
 * PAGES is an allow-list: only these addresses can be indexed. Everything else gets noindex: admin,
 * account, sign-in, cart, checkout, wishlist, the customization tool and addresses that don't exist.
 * robots.txt must not block those pages, because a search engine has to open a page to see its noindex.
 *
 * Descriptions reuse text the page already shows (Admin copy, product names, help topics). Where there
 * is no such text there is no description, and the search engine picks its own excerpt.
 */
import { matchRoutes } from 'react-router-dom'
import { SHOP_INTRO } from '../data/catalog.js'
import { HELP_PAGES } from '../data/content.js'
import { BUILDER_INTRO, SET_MODE_PARAM } from '../data/setBuilder.js'
import { FILTER_KEYS, pageOf } from '../lib/filters.js'
import { SITE_ORIGIN } from './sitemap.js'

/** Same text as in index.html, which is all that clients without JavaScript see. */
export const HOME_DESCRIPTION =
  'FLONEA — skin-friendly duvet covers, pillows and bedding sets in carefully selected natural materials. Comfort your skin. Elevate your sleep.'

/** About as much of a description as search results show. */
const MAX_LENGTH = 160

const NOINDEX = { noindex: true, canonical: null, description: null }

/**
 * Until the API has answered, the page is drawn from the catalog bundled with the site, which doesn't
 * know newer products. "Not found" is only a guess then, and also when the answer was empty, damaged or old
 * (status.complete in store/store.js). A noindex could drop a real product from search results, so nothing
 * is claimed.
 */
const NOT_SURE_YET = { noindex: false, canonical: null, description: null }

const missing = (status) => (status.complete ? NOINDEX : NOT_SURE_YET)
const indexed = (path, description) => ({ noindex: false, canonical: SITE_ORIGIN + path, description: description || null })

/** The start of a longer text, cut between words. */
function excerpt(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= MAX_LENGTH) return clean
  const cut = clean.slice(0, clean.lastIndexOf(' ', MAX_LENGTH - 1))
  return /[.!?]$/.test(cut) ? cut : `${cut.replace(/[\s,;:–—-]+$/, '')}…`
}

/** A page's intro followed by as many of the things on it as fit: "Soft layers. Linen Set · Hotel Set". */
function withList(intro, items) {
  const lead = excerpt(intro).replace(/[^.!?…]$/, '$&.')
  let text = lead
  for (const item of items) {
    const longer = text === lead ? `${lead} ${item}` : `${text} · ${item}`
    if (longer.length > MAX_LENGTH) break
    text = longer
  }
  return text.trim()
}

/** Parameters that show the same listing filtered, sorted, searched or in Build a Set mode. */
const VARIATIONS = [...FILTER_KEYS, 'q', 'sort', SET_MODE_PARAM]

/**
 * /shop or a collection. Variations name the plain listing as canonical. Page 2 and up show other
 * products, so each is its own page. Any other parameter (utm_source, gclid…) is ignored.
 */
function listing(path, intro, products, query) {
  const varied = VARIATIONS.some((key) => query.has(key))
  const { page, pageCount } = pageOf(products.length, varied ? null : query.get('page'))
  if (page > 1) return indexed(`${path}?page=${page}`, withList(intro, [`Page ${page} of ${pageCount}`]))
  return indexed(path, withList(intro, products.map((p) => p.name)))
}

function collection(id, { catalog, status }, query) {
  const found = catalog.collectionsById[id]
  if (!found || found.enabled === false) return missing(status)
  return listing(`/collections/${encodeURIComponent(found.id)}`, found.subtitle || found.title, found.products, query)
}

function product(slug, { catalog, status }) {
  const found = catalog.bySlug[slug]
  // Listed but with nothing to buy: the answer may have lost its options, so this isn't certain either.
  if (!found) return catalog.all.some((p) => p.slug === slug) ? NOT_SURE_YET : missing(status)
  return indexed(`/products/${encodeURIComponent(found.slug)}`, excerpt(found.description) || excerpt(found.tagline))
}

function help(topic) {
  const page = HELP_PAGES[topic]
  return page ? indexed(`/help/${topic}`, withList(page.intro, page.sections.map(([title]) => title))) : NOINDEX
}

const PAGES = [
  { path: '/', meta: () => indexed('/', HOME_DESCRIPTION) },
  { path: '/shop', meta: (_, store, query) => listing('/shop', SHOP_INTRO, store.catalog.products, query) },
  { path: '/collections/:id', meta: ({ id }, store, query) => collection(id, store, query) },
  { path: '/bedding-sets', meta: (_, store, query) => collection('bedding-sets', store, query) }, // redirects there
  { path: '/bedding-sets/builder', meta: () => indexed('/bedding-sets/builder', BUILDER_INTRO) },
  { path: '/products/:slug', meta: ({ slug }, store) => product(slug, store) },
  { path: '/about', meta: (_, store) => indexed('/about', excerpt(store.data.content.about.introParagraphs.find((p) => p.trim()))) },
  { path: '/help/:topic', meta: ({ topic }) => help(topic) },
]

/** { noindex, canonical, description } for an address, from the store snapshot (store/store.js). */
export function pageMeta({ pathname, search = '' }, store) {
  const match = matchRoutes(PAGES, pathname)?.at(-1)
  return match ? match.route.meta(match.params, store, new URLSearchParams(search)) : NOINDEX
}
