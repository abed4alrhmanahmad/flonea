import { afterEach, describe, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getImage } from '../data/images.js'
import { storefrontApi } from './api.js'
import { earlyStart } from '../boot/earlyStart.js'
import { createSeedData } from '../store/seed.js'
import { setAttributes } from './attributes.js'
import { buildCatalog, getDefaultSelection, getProductImageKeys } from './variants.js'

const src = (file) => fs.readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8')
const { mainImage, sizes } = earlyStart(null, { base: '/', api: '' })
const clone = (v) => JSON.parse(JSON.stringify(v))

describe('early start (inlined into index.html)', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('the preload sizes are the ones the pages render (same file chosen, never a second download)', () => {
    const oneLine = (text) => text.replace(/\s+/g, ' ')
    expect(oneLine(src('pages/HomePage.jsx'))).toContain(`sizes="${sizes.hero}" priority={i === 0} className="hero__img"`)
    expect(src('pages/HomePage.jsx')).toContain(`sizes="${sizes.category}" priority={!heroShown && i < 3}`)
    expect(src('pages/ShopPage.jsx')).toContain(`<Img name={collection.image} alt="" sizes="${sizes.listing}" priority`)
    expect(src('components/product/ProductGallery.jsx')).toContain(`sizes="${sizes.gallery}"`)
    expect(src('pages/ShopPage.jsx')).toContain("image: 'heroRoom'")
    expect(src('../index.html')).toContain('<!-- flonea:early-start -->')
  })

  test('homepage: the shown hero slide, or the first category card when there is no hero', () => {
    const data = createSeedData()
    const first = data.content.home.hero.slides.find((s) => s.enabled)
    expect(mainImage(data, '/')).toEqual({ href: `/images/${first.image}-lg.webp`, srcset: getImage(first.image).srcSet, sizes: sizes.hero })
    const noHero = clone(data)
    noHero.content.home.hero.enabled = false
    const card = noHero.content.home.categories.cards.find((c) => c.enabled && noHero.collections.find((x) => x.id === c.collectionId)?.enabled)
    const cardImage = card.image || noHero.collections.find((x) => x.id === card.collectionId).image
    expect(mainImage(noHero, '/').srcset).toBe(getImage(cardImage).srcSet)
    expect(mainImage(noHero, '/').sizes).toBe(sizes.category)
    noHero.content.home.categories.enabled = false
    expect(mainImage(noHero, '/')).toBe(null)
  })

  test('shop and collection pages: the listing photo; unknown or switched-off collections: nothing', () => {
    const data = createSeedData()
    expect(mainImage(data, '/shop').srcset).toBe(getImage('heroRoom').srcSet)
    expect(mainImage(null, '/shop').srcset).toBe(getImage('heroRoom').srcSet) // known before any data
    expect(mainImage(null, '/collections/pillows')).toBe(null)
    const pillows = data.collections.find((c) => c.id === 'pillows')
    expect(mainImage(data, '/collections/pillows').srcset).toBe(getImage(pillows.image).srcSet)
    expect(mainImage(data, '/collections/nope')).toBe(null)
    const off = clone(data)
    off.collections.find((c) => c.id === 'pillows').enabled = false
    expect(mainImage(off, '/collections/pillows')).toBe(null)
  })

  test('product pages: the first photo the gallery shows — only when it does not depend on the colour', () => {
    const data = createSeedData()
    setAttributes(data.attributes)
    const catalog = buildCatalog(data.products)
    let checked = 0
    for (const raw of data.products) {
      const product = catalog.find((p) => p.id === raw.id)
      const chosen = mainImage(data, `/products/${raw.slug}`)
      const hasColorPhotos = Object.values(raw.colorImages ?? {}).some((list) => list.length)
      if (hasColorPhotos) {
        expect(chosen).toBe(null)
        continue
      }
      const shown = getProductImageKeys(product, getDefaultSelection(product, {})?.color)[0]
      expect(chosen.srcset).toBe(getImage(shown).srcSet)
      expect(chosen.sizes).toBe(sizes.gallery)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
    expect(mainImage(data, '/products/does-not-exist')).toBe(null)
    expect(mainImage(data, '/cart')).toBe(null)
  })

  test('the storefront request from index.html is used once; failures fall back to a normal request', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ from: 'normal request' }) }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('window', { __FLONEA_STOREFRONT__: Promise.resolve({ from: 'early request' }) })
    expect(await storefrontApi.load()).toEqual({ from: 'early request' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await storefrontApi.load()).toEqual({ from: 'normal request' })

    window.__FLONEA_STOREFRONT__ = Promise.reject(new Error('HTTP 503'))
    expect(await storefrontApi.load()).toEqual({ from: 'normal request' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('in the browser it starts one storefront request, preloads the main image, and skips the Admin', async () => {
    const appended = []
    const win = (pathname) => ({
      location: { pathname, search: '' },
      localStorage: { getItem: () => null },
      document: { head: { appendChild: (el) => appended.push(el) }, createElement: () => ({ setAttribute(k, v) { this[k] = v } }) },
      fetch: vi.fn(async () => ({ ok: true, json: async () => createSeedData() })),
    })
    const shop = win('/shop')
    earlyStart(shop, { base: '/', api: '' })
    expect(shop.fetch).toHaveBeenCalledWith('/api/storefront', { headers: { Accept: 'application/json' } })
    await shop.__FLONEA_STOREFRONT__
    await new Promise((r) => setTimeout(r, 0))
    expect(appended).toHaveLength(1)
    expect(appended[0].imagesrcset).toBe(getImage('heroRoom').srcSet)
    const admin = win('/admin/products')
    earlyStart(admin, { base: '/', api: '' })
    expect(admin.fetch).not.toHaveBeenCalled()
    expect(admin.__FLONEA_STOREFRONT__).toBeUndefined()
  })

  test('images uploaded in the Admin: srcset from their optimized copies; other URLs unchanged; preload matches', () => {
    const folder = 'https://p.supabase.co/storage/v1/object/public/site-images/uploads/2026/11/3f2b8c1e-4d5a-4e6f-8a9b-0c1d2e3f4a5b/'
    const big = `${folder}1600w.webp`
    expect(getImage(big).srcSet).toBe([360, 540, 700, 1100, 1600].map((w) => `${folder}${w}w.webp ${w}w`).join(', '))
    expect(getImage(`${folder}900w.webp`).srcSet).toBe([360, 540, 700, 900].map((w) => `${folder}${w}w.webp ${w}w`).join(', '))
    expect(getImage(`${folder}original.jpg`).srcSet).toBeUndefined()
    expect(getImage('https://example.com/photo.jpg').srcSet).toBeUndefined()
    const data = createSeedData()
    data.collections.find((c) => c.id === 'pillows').image = big
    const pre = mainImage(data, '/collections/pillows')
    expect(pre).toEqual({ href: big, srcset: getImage(big).srcSet, sizes: sizes.listing })
  })
})

