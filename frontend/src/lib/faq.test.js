import { describe, expect, test } from 'vitest'
import { DEFAULT_CONTENT } from '../data/content.js'
import { adminFaqGroups, answerParagraphs, faqStructuredData, hasPublicFaq, isPublicFaqItem, moveFaqItemWithinCategory, publicFaq } from './faq.js'
import { sanitizeContent } from '../store/schema.js'
import { validateFaq } from '../admin/pages/faq/faqValidation.js'

const clone = (v) => JSON.parse(JSON.stringify(v))
const DEFAULT_FAQ = DEFAULT_CONTENT.about.faq

const faqOf = (items, extra = {}) => ({
  enabled: true,
  heading: 'Frequently Asked Questions',
  intro: '',
  groupByCategory: true,
  categories: [
    { id: 'a', name: 'Alpha', enabled: true },
    { id: 'b', name: 'Beta', enabled: true },
  ],
  items,
  ...extra,
})
const item = (id, patch = {}) => ({ id, categoryId: 'a', question: `Q ${id}?`, answer: `A ${id}.`, published: true, ...patch })

describe('what customers may see', () => {
  test('only published questions that have both a question and an answer', () => {
    const faq = faqOf([
      item('1'),
      item('2', { published: false }),
      item('3', { answer: '   ' }),
      item('4', { question: '' }),
      item('5', { published: 'yes' }), // not a real boolean
    ])
    expect(publicFaq(faq).count).toBe(1)
    expect(publicFaq(faq).groups[0].items.map((i) => i.id)).toEqual(['1'])
  })

  test('questions are grouped in the categories’ order, and hidden categories drop out', () => {
    const faq = faqOf([item('1', { categoryId: 'b' }), item('2', { categoryId: 'a' }), item('3', { categoryId: 'b' })])
    expect(publicFaq(faq).groups.map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ['Alpha', ['2']],
      ['Beta', ['1', '3']],
    ])
    const hidden = { ...faq, categories: [{ id: 'a', name: 'Alpha', enabled: true }, { id: 'b', name: 'Beta', enabled: false }] }
    // Nothing is lost: the questions of a hidden category are still answered, after the rest.
    expect(publicFaq(hidden).groups.map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ['Alpha', ['2']],
      ['More questions', ['1', '3']],
    ])
    expect(publicFaq(hidden).count).toBe(3)
  })

  test('grouping off, or no categories at all, gives one flat list in the stored order', () => {
    const items = [item('1', { categoryId: 'b' }), item('2'), item('3', { categoryId: '' })]
    for (const faq of [faqOf(items, { groupByCategory: false }), faqOf(items, { categories: [] })]) {
      expect(faq && publicFaq(faq).groups).toEqual([{ id: '', name: '', items: expect.any(Array) }])
      expect(publicFaq(faq).groups[0].items.map((i) => i.id)).toEqual(['1', '2', '3'])
    }
  })

  test('the section is left out when it is switched off or has nothing published', () => {
    expect(hasPublicFaq(faqOf([item('1')]))).toBe(true)
    expect(hasPublicFaq(faqOf([item('1')], { enabled: false }))).toBe(false)
    expect(hasPublicFaq(faqOf([item('1', { published: false })]))).toBe(false)
    expect(hasPublicFaq(faqOf([]))).toBe(false)
    expect(hasPublicFaq(undefined)).toBe(false)
  })

  test('structured data describes the published questions only', () => {
    const data = faqStructuredData(faqOf([item('1'), item('2', { published: false })]))
    expect(data['@type']).toBe('FAQPage')
    expect(data.mainEntity).toEqual([{ '@type': 'Question', name: 'Q 1?', acceptedAnswer: { '@type': 'Answer', text: 'A 1.' } }])
    expect(faqStructuredData(faqOf([]))).toBe(null)
  })

  test('isPublicFaqItem is the single rule the storefront and the API share', () => {
    expect(isPublicFaqItem(item('1'))).toBe(true)
    expect(isPublicFaqItem(item('1', { published: false }))).toBe(false)
    expect(isPublicFaqItem(item('1', { answer: '' }))).toBe(false)
    expect(isPublicFaqItem(null)).toBe(false)
  })

  test('answers are split into paragraphs on blank lines', () => {
    expect(answerParagraphs('One.\n\nTwo.\n\n\n  Three.  ')).toEqual(['One.', 'Two.', 'Three.'])
    expect(answerParagraphs('Line one\nline two')).toEqual(['Line one\nline two'])
    expect(answerParagraphs('')).toEqual([])
  })
})

