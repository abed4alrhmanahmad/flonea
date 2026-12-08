/**
 * Admin → AI Studio.
 *
 * Two jobs: configure AI customization per product (what customers may ask for), and a provider
 * test harness for evaluating image models.
 *
 * Settings are saved through their own endpoint, deliberately NOT folded into the product save:
 * they live in store content, and keeping them separate means a settings change can never put a
 * product's own save transaction at risk.
 */
import { useEffect, useMemo, useState } from 'react'
import Img from '../../components/ui/Img.jsx'
import { useStore } from '../../store/hooks.js'
import { adminRequest } from '../../lib/api.js'
import { useToast } from '../../context/ToastContext.jsx'
import { Link } from 'react-router-dom'
import '../../styles/customize.css'
import { Card, DemoNote, NumberField, PageHeader, SelectField, Toggle } from '../components/ui.jsx'

const OPTION_SETS = {
  types: ['embroidery', 'monogram', 'print'],
  colors: ['gold', 'silver', 'white', 'ivory', 'beige', 'dark-green', 'sage', 'navy', 'blush', 'charcoal', 'black'],
  placements: ['upper-left', 'upper-right', 'lower-left', 'lower-right', 'centre', 'edge'],
  fonts: ['script', 'serif', 'sans', 'monogram'],
}
const BLANK = { enabled: false, types: ['embroidery'], colors: ['gold', 'ivory'], placements: ['upper-left', 'lower-right'], fonts: ['script'], maxTextLength: 20, maxRevisions: 5, surcharge: 0 }

