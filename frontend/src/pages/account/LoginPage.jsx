import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { AuthShell, FormAlert, FormField, PasswordInput } from '../../components/account/AccountUi.jsx'
import { useCustomer } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { useToast } from '../../context/ToastContext.jsx'
import { adoptTokens, clearAuthFragment, readAuthFragment, safeNext, signIn, takeRememberedNext } from '../../lib/customerAuth.js'
import { isValidEmail } from '../../lib/validation.js'
import '../../styles/account.css'

export default function LoginPage() {
  useDocumentTitle('Sign In')
  const customer = useCustomer()
  const navigate = useNavigate()
  const { notify } = useToast()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const forCheckout = next === '/checkout'
  const [values, setValues] = useState({ email: '', password: '' })
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  // Returning from the "confirm your email" link: the session is in the URL fragment (read once).
  const [fragment] = useState(readAuthFragment)
  const [linkMessage, setLinkMessage] = useState(() =>
    fragment?.error
      ? { tone: 'error', text: `${fragment.error} Sign in below, or create your account again if it was never confirmed.` }
      : fragment?.message
        ? { tone: 'info', text: fragment.message }
        : null,
  )
  const [busy, setBusy] = useState(() => Boolean(fragment?.tokens))
  const handled = useRef(false)

  useEffect(() => {
    if (!fragment || handled.current) return
    handled.current = true
    clearAuthFragment()
    if (!fragment.tokens) return
    adoptTokens(fragment.tokens)
      .then((user) => {
        notify({ title: 'Email confirmed', message: `Welcome to FLONEA${user.fullName ? `, ${user.fullName.split(' ')[0]}` : ''}.` })
        navigate(takeRememberedNext() ?? '/account', { replace: true })
      })
      .catch(() => {
        setBusy(false)
        setLinkMessage({ tone: 'error', text: 'We couldn’t sign you in with this link. Please sign in with your email and password.' })
      })
  }, [fragment, navigate, notify])

  if (customer && !busy) return <Navigate to={next ?? '/account'} replace />

  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))

  const onSubmit = async (e) => {
    e.preventDefault()
    const found = {}
    if (!values.email.trim()) found.email = 'Please enter your email address.'
    else if (!isValidEmail(values.email)) found.email = 'Please enter a valid email address, e.g. name@example.com.'
    if (!values.password) found.password = 'Please enter your password.'
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await signIn(values.email, values.password)
      navigate(next ?? takeRememberedNext() ?? '/account', { replace: true })
    } catch (error) {
      setFormError(error.message)
      setBusy(false)
    }
  }

  const registerLink = `/register${next ? `?next=${encodeURIComponent(next)}` : ''}`

  return (
    <AuthShell
      eyebrow={forCheckout ? 'Almost there' : 'Welcome back'}
      title="Sign in"
      intro={forCheckout ? 'Sign in or create an account to complete your order. Your cart is saved.' : 'Sign in to view your orders and manage your account.'}
      footer={
        <p>
          New to FLONEA? <Link to={registerLink}>Create an account</Link>
        </p>
      }
    >
      {linkMessage && <FormAlert tone={linkMessage.tone}>{linkMessage.text}</FormAlert>}
      <form className="auth__form" onSubmit={onSubmit} noValidate aria-busy={busy}>
        <FormAlert>{formError}</FormAlert>
        <FormField label="Email address" error={errors.email}>
          {(a) => <input className="input" type="email" autoComplete="email" inputMode="email" value={values.email} onChange={set('email')} {...a} />}
        </FormField>
        <FormField label="Password" error={errors.password}>
          {(a) => <PasswordInput value={values.password} onChange={set('password')} {...a} />}
        </FormField>
        <div className="auth__row">
          <Link to="/forgot-password" className="auth__link">Forgot your password?</Link>
        </div>
        <button type="submit" className="btn btn--block" disabled={busy}>
          {busy ? 'Signing in…' : forCheckout ? 'Sign in and continue to checkout' : 'Sign in'}
        </button>
      </form>
      {forCheckout && (
        <Link to={registerLink} className="btn btn--outline btn--block auth__alt">
          Create an account
        </Link>
      )}
    </AuthShell>
  )
}
