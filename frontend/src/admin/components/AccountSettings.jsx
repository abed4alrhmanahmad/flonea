/**
 * The signed-in admin's own sign-in details, shown at the top of Admin → Settings: the sign-in email
 * and the password. Every change goes through the API, which verifies the admin session and re-checks
 * the current password with Supabase Auth. Passwords live only in these forms' state while typing.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { CircleAlert, CircleCheck, CircleDashed, Eye, EyeOff, Info, KeyRound, LoaderCircle, Mail, TriangleAlert } from 'lucide-react'
import { useAdminAuth } from '../auth/AdminAuthContext.jsx'
import { clearAdminAuthLink, readAdminAuthLink } from '../auth/apiAuthProvider.js'
import { adminPasswordChecks, validateEmailChange, validatePasswordChange } from '../lib/account.js'
import { apiFieldErrors } from '../../lib/validation.js'
import { Card, Field, TextField } from './ui.jsx'

const NOTICE_ICONS = { success: CircleCheck, warning: TriangleAlert, danger: CircleAlert, info: Info }

/** Result of a change: success, waiting for confirmation, or an error ('info' is the plain note). */
function Notice({ notice }) {
  if (!notice) return null
  const Icon = NOTICE_ICONS[notice.tone] ?? Info
  return (
    <p className={notice.tone === 'info' ? 'adm-note' : `adm-note adm-note--${notice.tone}`} role={notice.tone === 'danger' ? 'alert' : undefined}>
      <Icon size={15} aria-hidden="true" />
      <span>{notice.text}</span>
    </p>
  )
}

/** Password input with a show/hide control (the same control as the Admin sign-in). */
function PasswordField({ label, value, onChange, error, hint, autoComplete, describedBy }) {
  const [shown, setShown] = useState(false)
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, fieldDescribedBy, invalid) => (
        <span className="adm-password">
          <input
            id={id}
            className="input"
            type={shown ? 'text' : 'password'}
            autoComplete={autoComplete}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-describedby={[fieldDescribedBy, describedBy].filter(Boolean).join(' ') || undefined}
            aria-invalid={invalid || undefined}
            aria-required="true"
            maxLength={200}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="adm-password__toggle"
            onClick={() => setShown((v) => !v)}
            aria-label={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            aria-pressed={shown}
            aria-controls={id}
          >
            {shown ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
          </button>
        </span>
      )}
    </Field>
  )
}

/** Live checklist of the password rules (also the new-password field's description). */
function PasswordRules({ id, password }) {
  return (
    <ul className="adm-pw-rules" id={id}>
      {adminPasswordChecks(password).map((rule) => (
        <li key={rule.id} className={rule.met ? 'is-met' : undefined}>
          {rule.met ? <CircleCheck size={13} aria-hidden="true" /> : <CircleDashed size={13} aria-hidden="true" />}
          <span>{rule.label}</span>
          <span className="visually-hidden">{rule.met ? '(met)' : '(not met yet)'}</span>
        </li>
      ))}
    </ul>
  )
}

/** Puts the cursor in the first field with an error once it has rendered. */
const focusFirstError = (form) => requestAnimationFrame(() => form?.querySelector('[aria-invalid="true"]')?.focus())

