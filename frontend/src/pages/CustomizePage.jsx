/**
 * AI Customization Studio (customer-facing).
 *
 * Conversational: each message updates a structured specification and regenerates the preview from
 * it, so "make it smaller" keeps the colour, text and placement already chosen. No account is
 * needed — the session id and its secret live in sessionStorage, so a refresh resumes the design.
 *
 * The generated image is a visual preview, not a manufacturing proof. The structured specification
 * beside it is the record that would actually be produced, and it is what travels with the cart.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Check, Sparkles } from 'lucide-react'
import Img from '../components/ui/Img.jsx'
import Breadcrumbs from '../components/ui/Breadcrumbs.jsx'
import { useCatalog } from '../store/hooks.js'
import { useCartActions } from '../context/CartContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useDocumentTitle } from '../hooks/useDocumentTitle.js'
import { customizationApi, clearSession, clearGuestToken, fetchPreviewObjectUrl, loadSession, makeThumbnail, saveGuestToken, saveSession } from '../lib/customization.js'
import { getAccessToken } from '../lib/customerAuth.js'
import { formatPrice } from '../lib/format.js'
import NotFoundPage from './NotFoundPage.jsx'
import '../styles/customize.css'

const SPEC_ROWS = [
  ['text', 'Text'],
  ['type', 'Type'],
  ['threadColor', 'Thread colour'],
  ['font', 'Style'],
  ['placement', 'Placement'],
  ['size', 'Size'],
]
const pretty = (v) => (typeof v === 'string' ? v.replace(/-/g, ' ') : v)

export default function CustomizePage() {
  const { slug } = useParams()
  const catalog = useCatalog()
  const product = catalog.all.find((p) => p.slug === slug || p.id === slug)
  if (!product) return <NotFoundPage title="We couldn’t find that product" />
  return <Studio key={product.id} product={product} />
}

function Studio({ product }) {
  const navigate = useNavigate()
  const { addLine } = useCartActions()
  const { notify } = useToast()
  useDocumentTitle(`Customize ${product.name} | FLONEA`)

  const [availability, setAvailability] = useState(null)
  const [session, setSession] = useState(null)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [errorDetail, setErrorDetail] = useState(null)

  /**
   * Shows the customer-safe message, and in DEVELOPMENT also the provider's own explanation.
   *
   * The backend already sends this as `error.detail` (e.g. Google's "limit: 0 requests per day on
   * Free Tier"), and ApiError carries it — this page used to render only `e.message`, so the one
   * sentence that says WHY a generation failed never reached anyone. It stays dev-only because the
   * detail is written for operators, not shoppers.
   */
  function showError(e) {
    setError(typeof e === 'string' ? e : e?.message ?? 'Something went wrong. Please try again.')
    setErrorDetail(import.meta.env.DEV ? (e?.details?.detail ?? null) : null)
  }
  const chatRef = useRef(null)
  const previewRef = useRef(null)

  // Revoke the previous object URL so previews don't leak memory across turns.
  const setPreview = useCallback((url) => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
    previewRef.current = url
    setPreviewUrl(url)
  }, [])
  useEffect(() => () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current) }, [])

  // Is this product customizable, and is there a session to resume? Never generates anything.
  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const a = await customizationApi.availability(product.id)
        if (!alive) return
        setAvailability(a)
        const stored = loadSession(product.id)
        if (!stored) return
        try {
          const s = await customizationApi.get(stored.sessionId, stored.secret)
          if (!alive) return
          setSession({ ...s, secret: stored.secret })
          if (s.hasPreview) setPreview(await fetchPreviewObjectUrl(stored.sessionId, stored.secret))
        } catch {
          clearSession(product.id) // expired or not ours — start fresh, say so quietly
        }
      } catch (e) {
        if (alive) showError(e)
      }
    })()
    return () => { alive = false }
  }, [product.id, setPreview])

  useEffect(() => {
    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight
  }, [session?.turns?.length, busy])

  const remaining = session?.revisions?.remaining ?? availability?.maxRevisions ?? 0
  const canSend = !busy && message.trim().length > 0 && remaining > 0 && !session?.approved

  async function send() {
    if (!canSend) return
    setBusy(true)
    setError(null)
    setErrorDetail(null)
    const text = message.trim()
    try {
      let active = session
      if (!active) {
        const started = await customizationApi.start(product.id)
        saveSession(product.id, { sessionId: started.sessionId, secret: started.secret })
        active = { ...started, secret: started.secret }
        setSession(active)
      }
      const updated = await customizationApi.send(active.sessionId, active.secret, text)
      setSession({ ...updated, secret: active.secret })
      setMessage('')
      setPreview(await fetchPreviewObjectUrl(active.sessionId, active.secret))
    } catch (e) {
      showError(e)
    } finally {
      setBusy(false)
    }
  }

  async function approveAndAdd() {
    if (!session?.hasPreview || busy) return
    setBusy(true)
    setError(null)
    setErrorDetail(null)
    try {
      const approved = await customizationApi.approve(session.sessionId, session.secret)
      // The SAVED design's id, not the in-memory session id: this is what checkout validates and
      // what the order stores. The raw guest token is returned once and kept by this browser only.
      saveGuestToken(approved.customizationId, approved.guestToken)
      // Already signed in? Claim straight away so the design is ready at checkout. If this fails
      // the sign-in step will retry it, so it is not fatal here.
      const token = await getAccessToken().catch(() => null)
      if (token) {
        try {
          await customizationApi.claim(approved.customizationId, approved.guestToken, token)
          clearGuestToken(approved.customizationId)
        } catch {
          /* claimed again at sign-in */
        }
      }
      const thumb = previewUrl ? await makeThumbnail(previewUrl) : null
      const result = addLine({
        type: 'product',
        productId: product.id,
        selection: product.variants?.[0] ? { material: product.variants[0].material, color: product.variants[0].color, size: product.variants[0].size } : undefined,
        quantity: 1,
        customization: {
          id: approved.customizationId,
          summary: approved.summary,
          spec: approved.spec,
          surcharge: approved.surcharge ?? 0,
          thumb,
        },
      })
      if (result.error) { showError(result.error); return }
      clearSession(product.id)
      notify({ title: 'Customized item added to your cart', message: approved.summary, action: { label: 'View cart', to: '/cart' } })
      navigate('/cart')
    } catch (e) {
      showError(e)
    } finally {
      setBusy(false)
    }
  }

  if (availability && !availability.enabled) {
    return (
      <div className="container">
        <Breadcrumbs items={[{ label: 'Shop', to: '/shop' }, { label: product.name, to: `/products/${product.slug}` }, { label: 'Customize' }]} />
        <div className="cz__panel" style={{ marginBlock: 'var(--space-6)' }}>
          <h1 className="section-title">Customization isn’t available for this item</h1>
          <p className="muted">
            {availability.reason === 'provider_not_configured'
              ? 'The design service is not available right now. Please try again later.'
              : 'This product can’t be personalised yet. Browse our other pieces — many can be.'}
          </p>
          <Link to={`/products/${product.slug}`} className="btn btn--outline"><ArrowLeft size={16} aria-hidden="true" /> Back to the product</Link>
        </div>
      </div>
    )
  }

  const spec = session?.spec
  const surcharge = session?.surcharge ?? availability?.surcharge ?? 0

  return (
    <div className="container">
      <Breadcrumbs items={[{ label: 'Shop', to: '/shop' }, { label: product.name, to: `/products/${product.slug}` }, { label: 'Customize' }]} />
      <div className="cz">
        {/* ── Images ─────────────────────────────────────────────── */}
        <section className="cz__panel" aria-labelledby="cz-preview-title">
          <h1 id="cz-preview-title" className="section-title" style={{ marginTop: 0 }}>Customize {product.name}</h1>
          <p className="muted">Describe what you’d like and we’ll show you a preview. No account needed.</p>
          <div className="cz__images">
            <figure className="cz__figure">
              <figcaption className="cz__caption">Original</figcaption>
              <Img name={product.images[0]} alt={product.name} ratio="2 / 3" sizes="(max-width: 900px) 50vw, 25vw" />
            </figure>
            <figure className="cz__figure">
              <figcaption className="cz__caption">Your preview</figcaption>
              {busy && <div className="cz__placeholder"><span><span className="cz__spinner" />Creating your preview…<br />This takes around 10 seconds.</span></div>}
              {!busy && previewUrl && <img src={previewUrl} alt={`Preview of ${product.name} with your customization`} />}
              {!busy && !previewUrl && <div className="cz__placeholder">Your preview will appear here once you describe your design.</div>}
            </figure>
          </div>
          <p className="muted" style={{ fontSize: 'var(--fs-xs)', marginTop: 'var(--space-3)' }}>
            Previews are an artistic impression of your design, not an exact manufacturing proof. The written details below are what we produce from.
          </p>
        </section>

        {/* ── Conversation + spec ────────────────────────────────── */}
        <section className="cz__panel" aria-labelledby="cz-chat-title">
          <h2 id="cz-chat-title" className="cz__caption">Design conversation</h2>

          <div className="cz__chat" ref={chatRef} aria-live="polite">
            {!session?.turns?.length && (
              <div className="cz__msg cz__msg--studio">
                <span className="cz__msg-role">FLONEA Studio</span>
                Tell me what you’d like — for example “Add my initials AA in dark green embroidery on the upper-left corner.”
              </div>
            )}
            {session?.turns?.map((t, i) => (
              <div key={`${t.at}-${i}`} className={`cz__msg cz__msg--${t.role === 'customer' ? 'customer' : 'studio'}`}>
                <span className="cz__msg-role">{t.role === 'customer' ? 'You' : 'FLONEA Studio'}</span>
                {t.text}
              </div>
            ))}
            {busy && <div className="cz__msg cz__msg--studio"><span className="cz__spinner" />Working on it…</div>}
          </div>

          {error && (
            <p className="cz__notice cz__notice--error" role="alert" style={{ marginTop: 'var(--space-3)' }}>
              {error}
              {errorDetail && <span className="cz__notice-detail">{errorDetail}</span>}
            </p>
          )}
          {session?.approved && <p className="cz__notice" style={{ marginTop: 'var(--space-3)' }}>This design is approved and locked.</p>}

          <div className="cz__composer">
            <label htmlFor="cz-msg" className="visually-hidden">Describe your customization</label>
            <textarea
              id="cz-msg"
              className="input"
              value={message}
              maxLength={400}
              placeholder={session?.turns?.length ? 'e.g. Move it to the lower-right corner' : 'e.g. Add the name Sarah in gold script'}
              onChange={(e) => setMessage(e.target.value)}
              disabled={busy || remaining === 0 || session?.approved}
            />
            <div className="cz__actions">
              <button type="button" className="btn" onClick={send} disabled={!canSend}>
                {busy ? <><span className="cz__spinner" />Generating…</> : <><Sparkles size={16} aria-hidden="true" /> {session?.turns?.length ? 'Apply changes' : 'Generate preview'}</>}
              </button>
              <button type="button" className="btn btn--outline" onClick={approveAndAdd} disabled={!session?.hasPreview || busy || session?.approved}>
                <Check size={16} aria-hidden="true" /> Approve &amp; add to cart
              </button>
              <Link to={`/products/${product.slug}`} className="btn btn--ghost">Cancel</Link>
            </div>
            <p className="cz__meta">
              <span>{remaining} of {session?.revisions?.max ?? availability?.maxRevisions ?? 0} revisions left</span>
              {surcharge > 0 && <span>Personalisation adds {formatPrice(surcharge)}</span>}
            </p>
            {remaining === 0 && <p className="cz__notice cz__notice--warn">You’ve used every revision for this design. Approve it, or start again from the product page.</p>}
          </div>

          {spec && (
            <>
              <h2 className="cz__caption" style={{ marginTop: 'var(--space-5)' }}>Your specification</h2>
              <ul className="cz__spec">
                {SPEC_ROWS.filter(([k]) => spec[k]).map(([k, label]) => (
                  <li key={k}><span className="cz__k">{label}</span><span className="cz__v">{pretty(spec[k])}</span></li>
                ))}
                {spec.notes?.length > 0 && <li><span className="cz__k">Also</span><span className="cz__v">{spec.notes.join('; ')}</span></li>}
              </ul>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
