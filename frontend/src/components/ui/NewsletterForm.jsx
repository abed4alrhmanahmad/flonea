import { useId, useState } from 'react'
import { ArrowRight, CircleAlert, CircleCheck } from 'lucide-react'
import { isValidEmail } from '../../lib/validation.js'
import { storefrontApi } from '../../lib/api.js'

/** Newsletter sign-up: checked here, then saved to the store's newsletter list by the API. */
export default function NewsletterForm({ variant = 'inline', buttonLabel }) {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('idle') // idle | sending | error | success
  const [message, setMessage] = useState('')
  const id = useId()

  const onSubmit = async (e) => {
    e.preventDefault()
    if (status === 'sending') return
    if (!email.trim()) {
      setStatus('error')
      setMessage('Please enter your email address.')
      return
    }
    if (!isValidEmail(email)) {
      setStatus('error')
      setMessage('Please enter a valid email address, e.g. name@example.com.')
      return
    }
    setStatus('sending')
    try {
      await storefrontApi.subscribe(email.trim())
      setStatus('success')
      setMessage(`Thank you — ${email.trim()} is on the list.`)
      setEmail('')
    } catch (error) {
      setStatus('error')
      setMessage(error.message)
    }
  }

  return (
    <form className={`newsletter newsletter--${variant}`} onSubmit={onSubmit} noValidate>
      <label htmlFor={`${id}-email`} className="visually-hidden">
        Email address
      </label>
      <div className="newsletter__row">
        <input
          id={`${id}-email`}
          className="input newsletter__input"
          type="email"
          autoComplete="email"
          placeholder="Your email address"
          value={email}
          aria-invalid={status === 'error'}
          aria-describedby={`${id}-msg`}
          onChange={(e) => {
            setEmail(e.target.value)
            if (status !== 'idle') setStatus('idle')
          }}
        />
        <button type="submit" className={buttonLabel ? 'btn' : 'newsletter__submit'} aria-label={buttonLabel ? undefined : 'Subscribe'} disabled={status === 'sending'} aria-busy={status === 'sending' || undefined}>
          {buttonLabel ?? <ArrowRight size={16} />}
        </button>
      </div>
      <p id={`${id}-msg`} className={`newsletter__msg is-${status}`} aria-live="polite">
        {status === 'error' && <CircleAlert size={14} aria-hidden="true" />}
        {status === 'success' && <CircleCheck size={14} aria-hidden="true" />}
        {(status === 'error' || status === 'success') && message}
      </p>
    </form>
  )
}
