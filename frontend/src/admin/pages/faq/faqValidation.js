/**
 * Validation for the About page FAQ (Admin → FAQ). Keys look like "faq.<id>.<field>", so each field
 * shows its own message, and the rules mirror the API's checks (backend/src/validators/admin.js) —
 * the form refuses exactly what the server would refuse.
 */
import { FAQ_LIMITS } from '../../../lib/faq.js'

export function validateFaq(faq) {
  const e = {}
  const text = (key, value, label, max) => {
    if (!value?.trim()) e[key] = `Enter ${label}.`
    else if (value.length > max) e[key] = `Keep it under ${max} characters.`
  }
  const within = (key, value, max) => {
    if (value && value.length > max) e[key] = `Keep it under ${max} characters.`
  }

  text('faq.heading', faq.heading, 'a section heading', FAQ_LIMITS.heading)
  within('faq.intro', faq.intro, FAQ_LIMITS.intro)

  for (const c of faq.categories) text(`faq.${c.id}.name`, c.name, 'a category name', FAQ_LIMITS.categoryName)

  const categoryIds = new Set(faq.categories.map((c) => c.id))
  for (const item of faq.items) {
    text(`faq.${item.id}.question`, item.question, 'the question', FAQ_LIMITS.question)
    within(`faq.${item.id}.answer`, item.answer, FAQ_LIMITS.answer)
    // The one rule that protects customers: nothing is published until it actually answers something.
    if (item.published && !item.answer?.trim()) e[`faq.${item.id}.answer`] = 'Write an answer, or set this question back to a draft.'
    if (item.categoryId && !categoryIds.has(item.categoryId)) e[`faq.${item.id}.categoryId`] = 'Choose a category that exists.'
  }
  return e
}

/** Questions a customer would see right now — used for the "nothing published" notice. */
export const publishedCount = (faq) => faq.items.filter((i) => i.published && i.answer?.trim() && i.question?.trim()).length
