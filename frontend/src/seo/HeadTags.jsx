import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useStore } from '../store/hooks.js'
import { pageMeta } from './pageMeta.js'

/** Keeps exactly one such tag in <head>, or none when there is no value. */
function setHeadTag(tag, key, name, attribute, value) {
  let el = document.head.querySelector(`${tag}[${key}="${name}"]`)
  if (!value) return el?.remove()
  if (!el) {
    el = document.createElement(tag)
    el.setAttribute(key, name)
    document.head.append(el)
  }
  el.setAttribute(attribute, value)
}

/** Description, canonical URL and noindex of the current address (the rules are in pageMeta.js). */
export default function HeadTags() {
  const location = useLocation()
  const { description, canonical, noindex } = pageMeta(location, useStore())
  useEffect(() => {
    setHeadTag('meta', 'name', 'description', 'content', description)
    setHeadTag('link', 'rel', 'canonical', 'href', canonical)
    setHeadTag('meta', 'name', 'robots', 'content', noindex ? 'noindex' : null)
  }, [description, canonical, noindex])
  return null
}
