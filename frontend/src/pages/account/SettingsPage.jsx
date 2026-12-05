import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { FormAlert, FormField, PasswordInput } from '../../components/account/AccountUi.jsx'
import { useCustomer } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { useToast } from '../../context/ToastContext.jsx'
import { useSettings } from '../../store/hooks.js'
import { accountApi, adoptTokens, clearAuthFragment, readAuthFragment, updateCustomer } from '../../lib/customerAuth.js'
import { apiFieldErrors, isValidEmail, isValidPhone, passwordProblem } from '../../lib/validation.js'

/** Same rules as the API (and as checkout for the address). */
function validateProfile(v) {
  const e = {}
  if (v.fullName.trim().length < 2) e.fullName = 'Please enter your full name.'
  if (v.phone.trim() && !isValidPhone(v.phone)) e.phone = 'Please enter a valid phone number (7–15 digits, e.g. +961 70 000 000).'
  if (v.postalCode.trim() && !/^[A-Za-z0-9 -]{3,10}$/.test(v.postalCode.trim())) e.postalCode = 'Please enter a valid postal code.'
  return e
}

const profileValues = (c) => ({
  fullName: c.fullName,
  phone: c.phone,
  address: c.address.address,
  apartment: c.address.apartment,
  city: c.address.city,
  postalCode: c.address.postalCode,
  country: c.address.country,
})

function ProfileForm({ customer }) {
  const { checkout } = useSettings()
  const { notify } = useToast()
  const [values, setValues] = useState(() => profileValues(customer))
  const [errors, setErrors] = useState({})
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const countries = values.country && !checkout.countries.includes(values.country) ? [values.country, ...checkout.countries] : checkout.countries
  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))

  const onSubmit = async (e) => {
    e.preventDefault()
    const found = validateProfile(values)
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      const { user } = await accountApi.updateProfile({
        fullName: values.fullName.trim(),
        phone: values.phone.trim(),
        address: { address: values.address, apartment: values.apartment, city: values.city, postalCode: values.postalCode, country: values.country },
      })
      updateCustomer(user)
      notify({ title: 'Details saved', message: 'They’ll be filled in for you at checkout.' })
    } catch (error) {
      setErrors(apiFieldErrors(error))
      setFormError(error.message)
    }
    setBusy(false)
  }

  return (
    <form className="account-card settings-form" onSubmit={onSubmit} noValidate aria-labelledby="profile-title" aria-busy={busy}>
      <h2 id="profile-title" className="account-card__title">Profile</h2>
      <p className="muted settings-form__intro">Your name, phone number and delivery address are used to fill in checkout.</p>
      <FormAlert>{formError}</FormAlert>
      <div className="form-grid">
        <FormField label="Full name" error={errors.fullName}>
          {(a) => <input className="input" autoComplete="name" value={values.fullName} onChange={set('fullName')} maxLength={120} {...a} />}
        </FormField>
        <FormField label="Phone number" optional error={errors.phone} hint="For delivery updates.">
          {(a) => <input className="input" type="tel" autoComplete="tel" inputMode="tel" placeholder="+961 70 000 000" value={values.phone} onChange={set('phone')} maxLength={40} {...a} />}
        </FormField>
      </div>
      <h3 className="settings-form__sub">Delivery address</h3>
      <div className="form-grid">
        <div className="form-grid__full">
          <FormField label="Street address" optional>
            {(a) => <input className="input" autoComplete="address-line1" value={values.address} onChange={set('address')} maxLength={200} {...a} />}
          </FormField>
        </div>
        <div className="form-grid__full">
          <FormField label="Apartment, suite, floor" optional>
            {(a) => <input className="input" autoComplete="address-line2" value={values.apartment} onChange={set('apartment')} maxLength={120} {...a} />}
          </FormField>
        </div>
        <FormField label="City" optional>
          {(a) => <input className="input" autoComplete="address-level2" value={values.city} onChange={set('city')} maxLength={100} {...a} />}
        </FormField>
        <FormField label="Postal code" optional error={errors.postalCode}>
          {(a) => <input className="input" autoComplete="postal-code" value={values.postalCode} onChange={set('postalCode')} maxLength={10} {...a} />}
        </FormField>
        <div className="form-grid__full">
          <FormField label="Country" optional>
            {(a) => (
              <select className="select" autoComplete="country-name" value={values.country} onChange={set('country')} {...a}>
                <option value="">Choose a country</option>
                {countries.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            )}
          </FormField>
        </div>
      </div>
      <div className="settings-form__actions">
        <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button>
      </div>
    </form>
  )
}

