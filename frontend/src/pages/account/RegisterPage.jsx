import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { MailCheck } from 'lucide-react'
import { AuthShell, FormAlert, FormField, PasswordInput } from '../../components/account/AccountUi.jsx'
import { useCustomer } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { useToast } from '../../context/ToastContext.jsx'
import { register, rememberNext, safeNext } from '../../lib/customerAuth.js'
import { apiFieldErrors, isValidEmail, passwordProblem } from '../../lib/validation.js'
import '../../styles/account.css'

function validateRegistration(v) {
  const errors = {}
  if (v.fullName.trim().length < 2) errors.fullName = 'Please enter your full name.'
  else if (v.fullName.trim().length > 120) errors.fullName = 'Your name can be at most 120 characters.'
  if (!v.email.trim()) errors.email = 'Please enter your email address.'
  else if (!isValidEmail(v.email)) errors.email = 'Please enter a valid email address, e.g. name@example.com.'
  const problem = passwordProblem(v.password)
  if (problem) errors.password = problem
  if (!v.confirm) errors.confirm = 'Please enter your password again.'
  else if (v.confirm !== v.password) errors.confirm = 'The passwords don’t match.'
  return errors
}

export default function RegisterPage() {
  useDocumentTitle('Create Account')
  const customer = useCustomer()
  const navigate = useNavigate()
  const { notify } = useToast()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const [values, setValues] = useState({ fullName: '', email: '', password: '', confirm: '' })
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [busy, setBusy] = useState(false)
  // After a temporary block (rate limit) the button pauses briefly, so repeated clicks don't extend it.
  const [paused, setPaused] = useState(false)
  const inFlight = useRef(false)

  // Bring a new form message into view (it sits above the fields; the button may be far below it).
  useEffect(() => {
    if (formError) document.querySelector('.auth__form .form-alert')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [formError])

  useEffect(() => {
    if (!paused) return undefined
    const timer = setTimeout(() => setPaused(false), 60_000)
    return () => clearTimeout(timer)
  }, [paused])

  if (customer && !busy) return <Navigate to={next ?? '/account'} replace />

  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))
  const loginLink = `/login${next ? `?next=${encodeURIComponent(next)}` : ''}`

  const onSubmit = async (e) => {
    e.preventDefault()
    const found = validateRegistration(values)
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length || inFlight.current || paused) return
    // One request per submission: a second click or Enter while the first is on its way is ignored.
    inFlight.current = true
    setBusy(true)
    // Kept for the e-mail confirmation round trip, so the customer returns to e.g. the checkout.
    rememberNext(next)
    try {
      const result = await register({ fullName: values.fullName.trim(), email: values.email, password: values.password })
      if (result.user) {
        // Email confirmation is off in Supabase Auth: the account is signed in straight away.
        notify({ title: 'Welcome to FLONEA', message: `Your account is ready${result.user.fullName ? `, ${result.user.fullName.split(' ')[0]}` : ''}.` })
        navigate(next ?? '/account', { replace: true })
        return
      }
      setSentTo(result.email || values.email.trim())
    } catch (error) {
      setErrors(apiFieldErrors(error))
      if (error.status === 429) {
        setPaused(true)
        setFormError(
          <>
            <strong>Sign-up is temporarily paused.</strong> {error.message}
            {next === '/checkout' && ' Your cart is saved.'}
          </>,
        )
      } else {
        setFormError(error.code === 'email_taken' ? (
          <>
            {error.message} <Link to={loginLink}>Sign in</Link>
          </>
        ) : error.message)
      }
    }
    inFlight.current = false
    setBusy(false)
  }

  if (sentTo) {
    return (
      <AuthShell eyebrow="One more step" title="Confirm your email">
        <div className="auth__sent">
          <span className="auth__sent-icon" aria-hidden="true"><MailCheck size={30} strokeWidth={1.3} /></span>
          <p>
            We’ve sent a confirmation link to <strong>{sentTo}</strong>. Open it to activate your account
            {next === '/checkout' ? ' — you’ll return to checkout with your cart just as you left it.' : '.'}
          </p>
          <p className="muted">Can’t find it? Check your spam folder, or wait a minute and try again.</p>
          <Link to={loginLink} className="btn btn--outline btn--block">Back to sign in</Link>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      eyebrow="Join FLONEA"
      title="Create an account"
      intro={next === '/checkout' ? 'Create an account to complete your order. Your cart is saved.' : 'Track your orders and check out faster.'}
      footer={
        <p>
          Already have an account? <Link to={loginLink}>Sign in</Link>
        </p>
      }
    >
      <form className="auth__form" onSubmit={onSubmit} noValidate aria-busy={busy}>
        <FormAlert>{formError}</FormAlert>
        <FormField label="Full name" error={errors.fullName}>
          {(a) => <input className="input" autoComplete="name" value={values.fullName} onChange={set('fullName')} maxLength={120} {...a} />}
        </FormField>
        <FormField label="Email address" error={errors.email}>
          {(a) => <input className="input" type="email" autoComplete="email" inputMode="email" value={values.email} onChange={set('email')} {...a} />}
        </FormField>
        <FormField label="Password" error={errors.password} hint="At least 8 characters, with a letter and a number.">
          {(a) => <PasswordInput autoComplete="new-password" value={values.password} onChange={set('password')} maxLength={72} {...a} />}
        </FormField>
        <FormField label="Confirm password" error={errors.confirm}>
          {(a) => <PasswordInput autoComplete="new-password" value={values.confirm} onChange={set('confirm')} maxLength={72} {...a} />}
        </FormField>
        <button type="submit" className="btn btn--block" disabled={busy || paused}>
          {busy ? 'Creating your account…' : paused ? 'Please wait a moment…' : 'Create account'}
        </button>
      </form>
    </AuthShell>
  )
}
