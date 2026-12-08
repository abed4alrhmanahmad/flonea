import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { CircleAlert, CircleCheck, Info, Pencil, ShoppingBag } from 'lucide-react'
import CartItem from '../components/cart/CartItem.jsx'
import CartSummary from '../components/cart/CartSummary.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import Img from '../components/ui/Img.jsx'
import { useCart } from '../context/CartContext.jsx'
import { calculateTotals, getDefaultShippingMethodId, getShippingCost, getShippingMethods } from '../lib/pricing.js'
import { formatPrice } from '../lib/format.js'
import { validateCheckout } from '../lib/validation.js'
import { storefrontApi } from '../lib/api.js'
import { accountApi, updateCustomer } from '../lib/customerAuth.js'
import { useCustomer } from '../hooks/useCustomer.js'
import { useDocumentTitle } from '../hooks/useDocumentTitle.js'
import { usePaymentMethods, useSettings, useStoreStatus } from '../store/hooks.js'
import '../styles/checkout.css'

const STEPS = ['Details', 'Review', 'Confirmation']
const INITIAL = {
  email: '',
  phone: '',
  firstName: '',
  lastName: '',
  address: '',
  apartment: '',
  city: '',
  postalCode: '',
  country: '',
  shippingMethod: '',
  notes: '',
}
const FIELD_ORDER = ['email', 'phone', 'firstName', 'lastName', 'address', 'city', 'postalCode', 'country', 'shippingMethod']
const FIELD_LABELS = {
  email: 'Email address',
  phone: 'Phone number',
  firstName: 'First name',
  lastName: 'Last name',
  address: 'Street address',
  city: 'City',
  postalCode: 'Postal code',
  country: 'Country',
  shippingMethod: 'Delivery method',
}

/** A new random id for one checkout: retries with the same id can never create a second order. */
function newCheckoutToken() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** Checkout form pre-filled from the customer's account (email, name, phone, saved address). */
function initialValues(customer, defaultCountry) {
  const [firstName = '', ...rest] = (customer?.fullName ?? '').trim().split(/\s+/)
  const a = customer?.address ?? {}
  return {
    ...INITIAL,
    email: customer?.email ?? '',
    phone: customer?.phone ?? '',
    firstName,
    lastName: rest.join(' '),
    address: a.address ?? '',
    apartment: a.apartment ?? '',
    city: a.city ?? '',
    postalCode: a.postalCode ?? '',
    country: a.country || defaultCountry,
    shippingMethod: getDefaultShippingMethodId(),
  }
}

/** Cart lines as the server expects them: identifiers and quantities only, never prices. */
const toOrderLine = (l) =>
  l.type === 'custom-set'
    ? { type: 'custom-set', quantity: l.quantity, components: l.components.map((c) => ({ role: c.role, productId: c.productId, selection: c.selection, quantity: c.quantity })) }
    : {
        type: l.type,
        productId: l.productId,
        selection: l.selection,
        quantity: l.quantity,
        // An identifier only. The server reads the surcharge from store settings and re-checks
        // ownership, approval, variant, expiry and single use, so this cannot change the price.
        ...(l.customization?.id ? { customizationId: l.customization.id } : {}),
      }

function Field({ name, label, required, error, hint, children }) {
  return (
    <div className="field">
      <label htmlFor={`co-${name}`}>
        {label}
        {required && <span className="req" aria-hidden="true">*</span>}
        {!required && <span className="muted"> (optional)</span>}
      </label>
      {children}
      {hint && !error && <span className="field-hint" id={`co-${name}-hint`}>{hint}</span>}
      {error && (
        <span className="field-error" id={`co-${name}-error`}>
          <CircleAlert size={14} aria-hidden="true" /> {error}
        </span>
      )}
    </div>
  )
}

