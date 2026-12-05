import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, PackageSearch } from 'lucide-react'
import EmptyState from '../../components/ui/EmptyState.jsx'
import Img from '../../components/ui/Img.jsx'
import { FormAlert, Loading, StatusBadge } from '../../components/account/AccountUi.jsx'
import { OrderTimeline } from '../../components/account/OrderParts.jsx'
import { useAccountData } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { accountApi } from '../../lib/customerAuth.js'
import { formatPrice } from '../../lib/format.js'
import { formatOrderDate, STATUS_INFO } from '../../lib/orderStatus.js'

const PAYMENT_STATUS = { pending: 'Payment pending', paid: 'Paid', refunded: 'Refunded' }

export default function OrderDetailPage() {
  const { orderId } = useParams()
  const result = useAccountData(() => accountApi.order(orderId).then((r) => r.order), `order:${orderId}`)
  const order = result.status === 'ready' ? result.data : null
  useDocumentTitle(order ? `Order ${order.number}` : 'Order')

  const back = (
    <Link to="/account/orders" className="text-btn account-back">
      <ArrowLeft size={14} aria-hidden="true" /> All orders
    </Link>
  )

  if (result.status === 'loading') return <>{back}<Loading label="Loading your order…" /></>
  if (result.status === 'error') {
    if (result.error.status === 404 || result.error.status === 400) {
      return (
        <>
          {back}
          <EmptyState icon={PackageSearch} title="Order not found" headingLevel={1} actions={<Link to="/account/orders" className="btn">View my orders</Link>}>
            <p>We couldn’t find this order in your account.</p>
          </EmptyState>
        </>
      )
    }
    return (
      <>
        {back}
        <FormAlert>
          {result.error.message}{' '}
          <button type="button" className="text-btn" onClick={result.reload}>Try again</button>
        </FormAlert>
      </>
    )
  }

  const { shippingAddress: a, totals } = order
  return (
    <>
      {back}
      <header className="account-head order-head">
        <div>
          <p className="eyebrow">Placed {formatOrderDate(order.createdAt, true)}</p>
          <h1>Order {order.number}</h1>
          <p className="muted">{STATUS_INFO[order.status]?.text}</p>
        </div>
        <StatusBadge status={order.status} />
      </header>

      <section className="account-card" aria-label="Order progress">
        <OrderTimeline order={order} />
      </section>

      <div className="order-detail">
        <section className="account-card" aria-labelledby="items-title">
          <h2 id="items-title" className="account-card__title">Items</h2>
          <ul className="order-items" role="list">
            {order.items.map((i, idx) => (
              <li key={idx} className="order-item">
                <Img name={i.imageKey} alt="" ratio="1 / 1" sizes="72px" className="order-item__img" />
                <div className="order-item__body">
                  <strong>{i.name}</strong>
                  {i.options && <span className="muted">{i.options}</span>}
                  {i.components.length > 0 && (
                    <ul className="order-item__parts" role="list">
                      {i.components.map((c, n) => (
                        <li key={n}>
                          {c.roleLabel ? `${c.roleLabel}: ` : ''}
                          {c.name}
                          {c.quantity > 1 ? ` × ${c.quantity}` : ''}
                          {c.details && <span className="muted"> — {c.details}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  <span className="muted">
                    Qty {i.quantity} · {formatPrice(i.unitPrice)} each
                  </span>
                </div>
                <span className="price">{formatPrice(i.total)}</span>
              </li>
            ))}
          </ul>
          <dl className="order-totals">
            <div><dt>Subtotal</dt><dd>{formatPrice(totals.subtotal)}</dd></div>
            {totals.savings > 0 && <div><dt>Set savings</dt><dd>−{formatPrice(totals.savings)}</dd></div>}
            <div><dt>Shipping</dt><dd>{totals.shipping === 0 ? 'Free' : formatPrice(totals.shipping)}</dd></div>
            <div className="order-totals__total"><dt>Total</dt><dd>{formatPrice(totals.total)}</dd></div>
          </dl>
        </section>

        <div className="order-side">
          <section className="account-card" aria-labelledby="ship-title">
            <h2 id="ship-title" className="account-card__title">Shipping</h2>
            <p>
              {order.customer.firstName} {order.customer.lastName}<br />
              {a.address}{a.apartment && `, ${a.apartment}`}<br />
              {a.city}{a.postalCode && ` ${a.postalCode}`}, {a.country}
            </p>
            <p className="muted">
              {order.shippingMethod.name}{order.shippingMethod.eta && ` — ${order.shippingMethod.eta}`}
            </p>
          </section>
          <section className="account-card" aria-labelledby="pay-title">
            <h2 id="pay-title" className="account-card__title">Payment</h2>
            <p>{order.payment.method}</p>
            <p className="muted">{order.payment.status === 'pending' && /cash/i.test(order.payment.method) ? 'Pay when your order arrives' : PAYMENT_STATUS[order.payment.status] ?? ''}</p>
          </section>
          <section className="account-card" aria-labelledby="contact-title">
            <h2 id="contact-title" className="account-card__title">Contact</h2>
            <p>{order.customer.email}<br />{order.customer.phone}</p>
            {order.notes && <p className="muted">Note: {order.notes}</p>}
          </section>
        </div>
      </div>
    </>
  )
}
