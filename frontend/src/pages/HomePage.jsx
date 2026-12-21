import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronLeft, ChevronRight, Feather, Heart, Leaf, Moon, Quote, Sparkles, Sun, WashingMachine, Wind } from 'lucide-react'
import Img from '../components/ui/Img.jsx'
import ProductGrid from '../components/product/ProductGrid.jsx'
import NewsletterForm from '../components/ui/NewsletterForm.jsx'
import Rating from '../components/ui/Rating.jsx'
import { useCatalog, useContent } from '../store/hooks.js'
import { safePath } from '../lib/links.js'
import { orderedByFlag } from '../lib/merchandising.js'
import { heroDisplayMode } from '../lib/heroMode.js'
import { useDocumentTitle } from '../hooks/useDocumentTitle.js'
import { useFirstViewDone } from '../lib/firstView.js'
import '../styles/home.css'

const BENEFIT_ICONS = { Leaf, Wind, Feather, WashingMachine, Sparkles, Heart, Moon, Sun }

// Hero display mode (Admin → Content → Hero, lib/heroMode.js). In Video Hero mode the first shown slide's
// words and buttons sit over a short looping film uploaded in the Admin; its photograph stays underneath
// as the poster and fallback: it shows when the film can't play (load or decoding error, autoplay
// refused), when the visitor asked for reduced motion, or while the film is still loading after
// HERO_VIDEO_WAIT_MS. In Image Slideshow mode no video element exists at all.
const HERO_VIDEO_WAIT_MS = 2500

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

function HeroVideo({ src, active, onPlaying, onFail }) {
  const ref = useRef(null)
  useEffect(() => {
    const video = ref.current
    if (!video) return
    if (!active) {
      video.pause()
      return
    }
    // React sets `muted` only as a property; some mobile browsers look for the attribute before they
    // allow autoplay, and `defaultMuted` is what sets it.
    video.defaultMuted = true
    video.muted = true
    video.play()?.catch((err) => {
      if (err?.name !== 'AbortError') onFail() // AbortError = interrupted by pause(), not a failure
    })
  }, [active, onFail])
  return (
    <video
      ref={ref}
      className="hero__video"
      src={src}
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      aria-hidden="true"
      onPlaying={onPlaying}
      onError={onFail}
    />
  )
}

/**
 * `videoSrc` set = Video Hero: one slide (the first shown one) over the film, no arrows, dots or slide
 * changes. Not set = Image Slideshow: every shown slide, and no video element. HomePage remounts this
 * component when the mode or the video changes, so the two can never be on screen together.
 */