export default function AiStudioPage() {
  const { data } = useStore()
  const { notify } = useToast()
  const products = useMemo(() => (data.products ?? []).filter((p) => (p.images ?? []).length), [data.products])

  const [productId, setProductId] = useState('')
  const selectedId = productId || products[0]?.id || ''
  const product = products.find((p) => p.id === selectedId)

  const [config, setConfig] = useState(BLANK)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState(null)
  const [source, setSource] = useState(null)
  const [devBusy, setDevBusy] = useState(false)

  // Current settings for the selected product come from the public availability endpoint, which is
  // the same source customers see — so the admin screen can never disagree with the storefront.
  useEffect(() => {
    if (!selectedId) return undefined
    let alive = true
    fetch(`/api/customization/availability/${encodeURIComponent(selectedId)}`)
      .then((r) => r.json())
      .then((a) => {
        if (!alive || !a?.options) return
        setSource(a.source ?? null)
        setConfig((c) => ({
          ...c,
          enabled: Boolean(a.enabled),
          types: a.options.types ?? c.types,
          colors: a.options.colors ?? c.colors,
          placements: a.options.placements ?? c.placements,
          fonts: a.options.fonts ?? c.fonts,
          maxTextLength: a.options.maxTextLength ?? c.maxTextLength,
          maxRevisions: a.maxRevisions ?? c.maxRevisions,
          surcharge: a.surcharge ?? c.surcharge,
        }))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [selectedId])

  useEffect(() => {
    let alive = true
    adminRequest('/ai/status').then((s) => alive && setStatus(s)).catch(() => {})
    return () => { alive = false }
  }, [])

  const toggleOption = (key, value) =>
    setConfig((c) => ({ ...c, [key]: c[key].includes(value) ? c[key].filter((v) => v !== value) : [...c[key], value] }))

  /** Dev-only: flips the product on in the backend's memory. Nothing is written to the database. */
  async function devOverride(enabled) {
    setDevBusy(true)
    try {
      const a = enabled
        ? await adminRequest(`/ai-studio/products/${encodeURIComponent(selectedId)}/dev-override`, { method: 'PUT', body: { config: { enabled: true } } })
        : await adminRequest(`/ai-studio/products/${encodeURIComponent(selectedId)}/dev-override`, { method: 'DELETE' })
      setSource(a.source ?? null)
      setConfig((c) => ({ ...c, enabled: Boolean(a.enabled) }))
      notify({ title: enabled ? 'Enabled locally for testing' : 'Local override cleared', message: 'In memory only — nothing was saved to the database.' })
    } catch (e) {
      notify({ tone: 'error', title: 'Couldn’t change the local override', message: e.message })
    } finally {
      setDevBusy(false)
    }
  }

  async function save() {
    setSaving(true)
    try {
      await adminRequest(`/ai-studio/products/${encodeURIComponent(selectedId)}`, {
        method: 'PUT',
        body: { config, message: `${config.enabled ? 'Enabled' : 'Disabled'} AI customization for ${product?.name ?? selectedId}.` },
      })
      notify({ title: `AI customization ${config.enabled ? 'enabled' : 'disabled'}`, message: product?.name ?? selectedId })
    } catch (e) {
      notify({ tone: 'error', title: 'Couldn’t save', message: e.message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader title="AI Studio" description="Choose which products customers may personalise, and what they can ask for." />
      <DemoNote>
        {status
          ? `Provider: ${status.defaultProvider} · ${status.providers?.[status.defaultProvider]?.model ?? 'unknown model'}. Previews are generated on demand, never stored, and never replace product photos.`
          : 'Checking provider status…'}
      </DemoNote>

      <Card title="Product customization settings">
        <div className="adm-form-grid">
          <SelectField label="Product" value={selectedId} onChange={setProductId} options={products.map((p) => ({ value: p.id, label: p.name }))} />
          <div className="adm-field">
            <span className="adm-field__label">Status</span>
            <Toggle
              checked={config.enabled}
              onChange={(v) => setConfig((c) => ({ ...c, enabled: v }))}
              label="Customers can personalise this product"
              description="Off by default. The Customize with AI button only appears when this is on."
            />
          </div>
        </div>

        {product && (
          <div className="adm-inline" style={{ alignItems: 'center', gap: '0.75rem', margin: '0.75rem 0' }}>
            <div style={{ width: 56 }}><Img name={product.images[0]} alt="" ratio="1 / 1" sizes="56px" /></div>
            <span className="muted">{product.name}</span>
          </div>
        )}

        {Object.entries(OPTION_SETS).map(([key, values]) => (
          <fieldset key={key} className="adm-fieldset" style={{ marginTop: '0.75rem' }}>
            <legend className="adm-field__label" style={{ textTransform: 'capitalize' }}>{key}</legend>
            <div className="adm-check-grid">
              {values.map((v) => (
                <label key={v} style={{ display: 'inline-flex', gap: '0.35rem', alignItems: 'center', fontSize: 'var(--fs-sm)' }}>
                  <input type="checkbox" checked={config[key].includes(v)} onChange={() => toggleOption(key, v)} />
                  {v.replace(/-/g, ' ')}
                </label>
              ))}
            </div>
          </fieldset>
        ))}

        <div className="adm-form-grid--3 adm-form-grid" style={{ marginTop: '0.75rem' }}>
          <NumberField label="Max text length" value={config.maxTextLength} onChange={(v) => setConfig((c) => ({ ...c, maxTextLength: Number(v) }))} min="1" max="60" step="1" />
          <NumberField label="Max revisions per session" value={config.maxRevisions} onChange={(v) => setConfig((c) => ({ ...c, maxRevisions: Number(v) }))} min="1" max="20" step="1" hint="Each revision costs one image generation." />
          <NumberField label="Customization surcharge" value={config.surcharge} onChange={(v) => setConfig((c) => ({ ...c, surcharge: Number(v) }))} min="0" step="1" hint="Added to the line price. Validated on the server." />
        </div>

        {import.meta.env.DEV && (
          <div className="cz__notice" style={{ marginTop: '1rem' }}>
            <strong>Local testing override</strong>
            <p className="muted" style={{ margin: '0.25rem 0 0.6rem' }}>
              Switches this product on in the running backend&rsquo;s memory so you can try the customer journey.
              Nothing is written to the database, it is never available in production, and it disappears when the
              backend restarts.{source ? ` Current source: ${source}.` : ''}
            </p>
            <div className="adm-inline" style={{ gap: '0.5rem' }}>
              <button type="button" className="btn btn--sm" onClick={() => devOverride(true)} disabled={devBusy || !selectedId}>
                Enable locally (temporary)
              </button>
              <button type="button" className="btn btn--sm btn--outline" onClick={() => devOverride(false)} disabled={devBusy || !selectedId}>
                Clear override
              </button>
            </div>
          </div>
        )}

        <div className="adm-inline" style={{ marginTop: '1rem', gap: '0.75rem', alignItems: 'center' }}>
          <button type="button" className="btn" onClick={save} disabled={saving || !selectedId}>
            {saving ? 'Saving…' : 'Save customization settings'}
          </button>
          <Link to="/admin/ai-studio/test" className="adm-link">Open the provider test harness</Link>
        </div>
      </Card>

    </>
  )
}
