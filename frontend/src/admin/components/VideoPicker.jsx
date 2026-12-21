import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, Film, RefreshCw, Trash2, Upload, X } from 'lucide-react'
import { uploadAdminVideo } from '../../lib/api.js'
import { DEFAULT_HERO_VIDEO, MAX_VIDEO_BYTES, VIDEO_UPLOAD_TYPES, isHeroVideoUrl } from '../../lib/heroMode.js'
import { useConfirm } from './ConfirmContext.jsx'

/**
 * The homepage hero video (Admin → Content → Hero). One video at a time:
 *
 *   choose a file → it is checked (MP4/WebM, ≤ 50 MB) and previewed here, from the device, before anything
 *   is sent → "Upload this video" (progress, can be cancelled) → the new video becomes part of the draft
 *   → the page's "Save content" puts it live.
 *
 * The same file is never uploaded twice: its SHA-256 is compared with the current video and with every
 * video uploaded during this visit. Replacing uploads a new file and leaves the old one in storage; Remove
 * only clears the setting (the file stays in storage, so nothing is lost). The API re-checks everything.
 */

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

function videoProblem(file) {
  if (!file) return 'Please choose a video.'
  if (!VIDEO_UPLOAD_TYPES.includes(file.type)) return `“${file.name}” isn’t a supported video. Please choose an MP4 (or WebM) video.`
  if (file.size > MAX_VIDEO_BYTES) return `“${file.name}” is ${mb(file.size)} — larger than 50 MB. Please export a shorter or smaller version (a few MB is ideal).`
  if (file.size === 0) return `“${file.name}” is empty. Please choose the file again.`
  return ''
}

