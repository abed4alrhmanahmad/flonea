import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTENT, HELP_PAGES } from '../data/content.js'
import { getHelpPage, HELP_TOPICS } from './helpContent.js'

/** Claims from the former demo that are untrue for a store that takes real orders. */
const DEMO_CLAIM = /demo\b|demonstration of|illustration only|no real orders|nothing is sent|not transmitted|only in your own browser/i

describe('customer-facing text describes the real store', () => {
  it('help, privacy and terms pages carry no demo claims', () => {
    // Contact is left out: it labels the placeholder address as a demo until a real one is set in the Admin.
    for (const topic of HELP_TOPICS.filter((t) => t !== 'contact')) expect(JSON.stringify(getHelpPage(topic)), topic).not.toMatch(DEMO_CLAIM)
  })

  it('neither does the default footer or FAQ', () => {
    expect(JSON.stringify([DEFAULT_CONTENT.footer, DEFAULT_CONTENT.about])).not.toMatch(DEMO_CLAIM)
  })

  it('the privacy page says what checkout and AI personalisation send to the server', () => {
    const text = JSON.stringify(HELP_PAGES.privacy)
    for (const fact of ['phone number', 'delivery address', 'AI image service', 'newsletter']) expect(text).toContain(fact)
  })
})
