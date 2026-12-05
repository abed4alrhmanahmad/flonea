/**
 * "The first screen is done": the app has rendered, the page's load event has fired and the browser has
 * been idle for a moment. Images that aren't part of the first view — the other hero slides, the second
 * photo product cards show on hover — wait for it, so they never compete with the page's main image
 * (the LCP) for bandwidth. They still load on their own shortly after, before anyone needs them.
 */
import { useSyncExternalStore } from 'react'

const SETTLE_DELAY_MS = 400
const IDLE_TIMEOUT_MS = 2500

let settled = false
let started = false
let loaded = typeof document !== 'undefined' && document.readyState === 'complete'
const listeners = new Set()

function settle() {
  if (settled) return
  settled = true
  for (const fn of listeners) fn()
  listeners.clear()
}

function maybeSettle() {
  if (!started || !loaded || settled) return
  setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(settle, { timeout: IDLE_TIMEOUT_MS })
    else settle()
  }, SETTLE_DELAY_MS)
}

if (typeof window !== 'undefined' && !loaded) {
  window.addEventListener(
    'load',
    () => {
      loaded = true
      maybeSettle()
    },
    { once: true },
  )
}

/** Called once by main.jsx right after the app is mounted. */
export function markAppStarted() {
  started = true
  maybeSettle()
}

const subscribe = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** True once the first view is done (see above). */
export const useFirstViewDone = () => useSyncExternalStore(subscribe, () => settled, () => false)
