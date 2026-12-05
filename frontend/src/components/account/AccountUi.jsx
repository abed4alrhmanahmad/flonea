import { useId, useState } from 'react'
import { CircleAlert, CircleCheck, Eye, EyeOff, Info } from 'lucide-react'
import { statusLabel } from '../../lib/orderStatus.js'

/** Centred card for the sign-in, registration and password pages. */
export function AuthShell({ eyebrow, title, intro, children, footer }) {
  return (
    <div className="container auth">
      <div className="auth__card">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="auth__title">{title}</h1>
        {intro && <p className="auth__intro muted">{intro}</p>}
        {children}
      </div>
      {footer && <div className="auth__footer">{footer}</div>}
    </div>
  )
}

/** Labelled input with hint and error, wired for screen readers. */
export function FormField({ label, error, hint, optional, children, id: givenId }) {
  const autoId = useId()
  const id = givenId ?? autoId
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {optional && <span className="muted"> (optional)</span>}
      </label>
      {children({ id, 'aria-invalid': Boolean(error), 'aria-describedby': describedBy })}
      {hint && !error && <span className="field-hint" id={`${id}-hint`}>{hint}</span>}
      {error && (
        <span className="field-error" id={`${id}-error`}>
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </span>
      )}
    </div>
  )
}

/** Password input with a show / hide toggle. */
export function PasswordInput({ autoComplete = 'current-password', ...props }) {
  const [visible, setVisible] = useState(false)
  return (
    <span className="password-input">
      <input className="input" type={visible ? 'text' : 'password'} autoComplete={autoComplete} spellCheck={false} {...props} />
      <button type="button" className="password-input__toggle" onClick={() => setVisible((v) => !v)} aria-label={visible ? 'Hide password' : 'Show password'} aria-pressed={visible}>
        {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
      </button>
    </span>
  )
}

/** Form-level message: tone 'error' | 'success' | 'info'. */
export function FormAlert({ tone = 'error', children }) {
  if (!children) return null
  const Icon = tone === 'error' ? CircleAlert : tone === 'success' ? CircleCheck : Info
  return (
    <div className={`form-alert form-alert--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={16} aria-hidden="true" />
      <div>{children}</div>
    </div>
  )
}

export function StatusBadge({ status }) {
  return <span className={`order-badge order-badge--${status}`}>{statusLabel(status)}</span>
}

/** Inline loading state for account sections. */
export function Loading({ label = 'Loading…' }) {
  return (
    <div className="account-loading" role="status" aria-live="polite">
      <span className="account-loading__dot" aria-hidden="true" />
      {label}
    </div>
  )
}