function Hero({ slides: allSlides, videoSrc = null }) {
  const slides = videoSrc ? allSlides.slice(0, 1) : allSlides
  const [index, setIndex] = useState(0)
  // 'pending' (film loading, photo hidden) → 'ready' (film playing); 'slow' = still loading, photo shown
  // meanwhile; 'off' = photo only (also: no film in this mode).
  const [video, setVideo] = useState(() => (!videoSrc || prefersReducedMotion() ? 'off' : 'pending'))
  const videoPlaying = useCallback(() => setVideo('ready'), [])
  const videoFailed = useCallback(() => setVideo('off'), [])
  useEffect(() => {
    if (video !== 'pending') return
    const t = setTimeout(() => setVideo((v) => (v === 'pending' ? 'slow' : v)), HERO_VIDEO_WAIT_MS)
    return () => clearTimeout(t)
  }, [video])
  // The other slides' photos load once the first one is on screen and the first view is done (or as soon
  // as a visitor moves to them), so they don't compete with the main image. Shown slides keep theirs.
  const [firstLoaded, setFirstLoaded] = useState(false)
  const [seen, setSeen] = useState(() => new Set([0]))
  const firstViewDone = useFirstViewDone()
  const allImages = firstLoaded && firstViewDone
  const current = index % slides.length
  const go = (i) => {
    const next = (i + slides.length) % slides.length
    setSeen((s) => (s.has(next) ? s : new Set(s).add(next)))
    setIndex(next)
  }
  return (
    <section className={`hero ${videoSrc ? 'hero--video' : ''}`} aria-roledescription={videoSrc ? undefined : 'carousel'} aria-label="Featured">
      {slides.map((slide, i) => (
        <div
          key={slide.id}
          className={`hero__slide ${i === current ? 'is-active' : ''}`}
          role={videoSrc ? undefined : 'group'}
          aria-roledescription={videoSrc ? undefined : 'slide'}
          aria-label={videoSrc ? undefined : `${i + 1} of ${slides.length}`}
          aria-hidden={i !== current}
          inert={i !== current ? true : undefined}
          data-video={videoSrc && i === 0 ? video : undefined}
        >
          {(allImages || seen.has(i) || i === current) && (
            <Img
              name={slide.image}
              alt=""
              sizes="100vw"
              priority={i === 0}
              className="hero__img"
              onLoad={i === 0 ? () => setFirstLoaded(true) : undefined}
              onError={i === 0 ? () => setFirstLoaded(true) : undefined}
            />
          )}
          {videoSrc && i === 0 && video !== 'off' && <HeroVideo src={videoSrc} active={i === current} onPlaying={videoPlaying} onFail={videoFailed} />}
          <div className="hero__overlay" />
          <div className="container hero__content">
            {slide.eyebrow && <p className="eyebrow eyebrow--light">{slide.eyebrow}</p>}
            {/* Each line of the heading is its own span, so the lines can arrive one after the other. */}
            {i === 0 ? (
              <h1 className="hero__title">
                <span className="hero__title-line">{slide.title1}</span> <br />
                <span className="hero__title-line hero__title-accent">{slide.title2}</span>
              </h1>
            ) : (
              <h2 className="hero__title">
                <span className="hero__title-line">{slide.title1}</span> <br />
                <span className="hero__title-line hero__title-accent">{slide.title2}</span>
              </h2>
            )}
            {slide.text && <p className="hero__text">{slide.text}</p>}
            <div className="hero__ctas">
              {slide.primaryLabel && (
                <Link to={safePath(slide.primaryTo)} className="btn">
                  {slide.primaryLabel}
                </Link>
              )}
              {slide.secondaryLabel && (
                <Link to={safePath(slide.secondaryTo)} className="btn btn--ghost-light">
                  {slide.secondaryLabel}
                </Link>
              )}
            </div>
          </div>
        </div>
      ))}
      {slides.length > 1 && (
        <div className="hero__controls">
          <button type="button" className="hero__arrow" onClick={() => go(current - 1)} aria-label="Previous slide">
            <ChevronLeft size={18} />
          </button>
          <div className="hero__dots">
            {slides.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={`hero__dot ${i === current ? 'is-active' : ''}`}
                aria-label={`Show slide ${i + 1}`}
                aria-current={i === current}
                onClick={() => go(i)}
              />
            ))}
          </div>
          <button type="button" className="hero__arrow" onClick={() => go(current + 1)} aria-label="Next slide">
            <ChevronRight size={18} />
          </button>
        </div>
      )}
    </section>
  )
}

function PopularCollections({ section, products }) {
  const tabs = section.tabs.filter((t) => t.enabled)
  const [tab, setTab] = useState(tabs[0]?.id)
  const active = tabs.find((t) => t.id === tab) ?? tabs[0]
  const limit = Math.min(Math.max(1, section.limit || 4), 12)
  const shown = active ? orderedByFlag(products, active.flag, active.order).slice(0, limit) : []
  if (!active) return null
  return (
    <section className="section" aria-labelledby="popular-title">
      <div className="container">
        <div className="section-head" data-reveal>
          <div>
            <h2 id="popular-title">{section.heading}</h2>
            <div className="text-tabs" role="tablist" aria-label="Product groups">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active.id === t.id}
                  aria-controls="popular-panel"
                  className={`text-tabs__tab ${active.id === t.id ? 'is-active' : ''}`}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <Link to={safePath(active.link, '/shop')} className="link-arrow">
            View All <ArrowRight size={14} />
          </Link>
        </div>
        <div id="popular-panel" role="tabpanel" aria-label={active.label}>
          {shown.length ? <ProductGrid products={shown} /> : <p className="muted">New pieces are on their way.</p>}
        </div>
      </div>
    </section>
  )
}