async function sha256(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Uploaded videos of this visit, by SHA-256: choosing one of them again reuses it instead of re-uploading. */
const uploadedThisVisit = new Map()

export default function VideoPicker({ value, onChange, error }) {
  const inputId = useId()
  const inputRef = useRef(null)
  const abortRef = useRef(null)
  const confirm = useConfirm()
  // { file, preview, sha256 } chosen and checked, waiting for "Upload this video"
  const [pending, setPending] = useState(null)
  // 'idle' | 'checking' | 'uploading'
  const [state, setState] = useState('idle')
  const [progress, setProgress] = useState(0)
  const [message, setMessage] = useState(null) // { tone: 'ok' | 'error' | 'info', text }
  const current = isHeroVideoUrl(value?.src) ? value : null

  // Free the local preview when it is replaced or the editor closes; cancel an upload in flight.
  useEffect(() => () => pending?.preview && URL.revokeObjectURL(pending.preview), [pending])
  useEffect(() => () => abortRef.current?.abort(), [])

  const reset = () => {
    setPending(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const choose = async (file) => {
    setMessage(null)
    if (!file) return
    const problem = videoProblem(file)
    if (problem) {
      reset()
      return setMessage({ tone: 'error', text: problem })
    }
    setState('checking')
    try {
      const hash = await sha256(file)
      if (current?.sha256 && hash === current.sha256) {
        reset()
        return setMessage({ tone: 'info', text: 'This is the same video that is already set for the hero — nothing to upload.' })
      }
      setPending({ file, sha256: hash, preview: URL.createObjectURL(file) })
    } catch {
      reset()
      setMessage({ tone: 'error', text: 'This file couldn’t be read. Please choose it again.' })
    } finally {
      setState('idle')
    }
  }

  const upload = async () => {
    if (!pending) return
    const { file, sha256: hash } = pending
    const reused = uploadedThisVisit.get(hash)
    if (reused) {
      onChange(reused)
      reset()
      return setMessage({ tone: 'ok', text: 'This video was already uploaded during this visit, so it was reused (not uploaded again). Press “Save content” to put it live.' })
    }
    const controller = new AbortController()
    abortRef.current = controller
    setState('uploading')
    setProgress(0)
    try {
      const video = await uploadAdminVideo(file, { onProgress: setProgress, signal: controller.signal })
      const saved = { src: video.url, name: file.name.slice(0, 200), type: video.type, bytes: video.bytes, sha256: video.sha256 || hash, uploadedAt: new Date().toISOString() }
      uploadedThisVisit.set(saved.sha256, saved)
      onChange(saved)
      reset()
      setMessage({ tone: 'ok', text: 'Video uploaded. Check the preview, then press “Save content” to put it live.' })
    } catch (err) {
      setMessage({ tone: err.code === 'aborted' ? 'info' : 'error', text: err.message })
    } finally {
      abortRef.current = null
      setState('idle')
    }
  }

  const remove = async () => {
    const ok = await confirm({
      title: 'Remove the hero video?',
      message: 'The hero will no longer use this video once you save. The file itself stays in storage, so nothing is lost — you can upload it again at any time. If Video Hero is selected, choose Image Slideshow before saving.',
      confirmLabel: 'Remove video',
      tone: 'danger',
    })
    if (!ok) return
    onChange({ ...DEFAULT_HERO_VIDEO })
    setMessage({ tone: 'info', text: 'Video removed from the hero. Press “Save content” to apply.' })
  }

  const busy = state !== 'idle'

  return (
    <div className="adm-video">
      {current ? (
        <div className="adm-video__current">
          <video className="adm-video__player" src={current.src} controls muted playsInline preload="metadata" aria-label="Current hero video" />
          <dl className="adm-video__meta">
            <div>
              <dt>Status</dt>
              <dd className="adm-video__ok">
                <CircleCheck size={14} aria-hidden="true" /> Video set
              </dd>
            </div>
            {current.name && (
              <div>
                <dt>File</dt>
                <dd>{current.name}</dd>
              </div>
            )}
            {current.bytes > 0 && (
              <div>
                <dt>Size</dt>
                <dd>
                  {mb(current.bytes)} · {current.type === 'video/webm' ? 'WebM' : 'MP4'}
                </dd>
              </div>
            )}
            {current.uploadedAt && (
              <div>
                <dt>Uploaded</dt>
                <dd>{new Date(current.uploadedAt).toLocaleString()}</dd>
              </div>
            )}
          </dl>
        </div>
      ) : (
        <p className="adm-video__empty">
          <Film size={18} aria-hidden="true" /> No video uploaded yet.
        </p>
      )}

      {pending ? (
        <div className="adm-video__pending">
          <p className="adm-video__label">Preview of the chosen file (not uploaded yet)</p>
          <video className="adm-video__player" src={pending.preview} controls muted playsInline autoPlay loop aria-label={`Preview of ${pending.file.name}`} />
          <p className="adm-field__hint">
            {pending.file.name} · {mb(pending.file.size)}
          </p>
          {state === 'uploading' ? (
            <div className="adm-video__progress">
              <span className="adm-upload__bar" role="progressbar" aria-label={`Uploading ${pending.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
              <span className="adm-field__hint">{progress >= 1 ? 'Saving to storage…' : `Uploading… ${Math.round(progress * 100)}%`}</span>
              <button type="button" className="btn btn--sm btn--outline" onClick={() => abortRef.current?.abort()}>
                <X size={14} aria-hidden="true" /> Cancel upload
              </button>
            </div>
          ) : (
            <div className="adm-video__actions">
              <button type="button" className="btn btn--sm" onClick={upload}>
                <Upload size={14} aria-hidden="true" /> Upload this video
              </button>
              <button type="button" className="btn btn--sm btn--outline" onClick={reset}>
                Choose a different file
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="adm-video__actions">
          <input
            ref={inputRef}
            id={inputId}
            tabIndex={-1}
            aria-label="Choose a hero video"
            type="file"
            accept={VIDEO_UPLOAD_TYPES.join(',')}
            className="visually-hidden"
            disabled={busy}
            onChange={(e) => choose(e.target.files?.[0])}
          />
          <button type="button" className={`btn btn--sm ${current ? 'btn--outline' : ''}`} disabled={busy} onClick={() => inputRef.current?.click()}>
            {current ? <RefreshCw size={14} aria-hidden="true" /> : <Upload size={14} aria-hidden="true" />}
            {state === 'checking' ? 'Checking the file…' : current ? 'Replace video' : 'Upload video'}
          </button>
          {current && (
            <button type="button" className="btn btn--sm btn--outline adm-video__remove" onClick={remove} disabled={busy}>
              <Trash2 size={14} aria-hidden="true" /> Remove video
            </button>
          )}
        </div>
      )}

      <p className="adm-field__hint">MP4 (H.264) recommended, or WebM · up to 50 MB. A short loop of a few MB loads fastest for customers. It plays muted, looping and without controls on the homepage.</p>
      {message && (
        <p className={`adm-video__msg is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
          {message.tone === 'error' ? <CircleAlert size={14} aria-hidden="true" /> : <CircleCheck size={14} aria-hidden="true" />}
          <span>{message.text}</span>
        </p>
      )}
      {error && <p className="adm-field__error">{error}</p>}
    </div>
  )
}