function EmailCard() {
  const { session, provider } = useAdminAuth()
  const formRef = useRef(null)
  const empty = { email: '', confirmEmail: '', currentPassword: '' }
  const [account, setAccount] = useState(() => ({ email: session?.email ?? '', pendingEmail: '' }))
  const [values, setValues] = useState(empty)
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  // Returning from a Supabase confirmation link (read once; see apiAuthProvider).
  const [notice, setNotice] = useState(() => {
    const link = readAdminAuthLink()
    return link ? { tone: { confirmed: 'success', continue: 'info', error: 'danger' }[link.kind] ?? 'info', text: link.message } : null
  })

  // The current email and any change waiting for confirmation, read fresh from Supabase Auth.
  useEffect(() => {
    clearAdminAuthLink()
    let active = true
    provider
      .getAccount?.()
      .then((next) => active && setAccount(next))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [provider])

  const set = (name) => (value) => {
    setValues((v) => ({ ...v, [name]: value }))
    setErrors((e) => (e[name] ? { ...e, [name]: undefined } : e))
  }

  const onSubmit = async (e) => {
    e.preventDefault()
    if (busy) return
    const found = validateEmailChange(values, account.email)
    setErrors(found)
    if (Object.keys(found).length) {
      setNotice(null)
      focusFirstError(formRef.current)
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const { account: next, confirmationRequired } = await provider.changeEmail(values)
      setAccount(next)
      setValues(empty)
      setNotice(
        confirmationRequired
          ? { tone: 'warning', text: `Almost done: open the confirmation link sent to ${next.pendingEmail}. Until then you still sign in with ${next.email}. If your current address also gets a confirmation email, open that link too.` }
          : { tone: 'success', text: `Your sign-in email is now ${next.email}. Use it the next time you sign in.` },
      )
    } catch (error) {
      setErrors(apiFieldErrors(error))
      if (error.code === 'wrong_password') setValues((v) => ({ ...v, currentPassword: '' }))
      setNotice({ tone: 'danger', text: error.message })
      focusFirstError(formRef.current)
    }
    setBusy(false)
  }

  return (
    <Card title="Sign-in email" description="The address you use to sign in to the Admin.">
      <form ref={formRef} className="adm-stack" onSubmit={onSubmit} method="post" noValidate aria-busy={busy}>
        <TextField label="Current email" value={account.email} onChange={() => {}} readOnly type="email" />
        {account.pendingEmail && (
          <Notice notice={{ tone: 'info', text: `Waiting for confirmation: ${account.pendingEmail}. The change applies once its confirmation link is opened.` }} />
        )}
        <TextField label="New email address" type="email" autoComplete="email" inputMode="email" value={values.email} onChange={set('email')} error={errors.email} maxLength={254} aria-required="true" />
        <TextField label="Confirm new email address" type="email" autoComplete="email" inputMode="email" value={values.confirmEmail} onChange={set('confirmEmail')} error={errors.confirmEmail} maxLength={254} aria-required="true" />
        <PasswordField label="Current password" autoComplete="current-password" value={values.currentPassword} onChange={set('currentPassword')} error={errors.currentPassword} hint="Needed to confirm it’s you." />
        <div aria-live="polite">
          <Notice notice={notice} />
        </div>
        <div>
          <button type="submit" className="btn btn--sm" disabled={busy}>
            {busy ? <LoaderCircle size={15} className="adm-spin" aria-hidden="true" /> : <Mail size={15} aria-hidden="true" />}
            {busy ? 'Changing…' : 'Change email'}
          </button>
        </div>
      </form>
    </Card>
  )
}

function PasswordCard() {
  const { session, provider } = useAdminAuth()
  const formRef = useRef(null)
  const rulesId = `${useId()}-rules`
  const empty = { currentPassword: '', newPassword: '', confirmPassword: '' }
  const [values, setValues] = useState(empty)
  const [errors, setErrors] = useState({})
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)

  const set = (name) => (value) => {
    setValues((v) => ({ ...v, [name]: value }))
    setErrors((e) => (e[name] ? { ...e, [name]: undefined } : e))
  }

  const onSubmit = async (e) => {
    e.preventDefault()
    if (busy) return
    const found = validatePasswordChange(values)
    setErrors(found)
    if (Object.keys(found).length) {
      setNotice(null)
      focusFirstError(formRef.current)
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      await provider.changePassword(values)
      setValues(empty)
      setNotice({ tone: 'success', text: 'Your password has been changed. Any other device signed in to the Admin has been signed out.' })
    } catch (error) {
      setErrors(apiFieldErrors(error))
      if (error.code === 'wrong_password') setValues((v) => ({ ...v, currentPassword: '' }))
      setNotice({ tone: 'danger', text: error.message })
      focusFirstError(formRef.current)
    }
    setBusy(false)
  }

  const matches = values.confirmPassword && values.confirmPassword === values.newPassword

  return (
    <Card title="Password" description="Changing it signs you out on every other device.">
      <form ref={formRef} className="adm-stack" onSubmit={onSubmit} method="post" noValidate aria-busy={busy}>
        {/* Lets password managers file the new password under the right account. */}
        <input type="text" autoComplete="username" value={session?.email ?? ''} readOnly hidden />
        <PasswordField label="Current password" autoComplete="current-password" value={values.currentPassword} onChange={set('currentPassword')} error={errors.currentPassword} />
        <div className="adm-stack adm-stack--tight">
          <PasswordField label="New password" autoComplete="new-password" value={values.newPassword} onChange={set('newPassword')} error={errors.newPassword} describedBy={rulesId} />
          <PasswordRules id={rulesId} password={values.newPassword} />
        </div>
        <PasswordField
          label="Confirm new password"
          autoComplete="new-password"
          value={values.confirmPassword}
          onChange={set('confirmPassword')}
          error={errors.confirmPassword}
          hint={matches ? 'The passwords match.' : undefined}
        />
        <div aria-live="polite">
          <Notice notice={notice} />
        </div>
        <div>
          <button type="submit" className="btn btn--sm" disabled={busy}>
            {busy ? <LoaderCircle size={15} className="adm-spin" aria-hidden="true" /> : <KeyRound size={15} aria-hidden="true" />}
            {busy ? 'Changing…' : 'Change password'}
          </button>
        </div>
      </form>
    </Card>
  )
}

/** Admin → Settings: the signed-in admin's sign-in email and password. */
export default function AccountSettings() {
  return (
    <div className="adm-grid adm-grid--2 adm-account-settings" id="account">
      <EmailCard />
      <PasswordCard />
    </div>
  )
}