function EmailForm({ customer }) {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)

  const onSubmit = async (e) => {
    e.preventDefault()
    setResult(null)
    if (!isValidEmail(email)) {
      setError(email.trim() ? 'Please enter a valid email address, e.g. name@example.com.' : 'Please enter your new email address.')
      return
    }
    if (email.trim().toLowerCase() === customer.email.toLowerCase()) {
      setError('This is already your email address.')
      return
    }
    setError('')
    setBusy(true)
    try {
      const { user, confirmationRequired } = await accountApi.changeEmail(email.trim())
      updateCustomer(user)
      setEmail('')
      setResult({
        tone: 'success',
        text: confirmationRequired
          ? `We’ve sent a confirmation link to ${email.trim()}. Your email changes once you open it (you may also need to confirm from your current address).`
          : 'Your email address has been updated.',
      })
    } catch (err) {
      setResult({ tone: 'error', text: err.message })
    }
    setBusy(false)
  }

  return (
    <form className="account-card settings-form" onSubmit={onSubmit} noValidate aria-labelledby="email-title" aria-busy={busy}>
      <h2 id="email-title" className="account-card__title">Email address</h2>
      <p className="settings-form__intro">
        Current: <strong>{customer.email}</strong>
        {customer.pendingEmail && <span className="muted"> · waiting for confirmation of {customer.pendingEmail}</span>}
      </p>
      {result && <FormAlert tone={result.tone}>{result.text}</FormAlert>}
      <FormField label="New email address" error={error}>
        {(a) => <input className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} {...a} />}
      </FormField>
      <div className="settings-form__actions">
        <button type="submit" className="btn btn--outline" disabled={busy}>{busy ? 'Sending…' : 'Change email'}</button>
      </div>
    </form>
  )
}

function PasswordForm() {
  const empty = { current: '', next: '', confirm: '' }
  const [values, setValues] = useState(empty)
  const [errors, setErrors] = useState({})
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))

  const onSubmit = async (e) => {
    e.preventDefault()
    setResult(null)
    const found = {}
    if (!values.current) found.current = 'Please enter your current password.'
    const problem = passwordProblem(values.next)
    if (problem) found.next = problem
    else if (values.next === values.current) found.next = 'Your new password must be different from your current password.'
    if (values.confirm !== values.next) found.confirm = 'The passwords don’t match.'
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await accountApi.changePassword(values.current, values.next)
      setValues(empty)
      setResult({ tone: 'success', text: 'Your password has been changed.' })
    } catch (error) {
      const fields = apiFieldErrors(error)
      setErrors({ current: fields.currentPassword, next: fields.newPassword })
      setResult({ tone: 'error', text: error.message })
    }
    setBusy(false)
  }

  return (
    <form className="account-card settings-form" onSubmit={onSubmit} noValidate aria-labelledby="password-title" aria-busy={busy}>
      <h2 id="password-title" className="account-card__title">Password</h2>
      {result && <FormAlert tone={result.tone}>{result.text}</FormAlert>}
      <FormField label="Current password" error={errors.current}>
        {(a) => <PasswordInput value={values.current} onChange={set('current')} {...a} />}
      </FormField>
      <div className="form-grid">
        <FormField label="New password" error={errors.next} hint="At least 8 characters, with a letter and a number.">
          {(a) => <PasswordInput autoComplete="new-password" value={values.next} onChange={set('next')} maxLength={72} {...a} />}
        </FormField>
        <FormField label="Confirm new password" error={errors.confirm}>
          {(a) => <PasswordInput autoComplete="new-password" value={values.confirm} onChange={set('confirm')} maxLength={72} {...a} />}
        </FormField>
      </div>
      <div className="settings-form__actions">
        <button type="submit" className="btn btn--outline" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
      </div>
    </form>
  )
}

export default function SettingsPage() {
  useDocumentTitle('Account Settings')
  const customer = useCustomer()
  const location = useLocation()
  const { notify } = useToast()
  // Returning from a "confirm your new email" link (read once when the page loads).
  const [fragment] = useState(readAuthFragment)
  const [linkMessage, setLinkMessage] = useState(() =>
    fragment?.error ? { tone: 'error', text: fragment.error } : fragment?.message ? { tone: 'info', text: fragment.message } : null,
  )
  const handled = useRef(false)

  useEffect(() => {
    if (!fragment || handled.current) return
    handled.current = true
    clearAuthFragment()
    if (!fragment.tokens) return
    adoptTokens(fragment.tokens)
      .then((user) => notify({ title: 'Email confirmed', message: `Your email address is now ${user.email}.` }))
      .catch(() => setLinkMessage({ tone: 'error', text: 'We couldn’t confirm this link. Please sign in again.' }))
  }, [fragment, notify])

  // Quick links point at #profile / #security.
  useEffect(() => {
    const id = location.hash.slice(1)
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }, [location.hash])

  return (
    <>
      <header className="account-head">
        <p className="eyebrow">My Account</p>
        <h1>Account Settings</h1>
        <p className="muted">Manage your details, email address and password.</p>
      </header>
      {linkMessage && <FormAlert tone={linkMessage.tone}>{linkMessage.text}</FormAlert>}
      <div className="settings-stack">
        <div id="profile" className="settings-anchor">
          {/* Re-mount when the saved profile changes so the form shows the latest values. */}
          <ProfileForm key={JSON.stringify(profileValues(customer))} customer={customer} />
        </div>
        <div id="security" className="settings-anchor settings-stack">
          <EmailForm customer={customer} />
          <PasswordForm />
        </div>
      </div>
    </>
  )
}
