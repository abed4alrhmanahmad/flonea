import { Suspense, useEffect, useLayoutEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import AnnouncementBar from './AnnouncementBar.jsx'
import Header from './Header.jsx'
import Footer from './Footer.jsx'
import { PageLoader } from '../ui/EmptyState.jsx'
import { arrive } from '../../lib/motion.js'

/** How long to keep looking for a #hash target that the page has not rendered yet. */
const HASH_WAIT_MS = 1500

/** The new page's content fades up into place: short, with no exit animation to wait for. */
const PAGE_ENTER = {
  keyframes: [
    { opacity: 0, transform: 'translate3d(0, 10px, 0)' },
    { opacity: 1, transform: 'none' },
  ],
  options: { duration: 520, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
}

/**
 * Page transition. When the path changes (not on the first load, and not for a filter or a #hash on the
 * same page), the main content fades up into place. It animates the existing <main> with the Web
 * Animations API: nothing is remounted, routing, focus and back/forward are untouched, and the header
 * and footer stay still. It runs before the new page is first painted, so there is never an empty frame.
 * Visitors who prefer reduced motion get the page at once.
 */
function PageTransition() {
  const { pathname } = useLocation()
  const shown = useRef(pathname)
  useLayoutEffect(() => {
    if (shown.current === pathname) return
    shown.current = pathname
    arrive() // what is on the new page's first screen arrives with the page, not after it (lib/motion.js)
    const main = document.getElementById('main')
    if (!main?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const animation = main.animate(PAGE_ENTER.keyframes, PAGE_ENTER.options)
    return () => animation.cancel()
  }, [pathname])
  return null
}

/**
 * Scrolls to top (or to a #hash target) on navigation. Query-only changes (filters) keep the scroll
 * position.
 *
 * Pages are loaded on demand, so a link like /about#faq usually arrives before the section it points
 * at exists. The target is therefore looked for again on each frame for a short while — and the search
 * stops as soon as the reader scrolls or types, so the page never jumps under them.
 */
function ScrollManager() {
  const { pathname, hash } = useLocation()
  useEffect(() => {
    const id = hash ? decodeURIComponent(hash.slice(1)) : ''
    const target = () => (id ? document.getElementById(id) : null)
    const found = target()
    if (found) {
      found.scrollIntoView()
      return
    }
    // A new page opens at its top at once — not by gliding up from where the last page was left
    // (html's `scroll-behavior: smooth` is meant for links within a page).
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    if (!id) return

    let frame = 0
    const stop = () => {
      cancelAnimationFrame(frame)
      for (const event of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.removeEventListener(event, stop)
    }
    const deadline = Date.now() + HASH_WAIT_MS
    const look = () => {
      const el = target()
      if (el) {
        el.scrollIntoView()
        stop()
        return
      }
      if (Date.now() > deadline) return stop()
      frame = requestAnimationFrame(look)
    }
    for (const event of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.addEventListener(event, stop, { passive: true })
    frame = requestAnimationFrame(look)
    return stop
  }, [pathname, hash])
  return null
}

export default function Layout() {
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <ScrollManager />
      <PageTransition />
      <AnnouncementBar />
      <Header />
      <main id="main" tabIndex={-1}>
        <Suspense fallback={<PageLoader fillViewport />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer />
    </>
  )
}