describe('the Admin’s view', () => {
  test('groups keep drafts and add a trailing group for questions with no category', () => {
    const faq = faqOf([item('1', { published: false }), item('2', { categoryId: 'b' }), item('3', { categoryId: 'gone' })])
    expect(adminFaqGroups(faq).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([
      ['Alpha', ['1']],
      ['Beta', ['2']],
      ['Not in a category', ['3']],
    ])
  })

  test('reordering moves a question among the questions of its own category only', () => {
    const items = [item('1'), item('2', { categoryId: 'b' }), item('3'), item('4', { categoryId: 'b' })]
    expect(moveFaqItemWithinCategory(items, '3', 'up').map((i) => i.id)).toEqual(['3', '2', '1', '4'])
    expect(moveFaqItemWithinCategory(items, '2', 'down').map((i) => i.id)).toEqual(['1', '4', '3', '2'])
    // Already first / last in its category, or unknown: unchanged.
    expect(moveFaqItemWithinCategory(items, '1', 'up')).toBe(items)
    expect(moveFaqItemWithinCategory(items, '4', 'down')).toBe(items)
    expect(moveFaqItemWithinCategory(items, 'nope', 'up')).toBe(items)
  })

  test('a question cannot be published without an answer', () => {
    const errors = validateFaq(faqOf([item('1', { answer: '' }), item('2', { answer: '', published: false })]))
    expect(errors['faq.1.answer']).toMatch(/Write an answer/)
    expect(errors['faq.2.answer']).toBeUndefined()
  })

  test('the heading, category names and question text are required', () => {
    const errors = validateFaq(faqOf([item('1', { question: '  ' })], { heading: '', categories: [{ id: 'a', name: '', enabled: true }] }))
    expect(Object.keys(errors).sort()).toEqual(['faq.1.question', 'faq.a.name', 'faq.heading'])
  })

  test('the suggested FAQ that ships with the store passes its own validation', () => {
    expect(validateFaq(clone(DEFAULT_FAQ))).toEqual({})
  })
})

describe('stored content that cannot be trusted', () => {
  const sanitize = (faq) => sanitizeContent({ ...clone(DEFAULT_CONTENT), about: { ...clone(DEFAULT_CONTENT.about), faq } }, clone(DEFAULT_CONTENT)).about.faq

  test('a FAQ that is missing falls back to the suggested one', () => {
    expect(sanitize(undefined)).toEqual(DEFAULT_FAQ)
    expect(sanitize('not an object')).toEqual(DEFAULT_FAQ)
  })

  test('an unreadable `published` becomes a draft, never a live answer', () => {
    const faq = sanitize(faqOf([item('1', { published: 'true' }), item('2', { published: 1 }), item('3')]))
    expect(faq.items.map((i) => i.published)).toEqual([false, false, true])
  })

  test('a question whose category is gone keeps its answer and leaves the category', () => {
    const faq = sanitize(faqOf([item('1', { categoryId: 'deleted' })]))
    expect(faq.items[0]).toMatchObject({ answer: 'A 1.', categoryId: '' })
  })

  test('text is capped and the whole list is bounded', () => {
    const faq = sanitize(faqOf([item('1', { question: 'x'.repeat(500), answer: 'y'.repeat(5000) })]))
    expect(faq.items[0].question).toHaveLength(200)
    expect(faq.items[0].answer).toHaveLength(2000)
    const many = sanitize(faqOf(Array.from({ length: 400 }, (_, i) => item(`q${i}`))))
    expect(many.items).toHaveLength(200)
  })
})

describe('the FAQ that ships with the store', () => {
  test('every category is used and every question belongs to one that exists', () => {
    const ids = DEFAULT_FAQ.categories.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(DEFAULT_FAQ.items.map((i) => i.id)).size).toBe(DEFAULT_FAQ.items.length)
    for (const i of DEFAULT_FAQ.items) expect(ids).toContain(i.categoryId)
    for (const id of ids) expect(DEFAULT_FAQ.items.some((i) => i.categoryId === id)).toBe(true)
  })

  test('nothing is published without an answer, and the unverified questions ship as drafts', () => {
    for (const i of DEFAULT_FAQ.items) if (i.published) expect(i.answer.trim()).not.toBe('')
    const drafts = DEFAULT_FAQ.items.filter((i) => !i.published)
    // Delivery times and costs, cancellation and returns are the store owner's promises to make.
    expect(drafts.map((i) => i.id).sort()).toEqual(['faq-change-cancel', 'faq-delivery-cost', 'faq-delivery-time', 'faq-returns'])
    for (const d of drafts) expect(d.answer).toBe('')
    expect(publicFaq(DEFAULT_FAQ).count).toBe(DEFAULT_FAQ.items.length - drafts.length)
  })

  test('the footer’s FAQ link points at the About page section', () => {
    const links = DEFAULT_CONTENT.footer.columns.flatMap((c) => c.links)
    expect(links.find((l) => l.label === 'FAQ')?.to).toBe('/about#faq')
  })
})
