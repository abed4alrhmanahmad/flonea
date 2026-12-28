import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createSeedData } from '../store/seed.js'
import { SITE_ORIGIN, STATIC_PATHS, catalogEntries, createSitemap, renderSitemap } from './sitemap.js'

const locs = (xml) => [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])
const paths = (payload) => catalogEntries(payload).map((e) => e.path)
const ok = (body) => ({ ok: true, json: async () => body })

describe('sitemap', () => {
  it('lists static pages, collections and products once each, on the canonical origin', async () => {
    const seed = createSeedData()
    const fetchImpl = vi.fn(async () => ok(seed))
    const urls = locs(await createSitemap({ api: 'https://api.test/', fetchImpl }))
    expect(fetchImpl.mock.calls[0][0]).toBe('https://api.test/api/storefront')
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls.every((u) => u.startsWith(`${SITE_ORIGIN}/`) && !/[?#]/.test(u))).toBe(true)
    for (const p of STATIC_PATHS) expect(urls).toContain(SITE_ORIGIN + p)
    expect(urls).toContain(`${SITE_ORIGIN}/collections/pillows`)
    expect(urls).toContain(`${SITE_ORIGIN}/products/${seed.products[0].slug}`)
  })

  it('never lists private, transactional or redirecting routes', async () => {
    const urls = locs(await createSitemap({ api: 'https://api.test', fetchImpl: async () => ok(createSeedData()) }))
    const barred = /^\/(admin|account|login|register|forgot-password|reset-password|cart|checkout|wishlist)(\/|$)|\/customize$|^\/bedding-sets$/
    expect(urls.map((u) => new URL(u).pathname).filter((p) => barred.test(p))).toEqual([])
  })

  it('leaves out products and collections a visitor cannot open', () => {
    const seed = createSeedData()
    const [hidden] = seed.products
    hidden.status = 'draft'
    seed.collections.find((c) => c.id === 'pillows').enabled = false
    seed.collections.find((c) => c.id === 'bedding-sets').productIds = []
    const list = paths(seed)
    expect(list).not.toContain(`/products/${hidden.slug}`)
    expect(list).not.toContain('/collections/pillows')
    expect(list).not.toContain('/collections/bedding-sets')
    expect(list).toContain('/collections/duvet-covers')
  })

  it('escapes XML, drops duplicates and writes only real dates', () => {
    const xml = renderSitemap([{ path: '/a&b', lastmod: '2026-12-08T17:40:12.340Z' }, { path: '/a&b' }, { path: '/c', lastmod: 'soon' }, { path: '/d', lastmod: null }])
    expect(locs(xml)).toEqual(['/a&amp;b', '/c', '/d'].map((p) => SITE_ORIGIN + p))
    expect(xml.match(/<lastmod>/g)).toHaveLength(1)
  })

  it('retries, then falls back to the static pages with a warning', async () => {
    const warn = vi.fn()
    const down = vi.fn(async () => ({ ok: false, status: 503 }))
    const xml = await createSitemap({ api: 'https://api.test', fetchImpl: down, warn, retryDelayMs: 0 })
    expect(down).toHaveBeenCalledTimes(3)
    expect(locs(xml)).toEqual(STATIC_PATHS.map((p) => SITE_ORIGIN + p))
    expect(warn).toHaveBeenCalledOnce()

    const waking = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(ok(createSeedData()))
    expect(locs(await createSitemap({ api: 'https://api.test', fetchImpl: waking, retryDelayMs: 0 })).length).toBeGreaterThan(STATIC_PATHS.length)
  })

  it('robots.txt points to the sitemap on the same origin', () => {
    const robots = readFileSync(new URL('../../public/robots.txt', import.meta.url), 'utf8')
    expect(robots).toMatch(new RegExp(`^Sitemap: ${SITE_ORIGIN}/sitemap\\.xml$`, 'm'))
  })
})
