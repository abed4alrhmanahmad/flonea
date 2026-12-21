/**
 * Reveal on scroll — the one piece of JavaScript behind FLONEA's entrance animations.
 *
 * Elements marked `data-reveal` (themselves), `data-reveal-group` (their children, staggered) or
 * `data-reveal-each` (each child on its own, as it comes into view) arrive the first time they come near
 * the screen. Everything else about the animation lives in styles/motion.css, so the browser animates
 * only `opacity` and `transform` — no layout work, no library.
 *
 * Nothing is ever hidden by CSS alone: the hidden state applies only under `html[data-motion="on"]`, which
 * this module sets. If the script fails, is blocked, or the reader prefers reduced motion, every element
 * simply renders as it always did.
 *
 * Anything already on screen when a page opens arrives with the page, without animating: a page's first
 * screen is never held back (measured — animating it cost about a second of Speed Index on a phone). The
 * entrance is for what the reader scrolls down to. "When a page opens" is the first load and a short
 * window after each move to another page (`arrive()`, called by the storefront layout, which fades the
 * new page in as a whole).
 */
const PENDING =
  '[data-reveal]:not(.is-revealed), [data-reveal-group]:not(.is-revealed), [data-reveal-each] > :not(.is-revealed)'

/** How long after a page opens its content still counts as arriving with it. */
const ARRIVAL_MS = 600
/** The first page may render a while after startMotion() (its code is still loading): wait up to this. */
const FIRST_PAGE_MAX_MS = 4000
/** data-reveal-each: children arriving together are staggered, up to this many steps. */
const EACH_MAX_STEP = 5

let observer = null
let queued = 0
let arrivingUntil = 0
let firstPage = false

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
const arriving = () => now() < arrivingUntil

/** Shows these elements straight away, with no transition (one style update for all of them). */
function showNow(elements) {
  if (!elements.length) return
  for (const el of elements) el.classList.add('reveal-now', 'is-revealed')
  // Apply the change while transitions are off; taking the class away afterwards changes nothing.
  document.documentElement.getBoundingClientRect()
  for (const el of elements) el.classList.remove('reveal-now')
}

/** Reveals these elements with their transition; children of data-reveal-each are staggered. */
function showSoftly(elements) {
  let step = 0
  for (const el of elements) {
    if (el.parentElement?.hasAttribute('data-reveal-each')) {
      el.style.setProperty('--reveal-i', String(Math.min(step++, EACH_MAX_STEP)))
    }
    el.classList.add('is-revealed')
  }
}

function onSeen(entries) {
  const seen = []
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    observer.unobserve(entry.target)
    seen.push(entry.target)
  }
  if (arriving()) showNow(seen)
  else showSoftly(seen)
}

const onScreen = (el) => {
  const box = el.getBoundingClientRect()
  return box.top < window.innerHeight && box.bottom > 0
}

/** Watches anything new React has rendered (observing twice is a no-op). */
function scan() {
  queued = 0
  if (!observer) return
  const pending = document.querySelectorAll(PENDING)
  // The first page has rendered: from here it counts as open for only a moment longer.
  if (firstPage && pending.length) {
    firstPage = false
    arrive()
  }
  const visible = []
  for (const el of pending) {
    if (onScreen(el)) visible.push(el)
    else observer.observe(el)
  }
  // On screen as a page opens: there with the page. On screen later (a filter applied, a list that
  // has just loaded): arrives softly.
  if (arriving()) showNow(visible)
  else showSoftly(visible)
}

function stop() {
  observer?.disconnect()
  observer = null
  delete document.documentElement.dataset.motion
  for (const el of document.querySelectorAll(PENDING)) el.classList.add('is-revealed')
}

/**
 * A new page has just been rendered: what is on its first screen arrives with it, and only what lies
 * further down waits for the reader to scroll.
 */
export function arrive(ms = ARRIVAL_MS) {
  arrivingUntil = now() + ms
}

export function startMotion() {
  if (typeof window === 'undefined' || observer || !('IntersectionObserver' in window)) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (reduced.matches) return
  // Whatever is on screen right now arrives with the page, not after it.
  for (const el of document.querySelectorAll(PENDING)) {
    if (onScreen(el)) el.classList.add('is-revealed')
  }
  // The first page may render a moment after this call (its code and data are still arriving).
  firstPage = true
  arrive(FIRST_PAGE_MAX_MS)
  document.documentElement.dataset.motion = 'on'
  // A little into the viewport, so something is already moving as it appears.
  observer = new IntersectionObserver(onSeen, { rootMargin: '0px 0px -6% 0px', threshold: 0.01 })
  scan()
  const later = () => {
    queued ||= requestAnimationFrame(scan)
  }
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true })
  // Someone turning reduced motion on mid-visit gets everything shown at once.
  reduced.addEventListener('change', (e) => e.matches && stop())
}
