import FaqSection from '../../../components/about/FaqSection.jsx'
import { publicFaq } from '../../../lib/faq.js'
import { Card } from '../../components/ui.jsx'
import '../../../styles/pages.css'

/**
 * How the FAQ will look on the About page, rendered with the storefront's own component and
 * stylesheet — so the preview cannot drift from the real page. Drafts and hidden categories are
 * filtered by the same rule the storefront uses, which is also the rule the API enforces.
 *
 * The structured data is left off here: it belongs to the public page, not to a preview inside the
 * Admin.
 */
export default function FaqPreview({ faq, unsaved = false }) {
  const view = publicFaq(faq)
  const hidden = faq.items.length - view.count
  return (
    <Card title="Preview" description="The published questions, exactly as the About page shows them.">
      <div className="adm-stack">
        {unsaved && <p className="adm-note">Previewing your unsaved changes — customers still see the last saved version.</p>}
        {hidden > 0 && (
          <p className="adm-note">
            {hidden} {hidden === 1 ? 'question is' : 'questions are'} left out: drafts, and questions without an answer, are never shown to customers.
          </p>
        )}
        {view.enabled && view.count ? (
          <div className="adm-faq-preview">
            <FaqSection faq={faq} structuredData={false} />
          </div>
        ) : (
          <p className="muted">With nothing published, the About page leaves the FAQ section out completely.</p>
        )}
      </div>
    </Card>
  )
}
