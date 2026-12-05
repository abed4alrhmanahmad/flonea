import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert, ImagePlus, Link2, Upload } from 'lucide-react'
import Drawer from '../../components/ui/Drawer.jsx'
import Img from '../../components/ui/Img.jsx'
import { isImageRef, isImageUrl } from '../../data/images.js'
import { MAX_UPLOAD_BYTES, UPLOAD_TYPES, uploadAdminImage } from '../../lib/api.js'

/** Same check as the API (which re-checks the real type from the file's bytes). */
function uploadProblem(file) {
  if (!file) return 'Please choose an image.'
  if (!UPLOAD_TYPES.includes(file.type)) return `“${file.name}” isn’t a supported image. Please choose a JPG, PNG, WebP, GIF or AVIF image.`
  if (file.size > MAX_UPLOAD_BYTES) return `“${file.name}” is larger than 50 MB. Please choose a smaller image.`
  return ''
}

const kb = (bytes) => (bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

function UploadPanel({ multiple, onUploaded, onDone }) {
  const inputId = useId()
  const inputRef = useRef(null)
  const [items, setItems] = useState([]) // { name, size, preview, progress, state: 'waiting'|'uploading'|'done'|'error', error }
  const [busy, setBusy] = useState(false)
  const previews = useRef([])

  // Free the local previews when the dialog closes.
  useEffect(() => () => previews.current.forEach((url) => URL.revokeObjectURL(url)), [])

  const choose = async (fileList) => {
    const files = [...(fileList ?? [])].slice(0, multiple ? 20 : 1)
    if (!files.length) return
    const next = files.map((f) => ({ name: f.name, size: f.size, preview: URL.createObjectURL(f), progress: 0, state: uploadProblem(f) ? 'error' : 'waiting', error: uploadProblem(f) }))
    previews.current.push(...next.map((it) => it.preview))
    setItems(next)
    setBusy(true)
    let uploaded = 0
    for (let i = 0; i < files.length; i++) {
      if (next[i].state === 'error') continue
      const patch = (p) => setItems((list) => list.map((it, k) => (k === i ? { ...it, ...p } : it)))
      patch({ state: 'uploading' })
      try {
        const image = await uploadAdminImage(files[i], { onProgress: (progress) => patch({ progress }) })
        patch({ state: 'done', progress: 1 })
        onUploaded(image.url)
        uploaded++
      } catch (error) {
        patch({ state: 'error', error: error.message })
      }
    }
    setBusy(false)
    if (inputRef.current) inputRef.current.value = ''
    // Everything worked: close. Otherwise keep the dialog open so the errors can be read.
    if (uploaded && uploaded === files.length) onDone()
  }

  return (
    <div className="adm-upload">
      <label htmlFor={inputId} className={`adm-upload__drop ${busy ? 'is-busy' : ''}`}>
        <Upload size={22} aria-hidden="true" />
        <strong>{multiple ? 'Choose images from your device' : 'Choose an image from your device'}</strong>
        <span className="adm-field__hint">JPG, PNG, WebP, GIF or AVIF · up to 50 MB{multiple ? ' each' : ''}. On a phone or tablet you can pick from your photos.</span>
      </label>
      <input
        ref={inputRef}
        id={inputId}
        className="visually-hidden"
        type="file"
        accept={UPLOAD_TYPES.join(',')}
        multiple={multiple}
        disabled={busy}
        onChange={(e) => choose(e.target.files)}
      />
      {items.length > 0 && (
        <ul className="adm-upload__list" role="list" aria-live="polite">
          {items.map((it, i) => (
            <li key={i} className={`adm-upload__item is-${it.state}`}>
              <img src={it.preview} alt="" className="adm-upload__thumb" />
              <span className="adm-upload__info">
                <span className="adm-upload__name">{it.name}</span>
                <span className="adm-field__hint">{kb(it.size)}</span>
                {it.state === 'uploading' && it.progress >= 1 && <span className="adm-field__hint">Optimizing for desktop and mobile…</span>}
                {it.state === 'uploading' && it.progress < 1 && (
                  <span className="adm-upload__bar" role="progressbar" aria-label={`Uploading ${it.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(it.progress * 100)}>
                    <span style={{ width: `${Math.round(it.progress * 100)}%` }} />
                  </span>
                )}
                {it.state === 'waiting' && <span className="adm-field__hint">Waiting…</span>}
                {it.state === 'done' && <span className="adm-upload__ok">Uploaded</span>}
                {it.state === 'error' && (
                  <span className="adm-field__error">
                    <CircleAlert size={13} aria-hidden="true" /> {it.error} The current image has not been changed.
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function UrlPanel({ onSelect }) {
  const urlId = useId()
  const [url, setUrl] = useState('')
  const [checked, setChecked] = useState({ url: '', state: 'idle' }) // idle | loading | ok | broken
  const [error, setError] = useState('')

  const preview = (e) => {
    e?.preventDefault()
    const value = url.trim()
    if (!isImageUrl(value)) {
      setError('Enter an https:// image address or a site path starting with “/”.')
      return
    }
    setError('')
    setChecked({ url: value, state: 'loading' })
  }

  return (
    <form className="adm-image-dialog__url" onSubmit={preview} noValidate>
      <label htmlFor={urlId} className="adm-field__label">
        <Link2 size={14} aria-hidden="true" /> Image URL
      </label>
      <div className="adm-inline">
        <input
          id={urlId}
          className="input"
          inputMode="url"
          placeholder="https://example.com/photo.jpg"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value)
            setError('')
            setChecked({ url: '', state: 'idle' })
          }}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={`${urlId}-hint`}
        />
        <button type="submit" className="btn btn--light btn--sm">
          Preview
        </button>
      </div>
      <span id={`${urlId}-hint`} className={error ? 'adm-field__error' : 'adm-field__hint'}>
        {error || 'The image stays where it is — only its address is saved. External sites must allow their images to be shown elsewhere.'}
      </span>
      {checked.state !== 'idle' && (
        <div className="adm-url-preview">
          <img
            src={checked.url}
            alt="Preview"
            onLoad={() => setChecked((c) => ({ ...c, state: 'ok' }))}
            onError={() => setChecked((c) => ({ ...c, state: 'broken' }))}
            style={{ display: checked.state === 'broken' ? 'none' : undefined }}
          />
          {checked.state === 'loading' && <span className="adm-field__hint">Loading preview…</span>}
          {checked.state === 'broken' && (
            <span className="adm-field__error">
              <CircleAlert size={13} aria-hidden="true" /> No image could be loaded from this address. Check the link, or upload the image instead.
            </span>
          )}
          {checked.state === 'ok' && (
            <button type="button" className="btn btn--sm" onClick={() => onSelect(checked.url)}>
              Use this image
            </button>
          )}
        </div>
      )}
    </form>
  )
}

/**
 * The two ways to add an image anywhere in the Admin: upload from the device (stored in Supabase Storage
 * through the API, saved as its https:// address) or use an image URL. `multiple`: several uploads at once.
 */
export function ImageSourceDialog({ open, onClose, onSelect, title = 'Add an image', multiple = false }) {
  const [mode, setMode] = useState('upload')
  return (
    <Drawer open={open} onClose={onClose} title={title} side="center" className="adm-image-dialog">
      <div className="adm-segmented" role="tablist" aria-label="Image source">
        <button type="button" role="tab" aria-selected={mode === 'upload'} className={mode === 'upload' ? 'is-active' : ''} onClick={() => setMode('upload')}>
          <Upload size={15} aria-hidden="true" /> Upload from device
        </button>
        <button type="button" role="tab" aria-selected={mode === 'url'} className={mode === 'url' ? 'is-active' : ''} onClick={() => setMode('url')}>
          <Link2 size={15} aria-hidden="true" /> Use an image URL
        </button>
      </div>
      {/* Remounted when reopened, so an old selection or error is never shown again. */}
      {open && (mode === 'upload' ? <UploadPanel multiple={multiple} onUploaded={onSelect} onDone={onClose} /> : <UrlPanel onSelect={(ref) => { onSelect(ref); onClose() }} />)}
    </Drawer>
  )
}

/** A single image field: preview + upload / URL / remove. */
export default function ImagePicker({ label, value, onChange, hint, error, allowEmpty = false }) {
  const [open, setOpen] = useState(false)
  const valid = isImageRef(value)
  return (
    <div className={`adm-field adm-image-field ${error ? 'has-error' : ''}`}>
      <span className="adm-field__label">{label}</span>
      <div className="adm-image-field__row">
        <span className="adm-image-field__preview">{valid ? <Img name={value} alt="" ratio="4 / 3" sizes="160px" /> : <span className="adm-image-field__empty">No image</span>}</span>
        <span className="adm-image-field__meta">
          <code className="adm-code">{value || '—'}</code>
          <span className="adm-inline">
            <button type="button" className="btn btn--light btn--sm" onClick={() => setOpen(true)}>
              <ImagePlus size={14} aria-hidden="true" /> {value ? 'Replace image' : 'Add image'}
            </button>
            {allowEmpty && value && (
              <button type="button" className="text-btn" onClick={() => onChange('')}>
                Remove
              </button>
            )}
          </span>
        </span>
      </div>
      {hint && !error && <span className="adm-field__hint">{hint}</span>}
      {error && <span className="adm-field__error">{error}</span>}
      <ImageSourceDialog
        open={open}
        title={`${label}: add an image`}
        onClose={() => setOpen(false)}
        onSelect={(ref) => {
          onChange(ref)
          setOpen(false)
        }}
      />
    </div>
  )
}
