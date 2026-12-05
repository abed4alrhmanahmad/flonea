/**
 * FAQ helpers, shared by the About page, the Admin FAQ editor and the Admin preview.
 *
 * The FAQ is ordinary site content: it lives at `content.about.faq`, saved into the same
 * site_content('about') row as the rest of the About page (Admin → FAQ). There is no second content
 * system and no extra table. Everything here is pure, so the storefront, the Admin preview and the
 * tests all agree on what a customer is allowed to see.
 *
 * Order: `categories` is the display order of the categories; `items` is one flat, ordered list and a
 * question's position among the questions of its own category is its order within that category.
 */

/** Field limits, mirrored by the Admin validation (admin/pages/faq/faqValidation.js), the store
 *  sanitiser (store/schema.js) and the API (backend/src/validators/admin.js). */
export const FAQ_LIMITS = { categories: 12, items: 200, question: 200, answer: 2000, heading: 80, intro: 300, categoryName: 60 }

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '')
const list = (value) => (Array.isArray(value) ? value : [])

/** A question a customer may see: published, with both a question and an answer written. */
export const isPublicFaqItem = (item) => Boolean(item) && item.published === true && Boolean(trimmed(item.question)) && Boolean(trimmed(item.answer))

/** Categories that are shown: switched on and named. */
const shownCategories = (faq) => list(faq?.categories).filter((c) => c?.enabled !== false && trimmed(c?.name))

/**
 * The FAQ as customers see it.
 *
 * Returns `{ enabled, heading, intro, groups, count }`. `groups` is `[{ id, name, items }]` — one group
 * per shown category that has published questions, plus a trailing group for questions whose category
 * was removed or hidden (they are still answered, never silently dropped). A single untitled group
 * means "show one flat list".
 */
export function publicFaq(faq) {
  const items = list(faq?.items).filter(isPublicFaqItem)
  const base = {
    enabled: faq?.enabled !== false,
    heading: trimmed(faq?.heading) || 'Frequently Asked Questions',
    intro: trimmed(faq?.intro),
    groups: [],
    count: items.length,
  }
  if (!items.length) return base
  const categories = shownCategories(faq)
  if (faq?.groupByCategory === false || !categories.length) return { ...base, groups: [{ id: '', name: '', items }] }

  const groups = categories.map((c) => ({ id: c.id, name: trimmed(c.name), items: items.filter((i) => i.categoryId === c.id) })).filter((g) => g.items.length)
  const placed = new Set(groups.flatMap((g) => g.items.map((i) => i.id)))
  const rest = items.filter((i) => !placed.has(i.id))
  if (rest.length) groups.push({ id: '', name: groups.length ? 'More questions' : '', items: rest })
  return { ...base, groups, count: items.length }
}

/** True when the section should be rendered at all: switched on and with something published. */
export const hasPublicFaq = (faq) => {
  const view = publicFaq(faq)
  return view.enabled && view.count > 0
}

/** schema.org FAQPage data for the published questions (null when there is nothing to describe). */
export function faqStructuredData(faq) {
  const view = publicFaq(faq)
  if (!view.enabled || !view.count) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: view.groups.flatMap((g) =>
      g.items.map((i) => ({ '@type': 'Question', name: i.question.trim(), acceptedAnswer: { '@type': 'Answer', text: i.answer.trim() } })),
    ),
  }
}

// ─── Admin-side helpers ──────────────────────────────────────────────────────

/**
 * Every question grouped for the editor — drafts included, in the categories' display order, with a
 * trailing "Not in a category" group. Unlike `publicFaq` nothing is filtered out.
 */
export function adminFaqGroups(faq) {
  const items = list(faq?.items)
  const groups = list(faq?.categories).map((c) => ({ id: c.id, name: trimmed(c.name) || 'Untitled category', enabled: c?.enabled !== false, items: items.filter((i) => i.categoryId === c.id) }))
  const known = new Set(list(faq?.categories).map((c) => c.id))
  const rest = items.filter((i) => !known.has(i.categoryId))
  if (rest.length) groups.push({ id: '', name: 'Not in a category', enabled: true, items: rest })
  return groups
}

/**
 * Moves a question one place up or down among the questions of its own category. The stored list is
 * flat, so the swap is with the nearest question that shares the category.
 */
export function moveFaqItemWithinCategory(items, id, direction) {
  const index = items.findIndex((i) => i.id === id)
  if (index === -1) return items
  const category = items[index].categoryId ?? ''
  const step = direction === 'up' ? -1 : 1
  for (let j = index + step; j >= 0 && j < items.length; j += step) {
    if ((items[j].categoryId ?? '') !== category) continue
    const next = [...items]
    next[index] = items[j]
    next[j] = items[index]
    return next
  }
  return items
}

/** Splits an answer into paragraphs on blank lines. Answers are plain text — never HTML. */
export const answerParagraphs = (answer) =>
  String(answer ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
