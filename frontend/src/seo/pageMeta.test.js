import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { storefrontApi } from '../lib/api.js'
import { getDefaultSelection } from '../lib/variants.js'
import { getSnapshot, loadStorefront, resetStoreForTests } from '../store/store.js'
import { HOME_DESCRIPTION, pageMeta } from './pageMeta.js'
import { SITE_ORIGIN, STATIC_PATHS, catalogEntries } from './sitemap.js'

const file = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

/** The bundled catalog, on screen while the API hasn't answered, and the same catalog once it is live. */
const bundled = getSnapshot()
const live = { ...bundled, status: { ...bundled.status, ready: true, complete: true } }

const meta = (address, store = live) => {
  const { pathname, search } = new URL(address, SITE_ORIGIN)
  return pageMeta({ pathname, search }, store)
}

describe('page metadata', () => {
  it('names every sitemap address as its own canonical, each with its own description', () => {
    const paths = [...STATIC_PATHS, ...catalogEntries(live.data).map((e) => e.path)]
    const found = paths.map((path) => meta(path))
    expect(found.map((m) => m.canonical)).toEqual(paths.map((path) => SITE_ORIGIN + path))
    expect(found.filter((m) => m.noindex)).toEqual([])
    expect(new Set(found.map((m) => m.description)).size).toBe(paths.length)
    for (const { canonical, description } of found) {
      expect(description?.length, canonical).toBeGreaterThan(30)
      expect(description.length, canonical).toBeLessThanOrEqual(160)
    }
  })

  // A route that is missing here would quietly get noindex: add it to PAGES in pageMeta.js if it is public.
  it('has a decision for every route in App.jsx', () => {
    const app = file('src/App.jsx')
    const [, account] = /<Route path="account" element=\{<AccountLayout \/>\}>([\s\S]*?)<\/Route>/.exec(app)
    const routes = (source, base) => [...source.matchAll(/ path="([^"]+)"/g)].map((m) => `${base}/${m[1]}`)
    const all = ['/', ...routes(app.replace(account, ''), ''), ...routes(account, '/account')]
    const example = { ':collectionId': 'pillows', ':slug': 'cloud-pillow', ':topic': 'care', ':orderId': '1', '*': 'anything' }
    const decision = (route) => {
      const { noindex, canonical } = meta(route.replace(/:\w+|\*/g, (part) => example[part]))
      expect(Boolean(canonical), route).toBe(!noindex)
      return noindex ? 'noindex' : 'index'
    }
    expect(Object.fromEntries(all.map((route) => [route, decision(route)]))).toEqual({
      '/': 'index',
      '/shop': 'index',
      '/collections/:collectionId': 'index',
      '/products/:slug': 'index',
      '/bedding-sets': 'index', // redirects to the collection
      '/bedding-sets/builder': 'index',
      '/about': 'index',
      '/help/:topic': 'index',
      '/products/:slug/customize': 'noindex',
      '/cart': 'noindex',
      '/checkout': 'noindex',
      '/wishlist': 'noindex',
      '/login': 'noindex',
      '/register': 'noindex',
      '/forgot-password': 'noindex',
      '/reset-password': 'noindex',
      '/account': 'noindex',
      '/account/orders': 'noindex',
      '/account/orders/:orderId': 'noindex',
      '/account/settings': 'noindex',
      '/admin/*': 'noindex',
      '/*': 'noindex',
    })
  })

  it.each([
    ['/?utm_source=newsletter', '/'],
    ['/shop/', '/shop'],
    ['/SHOP', '/shop'],
    ['/shop?sort=newest', '/shop'],
    ['/shop?q=linen', '/shop'],
    ['/shop?color=sage,white&page=2', '/shop'],
    ['/collections/pillows/?mode=set', '/collections/pillows'],
    ['/bedding-sets', '/collections/bedding-sets'],
    ['/products/cloud-pillow?color=white', '/products/cloud-pillow'],
    ['/Products/cloud-pillow/', '/products/cloud-pillow'],
    // Page 2 lists other products, so it is a page of its own. The bundled shop has two pages.
    ['/shop?page=2', '/shop?page=2'],
    ['/shop?page=2&gclid=abc', '/shop?page=2'],
    ['/shop?page=99', '/shop?page=2'],
    ['/shop?page=1', '/shop'],
    ['/shop?page=abc', '/shop'],
  ])('%s is indexed as %s', (address, canonical) => {
    expect(meta(address)).toMatchObject({ noindex: false, canonical: SITE_ORIGIN + canonical })
  })

  it('only says noindex for a missing product or collection once the live catalog has loaded', () => {
    for (const address of ['/products/new-arrival', '/collections/new-arrival']) {
      expect(meta(address, bundled), address).toEqual({ noindex: false, canonical: null, description: null })
      expect(meta(address, live), address).toEqual({ noindex: true, canonical: null, description: null })
    }
    const pillows = { ...live.catalog.collectionsById.pillows, enabled: false }
    expect(meta('/collections/pillows', { ...live, catalog: { ...live.catalog, collectionsById: { pillows } } }).noindex).toBe(true)
    // Addresses that don't depend on the catalog are certain from the start.
    for (const address of ['/no-such-page', '/help/no-such-topic', '/cart']) expect(meta(address, bundled).noindex, address).toBe(true)
  })

  describe('after an answer from the API', () => {
    // The live catalog has a product (in no collection) and a collection that the bundled one doesn't know.
    const old = bundled.data
    const products = [...old.products, { ...old.products[0], id: 'new-arrival', slug: 'new-arrival', name: 'New Arrival' }]
    const collections = [...old.collections, { ...old.collections[0], id: 'new-arrivals', title: 'New Arrivals' }]
    const answer = { ...old, products, collections, generatedAt: new Date().toISOString() }
    const validPages = catalogEntries(answer).map((e) => e.path)

    const noindexed = async (changes, paths) => {
      resetStoreForTests()
      vi.spyOn(storefrontApi, 'load').mockResolvedValue({ ...answer, ...changes })
      await loadStorefront()
      expect(getSnapshot().status.ready).toBe(true)
      return paths.filter((path) => meta(path, getSnapshot()).noindex)
    }

    it('says noindex only for what a complete answer does not contain', async () => {
      const unknown = ['/products/no-such-product', '/collections/no-such-collection']
      expect(await noindexed({}, [...validPages, ...unknown])).toEqual(unknown)
    })

    it.each([
      // Collections then lose their product links too: visitors may only read links to products they can see.
      ['has no products', { products: [], collections: collections.map((c) => ({ ...c, productIds: [] })) }],
      ['has no product list', { products: undefined }],
      ['leaves out a product of a collection', { products: products.slice(1) }],
      ['has an unreadable product', { products: [...old.products, { id: 'new-arrival' }] }],
      ['has products without their options', { products: products.map((p) => ({ ...p, sizes: [] })) }],
      ['has no collections', { collections: [] }],
      ['has no collection list', { collections: undefined }],
      ['has an unreadable collection', { collections: [...old.collections, { ...collections.at(-1), id: 7 }] }],
      ['reports every collection as hidden', { collections: collections.map((c) => ({ ...c, enabled: false })) }],
      ['is an old copy', { products: old.products, collections: old.collections, generatedAt: new Date(Date.now() - 86_400_000).toISOString() }],
      ['has no date', { products: old.products, collections: old.collections, generatedAt: undefined }],
    ])('never says noindex for a valid page when the answer %s', async (_, changes) => {
      expect(await noindexed(changes, validPages)).toEqual([])
    })
  })

  it('describes a product in its own words, or not at all', () => {
    const product = live.catalog.bySlug['cloud-pillow']
    const descriptionOf = (changes) =>
      meta('/products/cloud-pillow', { ...live, catalog: { ...live.catalog, bySlug: { 'cloud-pillow': { ...product, ...changes } } } }).description
    expect(descriptionOf({ description: ' Soft \n cotton. ' })).toBe('Soft cotton.')
    expect(descriptionOf({ description: '' })).toBe(product.tagline)
    expect(descriptionOf({ description: '', tagline: '' })).toBeNull()
    // Long text is cut between words, or after a sentence when one happens to end there.
    const long = descriptionOf({ description: 'linen, '.repeat(40) })
    expect(long).toMatch(/^(linen, )+linen…$/)
    expect(long.length).toBeLessThanOrEqual(160)
    expect(descriptionOf({ description: `${'soft '.repeat(30)}cotton. More words.` })).toMatch(/soft cotton\.$/)
  })

  // Why product cards may link to the plain address (ProductCard.jsx).
  it('opens a product on the same options with or without its default colour in the address', () => {
    for (const p of live.catalog.products) {
      const plain = getDefaultSelection(p, { color: null })
      expect(getDefaultSelection(p, { color: plain.color }), p.slug).toEqual(plain)
    }
  })

  it('robots.txt lets search engines open every page, or they could not see noindex', () => {
    expect(file('public/robots.txt')).not.toMatch(/^\s*disallow:\s*\S/im)
  })

  it('index.html has no canonical or robots tag, which would apply to every page', () => {
    const html = file('index.html')
    expect(html).not.toMatch(/rel="canonical"|name="robots"/)
    expect(html).toContain(`content="${HOME_DESCRIPTION}"`)
  })
})
