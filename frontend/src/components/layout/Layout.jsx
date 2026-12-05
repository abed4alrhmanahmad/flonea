import { Suspense, useEffect } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import AnnouncementBar from './AnnouncementBar.jsx'
import Header from './Header.jsx'
import Footer from './Footer.jsx'
import { PageLoader } from '../ui/EmptyState.jsx'

/** How long to keep looking for a #hash target that the page has not rendered yet. */
const HASH_WAIT_MS = 1500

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
    window.scrollTo(0, 0)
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
