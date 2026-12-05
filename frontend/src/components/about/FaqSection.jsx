import { useEffect, useId, useState } from 'react'
import { Plus } from 'lucide-react'
import { answerParagraphs, faqStructuredData, publicFaq } from '../../lib/faq.js'

/**
 * The FAQ at the bottom of the About page (/about#faq), written in Admin → FAQ.
 *
 * Only published questions with an answer are rendered — the same rule the API applies before the
 * content leaves the server, so a draft can never appear even if the page is rendered from an older
 * cached copy of the content.
 *
 * Each question is a disclosure button with `aria-expanded` and `aria-controls`; the panel below it is
 * a labelled region, and while it is closed it is `inert`, so it takes no focus and screen readers
 * skip it. The open/close movement is one `grid-template-rows` transition on the panel (see
 * styles/pages.css), which the browser drops under `prefers-reduced-motion: reduce`.
 */

/**
 * One question. Open state is local, so opening a question never re-renders its neighbours' answers.
 * `as` keeps the heading level right below the one above it (a category title, or the section heading
 * when there are no categories).
 */
function FaqItem({ item, open, onToggle, as: Heading = 'h4' }) {
  const id = useId()
  const paragraphs = answerParagraphs(item.answer)
  return (
    <li className={`faq__item ${open ? 'is-open' : ''}`}>
      <Heading className="faq__question">
        <button type="button" id={`${id}-q`} className="faq__trigger" aria-expanded={open} aria-controls={`${id}-a`} onClick={onToggle}>
          <span className="faq__trigger-text">{item.question}</span>
          <Plus size={18} strokeWidth={1.5} aria-hidden="true" className="faq__icon" />
        </button>
      </Heading>
      <div id={`${id}-a`} className="faq__panel" role="region" aria-labelledby={`${id}-q`} inert={!open || undefined} aria-hidden={open ? undefined : 'true'}>
        <div className="faq__answer">
          {paragraphs.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </div>
      </div>
    </li>
  )
}

/** schema.org FAQPage data for the published questions. Removed again when the FAQ changes or unmounts. */
function FaqStructuredData({ faq }) {
  useEffect(() => {
    const data = faqStructuredData(faq)
    if (!data) return
    const script = document.createElement('script')
    script.type = 'application/ld+json'
    script.dataset.flonea = 'faq'
    script.textContent = JSON.stringify(data)
    document.head.append(script)
    return () => script.remove()
  }, [faq])
  return null
}

export default function FaqSection({ faq, className = '', structuredData = true }) {
  const view = publicFaq(faq)
  // One question open at a time, keyed by question id — a closed FAQ is the calmer first impression.
  const [openId, setOpenId] = useState(null)

  // Nothing published, or the section switched off: the About page simply ends with the section above it.
  if (!view.enabled || !view.count) return null

  const flat = view.groups.length === 1 && !view.groups[0].name
  return (
    <section className={`section faq ${className}`} id="faq" aria-labelledby="faq-heading">
      {structuredData && <FaqStructuredData faq={faq} />}
      <div className="container faq__inner">
        <header className="faq__head" data-reveal>
          <p className="eyebrow">Good to know</p>
          <h2 id="faq-heading">{view.heading}</h2>
          {view.intro && <p className="faq__intro">{view.intro}</p>}
        </header>
        <div className="faq__groups">
          {view.groups.map((group) => (
            <div key={group.id || 'faq-more'} className="faq__group" data-reveal>
              {!flat && (
                <h3 className="faq__group-title" id={`faq-group-${group.id || 'more'}`}>
                  {group.name}
                </h3>
              )}
              <ul className="faq__list" role="list" aria-labelledby={flat ? undefined : `faq-group-${group.id || 'more'}`}>
                {group.items.map((item) => (
                  <FaqItem
                    key={item.id}
                    item={item}
                    as={flat ? 'h3' : 'h4'}
                    open={openId === item.id}
                    onToggle={() => setOpenId((current) => (current === item.id ? null : item.id))}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
