import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AuthShell, FormAlert, FormField, PasswordInput } from '../../components/account/AccountUi.jsx'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { useToast } from '../../context/ToastContext.jsx'
import { accountApi, adoptTokens, clearAuthFragment, readAuthFragment } from '../../lib/customerAuth.js'
import { apiFieldErrors, passwordProblem } from '../../lib/validation.js'
import '../../styles/account.css'

export default function ResetPasswordPage() {
  useDocumentTitle('Choose a New Password')
  const navigate = useNavigate()
  const { notify } = useToast()
  // The reset link carries a short-lived recovery session in the URL fragment (read once, then removed).
  const [link] = useState(() => readAuthFragment())
  const tokens = link?.tokens ?? null
  const [values, setValues] = useState({ password: '', confirm: '' })
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)

  if (!tokens) {
    return (
      <AuthShell eyebrow="Account help" title="Reset link needed">
        <FormAlert tone={link?.error ? 'error' : 'info'}>
          {link?.error ?? 'To choose a new password, open the link from the reset email we sent you.'}
        </FormAlert>
        <Link to="/forgot-password" className="btn btn--block">Request a new link</Link>
      </AuthShell>
    )
  }

  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))

  const onSubmit = async (e) => {
    e.preventDefault()
    const found = {}
    const problem = passwordProblem(values.password)
    if (problem) found.password = problem
    if (values.confirm !== values.password) found.confirm = 'The passwords don’t match.'
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await accountApi.resetPassword(tokens.accessToken, values.password)
    } catch (error) {
      setErrors(apiFieldErrors(error))
      setFormError(error.message)
      setBusy(false)
      return
    }
    clearAuthFragment()
    try {
      await adoptTokens(tokens)
      notify({ title: 'Password updated', message: 'You’re signed in with your new password.' })
      navigate('/account', { replace: true })
    } catch {
      notify({ title: 'Password updated', message: 'Please sign in with your new password.' })
      navigate('/login', { replace: true })
    }
  }

  return (
    <AuthShell eyebrow="Account help" title="Choose a new password" intro="Your new password must be different from the old one.">
      <form className="auth__form" onSubmit={onSubmit} noValidate aria-busy={busy}>
        <FormAlert>{formError}</FormAlert>
        <FormField label="New password" error={errors.password} hint="At least 8 characters, with a letter and a number.">
          {(a) => <PasswordInput autoComplete="new-password" value={values.password} onChange={set('password')} maxLength={72} {...a} />}
        </FormField>
        <FormField label="Confirm new password" error={errors.confirm}>
          {(a) => <PasswordInput autoComplete="new-password" value={values.confirm} onChange={set('confirm')} maxLength={72} {...a} />}
        </FormField>
        <button type="submit" className="btn btn--block" disabled={busy}>
          {busy ? 'Saving…' : 'Save new password'}
        </button>
      </form>
    </AuthShell>
  )
}
