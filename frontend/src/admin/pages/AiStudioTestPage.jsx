/**
 * AI Studio — TEMPORARY provider test page.
 *
 * A deliberately plain harness for evaluating image providers before the real customer-facing
 * experience is designed. It picks a product, shows its original photo, sends an instruction to the
 * backend, and displays the returned preview side by side.
 *
 * The preview is held in memory only: nothing is uploaded, stored, or allowed to replace a product
 * photo. The backend enforces the generation budget — this page only reports it.
 */
import { useEffect, useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import Img from '../../components/ui/Img.jsx'
import { useStore } from '../../store/hooks.js'
import { adminRequest } from '../../lib/api.js'
import { Card, DemoNote, PageHeader, SelectField, TextField } from '../components/ui.jsx'

const DEFAULT_REQUEST = 'Add elegant embroidery with the initials AA in dark green thread on the upper-left corner. Preserve the original product shape, fabric, texture, background and camera angle.'

export default function AiStudioTestPage() {
  const { data } = useStore()
  const products = useMemo(() => (data.products ?? []).filter((p) => p.status === 'active' && (p.images ?? []).length), [data.products])

  const [productId, setProductId] = useState('')
  const [provider, setProvider] = useState('cloudflare')
  const [request, setRequest] = useState(DEFAULT_REQUEST)
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)

  // Provider configuration + remaining budget, read once on open.
  useEffect(() => {
    let alive = true
    adminRequest('/ai/status')
      .then((s) => alive && setStatus(s))
      .catch((e) => alive && setError({ message: e.message }))
    return () => {
      alive = false
    }
  }, [])

  // Default to the first product without syncing state in an effect.
  const selectedId = productId || products[0]?.id || ''
  const product = products.find((p) => p.id === selectedId)
  const remaining = status?.generations?.remaining ?? null
  const providerInfo = status?.providers?.[provider]
  const blocked = busy || !product || !request.trim() || remaining === 0 || providerInfo?.configured === false

  async function generate() {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      // One request, one click. No retry, no polling, no background work.
      const res = await adminRequest('/ai/customize', { method: 'POST', body: { productId: selectedId, request: request.trim(), provider }, timeoutMs: 180000 })
      setResult(res)
      setStatus((s) => (s ? { ...s, generations: res.generations } : s))
    } catch (e) {
      setError({ message: e.message, code: e.code, detail: e.details?.detail })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        title="AI Studio — provider test"
        description="Temporary harness for evaluating image providers. Previews are never saved and never replace product photos."
      />

      <DemoNote tone={remaining === 0 ? 'warn' : 'info'}>
        {status
          ? `Provider: ${provider} (${providerInfo?.configured ? `configured · ${providerInfo.model}` : 'NOT configured'}). ${
              status.generations.unlimited
                ? `Test generations used ${status.generations.used} — no local cap (the provider's own quota and billing still apply).`
                : `Test generations used ${status.generations.used}/${status.generations.max} — ${status.generations.remaining} remaining. The limit is enforced by the server.`
            }`
          : 'Checking provider status…'}
      </DemoNote>

      <Card title="Request">
        <div className="adm-form-grid">
          <SelectField
            label="Product"
            value={selectedId}
            onChange={setProductId}
            options={products.map((p) => ({ value: p.id, label: p.name }))}
          />
          <SelectField
            label="Provider"
            value={provider}
            onChange={setProvider}
            options={Object.keys(status?.providers ?? { cloudflare: 1 }).map((id) => ({
              value: id,
              label: `${id}${status?.providers?.[id]?.configured ? '' : ' (not configured)'}`,
            }))}
          />
        </div>
        <TextField label="Customization instruction" value={request} onChange={setRequest} multiline rows={4} hint="Max 600 characters." />
        <div className="adm-inline" style={{ marginTop: '0.75rem' }}>
          <button type="button" className="btn" onClick={generate} disabled={blocked}>
            <Sparkles size={16} aria-hidden="true" /> {busy ? 'Generating…' : 'Generate preview'}
          </button>
          {remaining === 0 && <span className="muted">Test limit reached — restart the backend to reset.</span>}
        </div>
      </Card>

      {error && (
        <Card title="Request failed">
          <p role="alert" style={{ margin: 0 }}>
            {error.message}
          </p>
          {error.code && <p className="muted" style={{ marginBottom: 0 }}>Code: {error.code}</p>}
          {error.detail && <p className="muted" style={{ marginBottom: 0 }}>Provider detail: {error.detail}</p>}
        </Card>
      )}

      <Card title="Original vs generated preview">
        <div className="adm-grid adm-grid--2">
          <figure style={{ margin: 0 }}>
            <figcaption className="muted" style={{ marginBottom: '0.5rem' }}>Original product photo</figcaption>
            {product ? <Img name={product.images[0]} alt={product.name} ratio="2 / 3" sizes="(max-width: 760px) 100vw, 40vw" /> : <p className="muted">No product selected.</p>}
          </figure>
          <figure style={{ margin: 0 }}>
            <figcaption className="muted" style={{ marginBottom: '0.5rem' }}>
              {busy ? 'Generating…' : result ? `Generated by ${result.provider} · ${result.model} · ${result.ms} ms` : 'Generated preview'}
            </figcaption>
            {busy && <div className="adm-card adm-empty"><p className="muted">Contacting the provider. This can take up to a minute.</p></div>}
            {!busy && result && (
              <img
                src={`data:${result.preview.mimeType};base64,${result.preview.dataBase64}`}
                alt="AI generated preview — not a manufacturing proof"
                style={{ width: '100%', borderRadius: 6, display: 'block' }}
              />
            )}
            {!busy && !result && <div className="adm-card adm-empty"><p className="muted">Nothing generated yet.</p></div>}
          </figure>
        </div>
        {result && (
          <details style={{ marginTop: '1rem' }}>
            <summary className="muted">Request details</summary>
            <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{result.instruction}</p>
            <p className="muted">
              Reference sent: {result.reference ? `${result.reference.width}×${result.reference.height}px, ${Math.round(result.reference.bytes / 1024)} KB` : 'n/a'} ·
              Preview: {Math.round(result.preview.bytes / 1024)} KB
            </p>
          </details>
        )}
      </Card>
    </>
  )
}
