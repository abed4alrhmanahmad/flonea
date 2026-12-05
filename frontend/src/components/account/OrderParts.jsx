import { Link } from 'react-router-dom'
import { Check, ChevronRight, X } from 'lucide-react'
import Img from '../ui/Img.jsx'
import { formatPrice } from '../../lib/format.js'
import { formatOrderDate, timelineSteps } from '../../lib/orderStatus.js'
import { StatusBadge } from './AccountUi.jsx'

/** One order in a list: number, date, status, total and the first product images. */
export function OrderRow({ order }) {
  const shown = order.items.slice(0, 3)
  const more = order.items.length - shown.length
  return (
    <Link to={`/account/orders/${order.id}`} className="order-row">
      <span className="order-row__thumbs" aria-hidden="true">
        {shown.map((i, idx) => (
          <Img key={idx} name={i.imageKey} alt="" ratio="1 / 1" sizes="48px" />
        ))}
        {more > 0 && <span className="order-row__more">+{more}</span>}
      </span>
      <span className="order-row__main">
        <strong>Order {order.number}</strong>
        <span className="muted">
          {formatOrderDate(order.createdAt)} · {order.totals.itemCount} item{order.totals.itemCount === 1 ? '' : 's'}
        </span>
      </span>
      <StatusBadge status={order.status} />
      <span className="order-row__total price">{formatPrice(order.totals.total)}</span>
      <ChevronRight size={18} className="order-row__chev" aria-hidden="true" />
    </Link>
  )
}

/** Visual progress of an order through the real statuses (placed → processing → shipped → delivered). */
export function OrderTimeline({ order }) {
  const steps = timelineSteps(order)
  return (
    <ol className={`timeline ${order.status === 'cancelled' ? 'timeline--cancelled' : ''}`} aria-label="Order progress" style={{ '--steps': steps.length }}>
      {steps.map((s) => (
        <li key={s.status} className={`timeline__step is-${s.state} ${s.status === 'cancelled' ? 'is-cancelled' : ''}`} aria-current={s.state === 'current' ? 'step' : undefined}>
          <span className="timeline__dot" aria-hidden="true">
            {s.status === 'cancelled' ? <X size={13} strokeWidth={2.4} /> : s.state === 'done' ? <Check size={13} strokeWidth={2.4} /> : null}
          </span>
          <span className="timeline__label">
            <strong>{s.label}</strong>
            <span className="muted">{s.at ? formatOrderDate(s.at, true) : s.state === 'upcoming' ? 'Upcoming' : ''}</span>
          </span>
          <span className="visually-hidden">{s.state === 'done' ? '(completed)' : s.state === 'current' ? '(current status)' : '(not yet)'}</span>
        </li>
      ))}
    </ol>
  )
}
