import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Which section of a long page is being read: returns the id of the section the reader is currently on,
 * and `onJump(id)` for the navigation links.
 *
 * Sections are watched with IntersectionObserver (no scroll listener): the watched area is a 1 px line
 * just under the sticky navigation, so a section enters or leaves it exactly when it becomes, or stops
 * being, the one being read — whatever its height, scrolling either way. The section is then chosen from
 * the current positions. A second observer watches the end of the page, so the last section is active
 * once the reader reaches the bottom even when it is too short to reach the line.
 *
 * `onJump` marks the clicked section and keeps it marked until the reader scrolls again: the sections
 * the page passes on the way are ignored, and a short last section that the page cannot scroll to the top
 * stays marked instead of snapping back. Link clicks are left to the browser, which scrolls smoothly
 * (styles/base.css, off under prefers-reduced-motion) and respects scroll-margin-top.
 *
 * @param {string[]} ids  section element ids, in page order
 * @param {{ offset?: number }} options  distance from the top of the window to the line, when the
 *   sections have no `scroll-margin-top` of their own.
 */
export function useScrollSpy(ids, { offset = 0 } = {}) {
  const [active, setActive] = useState(() => ids[0] ?? null)
  const activeRef = useRef(active)
  /** Section chosen by a click: detection leaves it alone until the reader scrolls. */
  const pinned = useRef(null)
  const unpin = useRef(null)
  const key = ids.join('|')

  const setActiveId = useCallback((id) => {
    if (!id || id === activeRef.current) return
    activeRef.current = id
    setActive(id)
  }, [])

  /** Marks the clicked section and holds it until the reader's own next scroll. */
  const onJump = useCallback(
    (id) => {
      unpin.current?.()
      pinned.current = id
      setActiveId(id)
      let timer = 0
      let restingY = 0
      // Only a real move by the reader hands control back — not the stray scroll events some
      // browsers fire as the page settles.
      const release = () => {
        if (Math.abs(window.scrollY - restingY) < 12) return
        unpin.current?.()
        pinned.current = null
      }
      const listen = () => {
        restingY = window.scrollY
        window.addEventListener('scroll', release, { passive: true })
      }
      const settled = () => {
        window.clearTimeout(timer)
        window.removeEventListener('scrollend', settled)
        listen()
      }
      if ('onscrollend' in window) {
        window.addEventListener('scrollend', settled, { once: true })
        timer = window.setTimeout(settled, 1200)
      } else {
        timer = window.setTimeout(listen, 700)
      }
      unpin.current = () => {
        window.clearTimeout(timer)
        window.removeEventListener('scrollend', settled)
        window.removeEventListener('scroll', release)
        unpin.current = null
      }
    },
    [setActiveId],
  )

  // Nothing is left listening when the page is left.
  useEffect(() => () => unpin.current?.(), [])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined
    const sections = ids.map((id) => document.getElementById(id)).filter(Boolean)
    if (!sections.length) return undefined
    // The section currently being read is the last one whose top edge has passed this line. The line sits
    // just below where a jump lands a section (its scroll-margin-top, under the sticky bars), so the
    // section a link jumped to is the one marked — on every screen size.
    const line = () => (parseFloat(getComputedStyle(sections[0]).scrollMarginTop) || offset) + 8
    let atEnd = false

    const pick = () => {
      if (pinned.current) return
      if (atEnd) {
        setActiveId(sections.at(-1).id)
        return
      }
      const y = line()
      let current = sections[0].id
      for (const el of sections) {
        if (el.getBoundingClientRect().top - y <= 0) current = el.id
      }
      setActiveId(current)
    }

    // A 1 px line: a section intersects it exactly while it is the one being read, so every change fires.
    let spy = null
    const watch = () => {
      spy?.disconnect()
      const y = line()
      const below = Math.max(0, window.innerHeight - y - 1)
      spy = new IntersectionObserver(pick, { rootMargin: `-${y}px 0px -${below}px 0px`, threshold: 0 })
      for (const el of sections) spy.observe(el)
    }
    watch()
    // The line and the window height change when the window is resized or the device is turned.
    let resizing = 0
    const onResize = () => {
      cancelAnimationFrame(resizing)
      resizing = requestAnimationFrame(() => {
        watch()
        pick()
      })
    }
    window.addEventListener('resize', onResize, { passive: true })

    // The very end of the last section: once it is on screen, that section is the one being read.
    const end = new IntersectionObserver(
      ([entry]) => {
        atEnd = entry.isIntersecting
        pick()
      },
      { rootMargin: '0px 0px -8px 0px' },
    )
    const tail = document.createElement('div')
    tail.setAttribute('aria-hidden', 'true')
    tail.style.cssText = 'height:1px;margin-top:-1px;pointer-events:none'
    sections.at(-1).after(tail)
    end.observe(tail)

    pick()
    return () => {
      cancelAnimationFrame(resizing)
      window.removeEventListener('resize', onResize)
      spy?.disconnect()
      end.disconnect()
      tail.remove()
    }
    // `key` covers the ids; the options are fixed for a page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, offset, setActiveId])

  // A section that disappears (e.g. the form switched to a ready-made set) must not stay active.
  useEffect(() => {
    if (active && !ids.includes(active)) setActiveId(ids[0] ?? null)
  }, [key, active, ids, setActiveId])

  return { active, onJump }
}