export default function HomePage() {
  useDocumentTitle(null)
  const { home } = useContent()
  const { products, collectionsById } = useCatalog()
  const slides = home.hero.slides.filter((s) => s.enabled)
  const cards = home.categories.cards.filter((c) => c.enabled && collectionsById[c.collectionId]?.enabled)
  const chips = home.colors.chips.filter((c) => c.enabled && c.colorId)
  const reviews = home.testimonials.items.filter((r) => r.enabled && r.text.trim())
  const heroShown = home.hero.enabled && slides.length > 0
  // Only one hero mode is ever rendered; an unusable video setting falls back to the slideshow.
  const heroVideo = heroDisplayMode(home.hero) === 'video' ? home.hero.video.src : null

  return (
    <>
      {heroShown && <Hero key={heroVideo ? `video:${heroVideo}` : 'slideshow'} slides={slides} videoSrc={heroVideo} />}

      {home.categories.enabled && cards.length > 0 && (
        <section className="section" aria-labelledby="cat-title">
          <div className="container">
            <div className="section-head" data-reveal>
              <div>
                <h2 id="cat-title">{home.categories.heading}</h2>
                {home.categories.subheading && <p>{home.categories.subheading}</p>}
              </div>
            </div>
            {/* The cards settle in one after another — but only below a hero. With the hero switched
                off in the Admin, this is the page's main image and must appear as early as possible. */}
            <ul className="category-grid" role="list" {...(heroShown ? { 'data-reveal-group': '' } : {})}>
              {cards.map((c, i) => (
                <li key={c.id}>
                  <Link to={`/collections/${c.collectionId}`} className="category-card">
                    <Img name={c.image || collectionsById[c.collectionId].image} alt="" ratio="4 / 3" sizes="(max-width: 700px) 120px, 33vw" priority={!heroShown && i < 3} />
                    <span className="category-card__body">
                      <span className="category-card__name">{c.name || collectionsById[c.collectionId].title}</span>
                      <span className="category-card__blurb">{c.blurb}</span>
                    </span>
                    <ArrowRight size={16} className="category-card__arrow" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {home.popular.enabled && <PopularCollections section={home.popular} products={products} />}

      {home.materials.enabled && (
        <section className="materials-band home-later" aria-labelledby="materials-title">
          <Img name={home.materials.image} alt="" sizes="100vw" className="materials-band__bg" />
          <div className="container materials-band__inner">
            <h2 id="materials-title" data-reveal="left">
              {home.materials.heading1} <br />
              {home.materials.heading2}
            </h2>
            <ul className="benefits" role="list" data-reveal-group style={{ '--reveal-delay': '150ms' }}>
              {home.materials.benefits.map((b) => {
                const Icon = BENEFIT_ICONS[b.icon] ?? Leaf
                return (
                  <li key={b.id} className="benefit">
                    <span className="benefit__icon" aria-hidden="true">
                      <Icon size={22} strokeWidth={1.4} />
                    </span>
                    <h3>{b.title}</h3>
                    <p>{b.text}</p>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>
      )}

      {home.colors.enabled && chips.length > 0 && (
        <section className="section home-later" aria-labelledby="color-title">
          <div className="container">
            <div className="section-head" data-reveal>
              <h2 id="color-title">{home.colors.heading}</h2>
              {home.colors.linkLabel && (
                <Link to="/shop" className="link-arrow">
                  {home.colors.linkLabel} <ArrowRight size={14} />
                </Link>
              )}
            </div>
            <ul className="color-row" role="list" data-reveal-group>
              {chips.map((c) => {
                const base = c.collectionId && collectionsById[c.collectionId]?.enabled ? `/collections/${c.collectionId}` : '/shop'
                return (
                  <li key={c.id}>
                    <Link to={`${base}?color=${encodeURIComponent(c.colorId)}`} className="color-chip">
                      <span className="color-chip__dot" style={{ '--swatch': c.hex }} aria-hidden="true" />
                      <span>{c.name}</span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>
      )}

      {home.builder.enabled && (
        <section className="section section--beige home-later" aria-labelledby="builder-title">
          <div className="container builder-promo">
            <div className="builder-promo__media" data-reveal="image">
              <Img name={home.builder.image} alt="" ratio="4 / 3" sizes="(max-width: 900px) 100vw, 50vw" />
            </div>
            <div className="builder-promo__text" data-reveal="right" style={{ '--reveal-delay': '140ms' }}>
              {home.builder.eyebrow && <p className="eyebrow">{home.builder.eyebrow}</p>}
              <h2 id="builder-title">{home.builder.heading}</h2>
              <p>{home.builder.text}</p>
              {home.builder.bullets.some((b) => b.trim()) && (
                <ul className="tick-list" role="list">
                  {home.builder.bullets
                    .filter((b) => b.trim())
                    .map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                </ul>
              )}
              <Link to="/bedding-sets/builder" className="btn">
                {home.builder.buttonLabel || 'Start Building'}
              </Link>
            </div>
          </div>
        </section>
      )}

      {home.story.enabled && (
        <section className="section home-later" aria-labelledby="story-title">
          <div className="container story">
            <Img name={home.story.image} alt={home.story.imageAlt} ratio="16 / 11" sizes="(max-width: 900px) 100vw, 50vw" className="story__img" reveal="image" />
            <div className="story__text" data-reveal="right" style={{ '--reveal-delay': '140ms' }}>
              <h2 id="story-title">
                {home.story.heading1} <br />
                {home.story.heading2}
              </h2>
              <p>{home.story.text}</p>
              {home.story.buttonLabel && (
                <Link to={safePath(home.story.buttonTo, '/about')} className="btn btn--outline">
                  {home.story.buttonLabel}
                  {/* A generic label like "Learn More" gets its context for screen readers and search engines. */}
                  <span className="visually-hidden">: {[home.story.heading1, home.story.heading2].filter(Boolean).join(' ')}</span>
                </Link>
              )}
            </div>
          </div>
        </section>
      )}

      {home.testimonials.enabled && reviews.length > 0 && (
        <section className="section section--beige home-later" aria-labelledby="reviews-title">
          <div className="container">
            <div className="section-head" data-reveal>
              <div>
                <h2 id="reviews-title">{home.testimonials.heading}</h2>
                <p>{home.testimonials.note || 'Sample reviews shown for demonstration purposes.'}</p>
              </div>
            </div>
            <ul className="reviews" role="list" data-reveal-group>
              {reviews.map((r) => (
                <li key={r.id} className="review">
                  <Quote size={22} className="review__quote" aria-hidden="true" />
                  <Rating value={Math.min(5, Math.max(0, r.rating))} showLabel={false} />
                  <blockquote>
                    <p>{r.text}</p>
                  </blockquote>
                  <p className="review__by">
                    <strong>{r.name}</strong>
                    {r.location && `, ${r.location}`}
                    {r.product && <span className="review__product">on {r.product}</span>}
                  </p>
                  {/* Testimonials are demo content and always say so. */}
                  <span className="badge badge--outline review__demo">Sample review</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {home.newsletter.enabled && (
        <section className="section newsletter-band home-later" aria-labelledby="news-title">
          <div className="container newsletter-band__inner" data-reveal-group>
            <div>
              <h2 id="news-title">{home.newsletter.heading}</h2>
              <p>{home.newsletter.text}</p>
            </div>
            <NewsletterForm buttonLabel={home.newsletter.buttonLabel || 'Subscribe'} />
          </div>
        </section>
      )}
    </>
  )
}