export default function CheckoutPage() {
  useDocumentTitle('Checkout')
  const { lines, clear } = useCart()
  const { checkout } = useSettings()
  const paymentMethods = usePaymentMethods()
  const { ready } = useStoreStatus()
  const customer = useCustomer()
  const navigate = useNavigate()
  const [values, setValues] = useState(() => initialValues(customer, checkout.defaultCountry))
  // Saves the delivery details to the account after the order, unless the customer unticks it.
  const [saveDetails, setSaveDetails] = useState(true)
  const [touched, setTouched] = useState({})
  const [submitted, setSubmitted] = useState(false)
  const [step, setStep] = useState(0)
  const [order, setOrder] = useState(null)
  const [paymentMethodId, setPaymentMethodId] = useState('')
  const [quoteResult, setQuoteResult] = useState({ key: null, data: null, error: null })
  const [placing, setPlacing] = useState(false)
  const [placeError, setPlaceError] = useState('')
  const checkoutToken = useRef(newCheckoutToken())
  const errorSummaryRef = useRef(null)

  const localTotals = useMemo(() => calculateTotals(lines, values.shippingMethod), [lines, values.shippingMethod])

  const errors = useMemo(() => validateCheckout(values), [values])
  const visibleError = (name) => (submitted || touched[name] ? errors[name] : undefined)
  const shippingMethods = getShippingMethods()
  // Falls back to the first method if the chosen one was switched off in the Admin meanwhile.
  const shippingMethod = shippingMethods.find((m) => m.id === values.shippingMethod) ?? shippingMethods[0]
  const countries = checkout.countries.includes(values.country) ? checkout.countries : [values.country, ...checkout.countries].filter(Boolean)
  const payment = paymentMethods.find((m) => m.id === paymentMethodId) ?? paymentMethods[0] ?? null
  const orderLines = useMemo(() => lines.map(toOrderLine), [lines])

  // Server price check for the Review step, repeated whenever the cart or delivery method changes.
  // The request is identified by its content; until its answer arrives the quote is "loading".
  const quoteKey = step === 1 && orderLines.length && shippingMethod ? JSON.stringify([orderLines, shippingMethod.id]) : null
  const quote = !quoteKey
    ? { status: 'idle', data: null, error: null }
    : quoteResult.key !== quoteKey
      ? { status: 'loading', data: quoteResult.data, error: null }
      : quoteResult.error
        ? { status: 'error', data: null, error: quoteResult.error }
        : { status: 'ready', data: quoteResult.data, error: null }
  const requestQuote = (key) =>
    storefrontApi
      .quote({ lines: orderLines, shippingMethodId: shippingMethod.id })
      .then((data) => ({ key, data, error: null }))
      .catch((error) => ({ key, data: null, error }))

  useEffect(() => {
    if (!quoteKey) return undefined
    let cancelled = false
    requestQuote(quoteKey).then((result) => !cancelled && setQuoteResult(result))
    return () => {
      cancelled = true
    }
    // requestQuote only reads what quoteKey already encodes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey])

  // On the Review step the server's prices are shown (they are what the order will use).
  const reviewTotals = quote.status === 'ready' ? quote.data.totals : localTotals
  const priceChanged = quote.status === 'ready' && Math.abs(quote.data.totals.total - localTotals.total) >= 0.005

  const set = (name) => (e) => setValues((v) => ({ ...v, [name]: e.target.value }))
  const blur = (name) => () => setTouched((t) => ({ ...t, [name]: true }))
  const inputProps = (name, extra = {}) => ({
    id: `co-${name}`,
    name,
    value: values[name],
    onChange: set(name),
    onBlur: blur(name),
    'aria-invalid': Boolean(visibleError(name)),
    'aria-describedby': visibleError(name) ? `co-${name}-error` : extra.hint ? `co-${name}-hint` : undefined,
    'aria-required': extra.required || undefined,
  })

  const onReview = (e) => {
    e.preventDefault()
    setSubmitted(true)
    if (Object.keys(errors).length) {
      // Move focus to the error summary so screen-reader and keyboard users find the problems.
      requestAnimationFrame(() => errorSummaryRef.current?.focus())
      return
    }
    setPlaceError('')
    setStep(1)
    window.scrollTo({ top: 0 })
  }

  const placeOrder = async () => {
    if (placing || quote.status !== 'ready') return
    setPlacing(true)
    setPlaceError('')
    try {
      const { order: summary } = await accountApi.placeOrder({
        checkoutToken: checkoutToken.current,
        customer: { email: values.email, phone: values.phone, firstName: values.firstName, lastName: values.lastName },
        shippingAddress: { address: values.address, apartment: values.apartment, city: values.city, postalCode: values.postalCode, country: values.country },
        shippingMethodId: shippingMethod.id,
        ...(payment ? { paymentMethodId: payment.id } : {}),
        notes: values.notes,
        expectedTotal: quote.data.totals.total,
        lines: orderLines,
      })
      setOrder({ ...summary, firstName: values.firstName })
      if (saveDetails) {
        accountApi
          .updateProfile({
            fullName: customer?.fullName || `${values.firstName} ${values.lastName}`.trim(),
            phone: values.phone.trim(),
            address: { address: values.address, apartment: values.apartment, city: values.city, postalCode: values.postalCode, country: values.country },
          })
          .then(({ user }) => updateCustomer(user))
          .catch(() => {})
      }
      clear()
      setStep(2)
      window.scrollTo({ top: 0 })
    } catch (error) {
      if (error.status === 401) {
        // The session ended meanwhile: sign in again and come straight back (the cart is kept).
        navigate('/login?next=/checkout', { replace: true })
        return
      }
      setPlaceError(error.message)
      // Prices, stock or the delivery cost changed: show the new figures before the customer tries again.
      if (error.status === 422) requestQuote(quoteKey).then(setQuoteResult)
    } finally {
      setPlacing(false)
    }
  }

  if (step === 2 && order) return <Confirmation order={order} />

  // Browsing and the cart are open to everyone; placing an order needs an account.
  if (!customer && lines.length) return <Navigate to="/login?next=/checkout" replace />

  if (!lines.length) {
    return (
      <div className="container checkout">
        <EmptyState icon={ShoppingBag} title="Your cart is empty" headingLevel={1} actions={<Link to="/shop" className="btn">Shop Bedding</Link>}>
          <p>Add something to your cart before checking out.</p>
        </EmptyState>
      </div>
    )
  }

  const errorList = FIELD_ORDER.filter((f) => errors[f])
  const noPayment = ready && paymentMethods.length === 0

  return (
    <div className="container checkout">
      <ol className="steps" aria-label="Checkout progress">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'is-current' : i < step ? 'is-done' : ''} aria-current={i === step ? 'step' : undefined}>
            <span className="steps__dot">{i < step ? <CircleCheck size={14} /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>

      <div className="demo-note checkout__demo">
        <Info size={16} aria-hidden="true" />
        <span>
          Signed in as <strong>{customer.email}</strong>.{payment?.description ? ` ${payment.description}` : ''}
        </span>
      </div>

      <div className="checkout__layout">
        {step === 0 ? (
          <form className="checkout__form" onSubmit={onReview} noValidate>
            {submitted && errorList.length > 0 && (
              <div className="error-summary" role="alert" tabIndex={-1} ref={errorSummaryRef}>
                <p>
                  <CircleAlert size={16} aria-hidden="true" /> Please fix {errorList.length} field{errorList.length > 1 ? 's' : ''} before continuing:
                </p>
                <ul>
                  {errorList.map((f) => (
                    <li key={f}>
                      <a href={`#co-${f}`} onClick={(e) => { e.preventDefault(); document.getElementById(`co-${f}`)?.focus() }}>
                        {FIELD_LABELS[f]}: {errors[f]}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <fieldset className="form-section">
              <legend>Customer Information</legend>
              <div className="form-grid">
                <Field name="email" label="Email address" required error={visibleError('email')} hint="So we can reach you about your order. The order is saved to your account either way.">
                  <input className="input" type="email" autoComplete="email" inputMode="email" placeholder="you@domain.com" {...inputProps('email', { required: true, hint: true })} />
                </Field>
                <Field name="phone" label="Phone number" required error={visibleError('phone')} hint="For delivery updates.">
                  <input className="input" type="tel" autoComplete="tel" inputMode="tel" placeholder="+961 70 000 000" {...inputProps('phone', { required: true, hint: true })} />
                </Field>
              </div>
            </fieldset>

            <fieldset className="form-section">
              <legend>Shipping Address</legend>
              <div className="form-grid">
                <Field name="firstName" label="First name" required error={visibleError('firstName')}>
                  <input className="input" autoComplete="given-name" {...inputProps('firstName', { required: true })} />
                </Field>
                <Field name="lastName" label="Last name" required error={visibleError('lastName')}>
                  <input className="input" autoComplete="family-name" {...inputProps('lastName', { required: true })} />
                </Field>
                <div className="form-grid__full">
                  <Field name="address" label="Street address" required error={visibleError('address')}>
                    <input className="input" autoComplete="address-line1" placeholder="Street and building number" {...inputProps('address', { required: true })} />
                  </Field>
                </div>
                <div className="form-grid__full">
                  <Field name="apartment" label="Apartment, suite, floor">
                    <input className="input" autoComplete="address-line2" {...inputProps('apartment')} />
                  </Field>
                </div>
                <Field name="city" label="City" required error={visibleError('city')}>
                  <input className="input" autoComplete="address-level2" {...inputProps('city', { required: true })} />
                </Field>
                <Field name="postalCode" label="Postal code" error={visibleError('postalCode')}>
                  <input className="input" autoComplete="postal-code" {...inputProps('postalCode')} />
                </Field>
                <div className="form-grid__full">
                  <Field name="country" label="Country" required error={visibleError('country')}>
                    <select className="select" autoComplete="country-name" {...inputProps('country', { required: true })}>
                      {countries.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </Field>
                </div>
              </div>
              <label className="checkbox checkout__save">
                <input type="checkbox" checked={saveDetails} onChange={(e) => setSaveDetails(e.target.checked)} />
                <span>Save these details to my account for next time</span>
              </label>
            </fieldset>

            <fieldset className="form-section" id="co-shippingMethod" tabIndex={-1}>
              <legend>Delivery Method</legend>
              <div className="ship-options">
                {shippingMethods.map((m) => {
                  const cost = getShippingCost(m.id, localTotals.merchandise)
                  return (
                    <label key={m.id} className={`ship-option ${shippingMethod?.id === m.id ? 'is-selected' : ''}`}>
                      <input type="radio" name="shippingMethod" value={m.id} checked={shippingMethod?.id === m.id} onChange={set('shippingMethod')} />
                      <span className="ship-option__text">
                        <strong>{m.name}</strong>
                        <span className="muted">{m.eta}</span>
                      </span>
                      <span className="price">{cost === 0 ? 'Free' : formatPrice(cost)}</span>
                    </label>
                  )
                })}
              </div>
              {visibleError('shippingMethod') && <p className="field-error">{visibleError('shippingMethod')}</p>}
            </fieldset>

            <fieldset className="form-section">
              <legend>Payment</legend>
              {paymentMethods.length > 0 ? (
                <div className="ship-options">
                  {paymentMethods.map((m) => (
                    <label key={m.id} className={`ship-option ${payment?.id === m.id ? 'is-selected' : ''}`}>
                      <input type="radio" name="paymentMethod" value={m.id} checked={payment?.id === m.id} onChange={(e) => setPaymentMethodId(e.target.value)} />
                      <span className="ship-option__text">
                        <strong>{m.name}</strong>
                        {m.description && <span className="muted">{m.description}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="muted">{noPayment ? 'Ordering isn’t available right now. Please try again later.' : 'Loading payment options…'}</p>
              )}
            </fieldset>

            <div className="checkout__actions">
              <Link to="/cart" className="text-btn">
                ← Return to cart
              </Link>
              <button type="submit" className="btn" disabled={noPayment}>
                Review Order
              </button>
            </div>
          </form>
        ) : (
          <section className="checkout__review" aria-labelledby="review-title" aria-busy={quote.status === 'loading' || placing}>
            <h1 id="review-title" className="checkout__heading">Review Your Order</h1>
            <div className="review-grid">
              <div className="review-box">
                <div className="review-box__head">
                  <h2>Contact</h2>
                  <button type="button" className="text-btn" onClick={() => setStep(0)}><Pencil size={12} aria-hidden="true" /> Edit</button>
                </div>
                <p>{values.email}<br />{values.phone}</p>
              </div>
              <div className="review-box">
                <div className="review-box__head">
                  <h2>Ship to</h2>
                  <button type="button" className="text-btn" onClick={() => setStep(0)}><Pencil size={12} aria-hidden="true" /> Edit</button>
                </div>
                <p>
                  {values.firstName} {values.lastName}<br />
                  {values.address}{values.apartment && `, ${values.apartment}`}<br />
                  {values.city}{values.postalCode && ` ${values.postalCode}`}, {values.country}
                </p>
              </div>
              <div className="review-box">
                <div className="review-box__head">
                  <h2>Delivery</h2>
                  <button type="button" className="text-btn" onClick={() => setStep(0)}><Pencil size={12} aria-hidden="true" /> Edit</button>
                </div>
                <p>{shippingMethod.name} — {shippingMethod.eta}<br />{reviewTotals.shipping === 0 ? 'Free' : formatPrice(reviewTotals.shipping)}</p>
              </div>
              {payment && (
                <div className="review-box">
                  <div className="review-box__head">
                    <h2>Payment</h2>
                    <button type="button" className="text-btn" onClick={() => setStep(0)}><Pencil size={12} aria-hidden="true" /> Edit</button>
                  </div>
                  <p>{payment.name}{payment.description && <><br />{payment.description}</>}</p>
                </div>
              )}
            </div>
            <ul className="cart-list" role="list">
              {lines.map((l) => (
                <li key={l.id}><CartItem line={l} compact /></li>
              ))}
            </ul>

            {quote.status === 'error' && (
              <div className="error-summary" role="alert">
                <p>
                  <CircleAlert size={16} aria-hidden="true" /> {quote.error?.message ?? 'We couldn’t check your order right now.'}
                </p>
                <p>
                  <Link to="/cart">Review your cart</Link> and try again.
                </p>
              </div>
            )}
            {priceChanged && !placeError && (
              <p className="demo-note" role="status">
                <Info size={16} aria-hidden="true" /> <span>Prices or availability changed since you added these items. The summary shows the current total.</span>
              </p>
            )}
            {placeError && (
              <div className="error-summary" role="alert">
                <p>
                  <CircleAlert size={16} aria-hidden="true" /> {placeError}
                </p>
              </div>
            )}

            <div className="checkout__actions">
              <button type="button" className="text-btn" onClick={() => setStep(0)}>← Back to details</button>
              <button type="button" className="btn" onClick={placeOrder} disabled={placing || quote.status !== 'ready'}>
                {placing ? (
                  'Placing your order…'
                ) : quote.status === 'loading' ? (
                  'Checking prices and stock…'
                ) : (
                  `Place Order — ${formatPrice(reviewTotals.total)}`
                )}
              </button>
            </div>
            <p className="muted checkout__fine">By placing your order you agree to pay the total{payment ? ` (${payment.name})` : ''}. Prices and stock are confirmed when the order is placed.</p>
          </section>
        )}

        <aside className="checkout__aside">
          <CartSummary totals={reviewTotals} shippingLabel={`Shipping (${shippingMethod.name.replace(' (demo)', '')})`} shippingEstimate={shippingMethod.freeOverThreshold}>
            <ul className="checkout__mini" role="list">
              {lines.map((l) => (
                <li key={l.id}><CartItem line={l} compact /></li>
              ))}
            </ul>
          </CartSummary>
        </aside>
      </div>
    </div>
  )
}

function Confirmation({ order }) {
  useDocumentTitle('Order Confirmed')
  return (
    <div className="container confirmation">
      <span className="confirmation__icon" aria-hidden="true"><CircleCheck size={40} strokeWidth={1.3} /></span>
      <p className="eyebrow">Order {order.orderNumber}</p>
      <h1>Thank you, {order.firstName}.</h1>
      <p className="confirmation__lead">
        Your order has been placed. Please keep your order number <strong>{order.orderNumber}</strong>
        {order.paymentMethod?.name ? <> — payment: <strong>{order.paymentMethod.name}</strong>.</> : '.'}
      </p>
      <div className="confirmation__card">
        <ul role="list">
          {order.items.map((i, idx) => (
            <li key={idx}>
              <Img name={i.imageRef} alt="" ratio="1 / 1" sizes="56px" />
              <span>
                <strong>{i.name}</strong> × {i.quantity}
                <span className="muted">{i.options}</span>
              </span>
              <span className="price">{formatPrice(i.total)}</span>
            </li>
          ))}
        </ul>
        <dl>
          <div><dt>Subtotal</dt><dd>{formatPrice(order.totals.subtotal)}</dd></div>
          {order.totals.savings > 0 && <div><dt>Set savings</dt><dd>−{formatPrice(order.totals.savings)}</dd></div>}
          <div><dt>{order.shippingMethod?.name ?? 'Shipping'}</dt><dd>{order.totals.shipping === 0 ? 'Free' : formatPrice(order.totals.shipping)}</dd></div>
          <div className="confirmation__total"><dt>Total</dt><dd>{formatPrice(order.totals.total)}</dd></div>
        </dl>
      </div>
      <div className="confirmation__actions">
        <Link to="/shop" className="btn">Continue Shopping</Link>
        <Link to={order.orderId ? `/account/orders/${order.orderId}` : '/account/orders'} className="btn btn--outline">View order in My Account</Link>
      </div>
    </div>
  )
}
