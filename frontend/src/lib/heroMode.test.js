import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { DEFAULT_CONTENT } from '../data/content.js'
import { sanitizeContent } from '../store/schema.js'
import { validateContent } from '../admin/pages/content/contentValidation.js'
import { heroDisplayMode, isHeroVideoUrl } from './heroMode.js'

const VIDEO = 'https://abcdefgh.supabase.co/storage/v1/object/public/site-videos/uploads/2026/12/0b6a1c1e-7d39-4f7e-9c4a-2d1f5e8a9b10/video.mp4'
const clone = (v) => JSON.parse(JSON.stringify(v))
const withHero = (hero) => ({ ...clone(DEFAULT_CONTENT), home: { ...clone(DEFAULT_CONTENT.home), hero: { ...clone(DEFAULT_CONTENT.home.hero), ...hero } } })

describe('hero display mode', () => {
  it('accepts only Admin-uploaded video addresses', () => {
    expect(isHeroVideoUrl(VIDEO)).toBe(true)
    expect(isHeroVideoUrl('/videos/hero-video.mp4')).toBe(false)
    expect(isHeroVideoUrl('https://evil.example/video.mp4')).toBe(false)
    expect(isHeroVideoUrl(VIDEO.replace('site-videos', 'site-images'))).toBe(false)
    expect(isHeroVideoUrl('http' + VIDEO.slice(5))).toBe(false)
    expect(isHeroVideoUrl(undefined)).toBe(false)
  })

  it('shows the video only when chosen and usable; anything else is the slideshow', () => {
    expect(heroDisplayMode({ mode: 'video', video: { src: VIDEO } })).toBe('video')
    expect(heroDisplayMode({ mode: 'video', video: { src: '' } })).toBe('slideshow')
    expect(heroDisplayMode({ mode: 'video', video: { src: 'https://evil.example/v.mp4' } })).toBe('slideshow')
    expect(heroDisplayMode({ mode: 'slideshow', video: { src: VIDEO } })).toBe('slideshow')
    expect(heroDisplayMode({ mode: 'carousel' })).toBe('slideshow')
    expect(heroDisplayMode(undefined)).toBe('slideshow')
  })

  it('existing content without the new fields keeps the slideshow and all slides', () => {
    const old = clone(DEFAULT_CONTENT)
    delete old.home.hero.mode
    delete old.home.hero.video
    const out = sanitizeContent(old, DEFAULT_CONTENT)
    expect(out.home.hero.mode).toBe('slideshow')
    expect(out.home.hero.video.src).toBe('')
    expect(out.home.hero.slides).toEqual(DEFAULT_CONTENT.home.hero.slides)
  })

  it('keeps a saved video and mode, and drops unusable ones', () => {
    const saved = sanitizeContent(withHero({ mode: 'video', video: { src: VIDEO, name: 'hero.mp4', type: 'video/mp4', bytes: 1000, sha256: 'a'.repeat(64), uploadedAt: '2026-12-21T10:00:00.000Z' } }), DEFAULT_CONTENT)
    expect(saved.home.hero.mode).toBe('video')
    expect(saved.home.hero.video.src).toBe(VIDEO)
    expect(saved.home.hero.video.name).toBe('hero.mp4')

    const foreign = sanitizeContent(withHero({ mode: 'video', video: { src: 'https://evil.example/v.mp4' } }), DEFAULT_CONTENT)
    expect(foreign.home.hero.video.src).toBe('')
    expect(heroDisplayMode(foreign.home.hero)).toBe('slideshow')

    const badMode = sanitizeContent(withHero({ mode: 'both' }), DEFAULT_CONTENT)
    expect(badMode.home.hero.mode).toBe('slideshow')
  })

  it('switching mode leaves the other mode’s content untouched', () => {
    const video = { src: VIDEO, name: 'a.mp4', type: 'video/mp4', bytes: 10, sha256: '', uploadedAt: '' }
    const asSlideshow = sanitizeContent(withHero({ mode: 'slideshow', video }), DEFAULT_CONTENT)
    expect(asSlideshow.home.hero.video.src).toBe(VIDEO)
    expect(asSlideshow.home.hero.slides).toHaveLength(DEFAULT_CONTENT.home.hero.slides.length)
  })

  it('Admin validation asks for a video before saving Video Hero', () => {
    expect(validateContent(withHero({ mode: 'video' }))['hero.video']).toBeTruthy()
    expect(validateContent(withHero({ mode: 'video', video: { src: VIDEO } }))['hero.video']).toBeUndefined()
    expect(validateContent(withHero({ mode: 'slideshow' }))['hero.video']).toBeUndefined()
  })

  it('the homepage has no hard-coded video and renders one mode only', () => {
    const page = readFileSync(new URL('../pages/HomePage.jsx', import.meta.url), 'utf8')
    expect(page).not.toMatch(/\/videos\/hero-video\.mp4/)
    expect(page).toMatch(/heroDisplayMode\(home\.hero\)/)
    expect(page).toMatch(/videoSrc \? allSlides\.slice\(0, 1\) : allSlides/)
  })
})
