import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { MailCheck } from 'lucide-react'
import { AuthShell, FormAlert, FormField } from '../../components/account/AccountUi.jsx'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { accountApi } from '../../lib/customerAuth.js'
import { isValidEmail } from '../../lib/validation.js'
import '../../styles/account.css'

export default function ForgotPasswordPage() {
  useDocumentTitle('Reset Password')
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [busy, setBusy] = useState(false)
  const inFlight = useRef(false)

  const onSubmit = async (e) => {
    e.preventDefault()
    setFormError('')
    if (!isValidEmail(email)) {
      setError(email.trim() ? 'Please enter a valid email address, e.g. name@example.com.' : 'Please enter your email address.')
      return
    }
    setError('')
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      await accountApi.forgotPassword(email)
      setSentTo(email.trim())
    } catch (err) {
      setFormError(err.message)
    }
    inFlight.current = false
    setBusy(false)
  }

  if (sentTo) {
    return (
      <AuthShell eyebrow="Check your inbox" title="Reset link sent">
        <div className="auth__sent">
          <span className="auth__sent-icon" aria-hidden="true"><MailCheck size={30} strokeWidth={1.3} /></span>
          <p>If an account exists for <strong>{sentTo}</strong>, you’ll receive an email with a link to choose a new password.</p>
          <p className="muted">The link is valid for a limited time. Check your spam folder if it doesn’t arrive.</p>
          <Link to="/login" className="btn btn--outline btn--block">Back to sign in</Link>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      eyebrow="Account help"
      title="Forgot your password?"
      intro="Enter the email address of your account and we’ll send you a link to reset your password."
      footer={<p>Remembered it? <Link to="/login">Sign in</Link></p>}
    >
      <form className="auth__form" onSubmit={onSubmit} noValidate aria-busy={busy}>
        <FormAlert>{formError}</FormAlert>
        <FormField label="Email address" error={error}>
          {(a) => <input className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} {...a} />}
        </FormField>
        <button type="submit" className="btn btn--block" disabled={busy}>
          {busy ? 'Sending…' : 'Send reset link'}
        </button>
      </form>
    </AuthShell>
  )
}
