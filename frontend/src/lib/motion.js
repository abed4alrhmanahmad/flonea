/**
 * Reveal on scroll — the one piece of JavaScript behind FLONEA's entrance animations.
 *
 * Elements marked `data-reveal` (themselves) or `data-reveal-group` (their children, staggered) fade and
 * rise into place the first time they come near the screen. Everything else about the animation lives in
 * styles/motion.css, so the browser animates only `opacity` and `transform` — no layout work, no library.
 *
 * Nothing is ever hidden by CSS alone: the hidden state applies only under `html[data-motion="on"]`, which
 * this module sets. If the script fails, is blocked, or the reader prefers reduced motion, every element
 * simply renders as it always did.
 *
 * Anything already on screen is marked as arrived straight away, without animating: a page's first screen
 * is never held back (measured — animating it cost about a second of Speed Index on a phone). The
 * entrance is for what the reader scrolls down to.
 */
const PENDING = '[data-reveal]:not(.is-revealed), [data-reveal-group]:not(.is-revealed)'

let observer = null
let queued = 0

function onSeen(entries) {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    entry.target.classList.add('is-revealed')
    observer.unobserve(entry.target)
  }
}

const onScreen = (el) => {
  const box = el.getBoundingClientRect()
  return box.top < window.innerHeight && box.bottom > 0
}

/** Watches anything new React has rendered (observing twice is a no-op). */
function scan() {
  queued = 0
  if (!observer) return
  for (const el of document.querySelectorAll(PENDING)) {
    if (onScreen(el)) el.classList.add('is-revealed')
    else observer.observe(el)
  }
}

function stop() {
  observer?.disconnect()
  observer = null
  delete document.documentElement.dataset.motion
  for (const el of document.querySelectorAll(PENDING)) el.classList.add('is-revealed')
}

export function startMotion() {
  if (typeof window === 'undefined' || observer || !('IntersectionObserver' in window)) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (reduced.matches) return
  // Whatever is on screen right now arrives with the page, not after it.
  for (const el of document.querySelectorAll(PENDING)) {
    if (onScreen(el)) el.classList.add('is-revealed')
  }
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
