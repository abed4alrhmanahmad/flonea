/**
 * Order statuses as customers see them. These are exactly the statuses the database and the Admin use
 * (placed → processing → shipped → delivered, or cancelled); only the wording is customer-facing.
 */
export const ORDER_PROGRESS = ['placed', 'processing', 'shipped', 'delivered']

export const STATUS_INFO = {
  placed: { label: 'Pending', step: 'Order placed', text: 'We’ve received your order and will start preparing it soon.' },
  processing: { label: 'Processing', step: 'Processing', text: 'Your order is being prepared.' },
  shipped: { label: 'Shipped', step: 'Shipped', text: 'Your order is on its way.' },
  delivered: { label: 'Delivered', step: 'Delivered', text: 'Your order has been delivered.' },
  cancelled: { label: 'Cancelled', step: 'Cancelled', text: 'This order was cancelled.' },
}

export const statusLabel = (status) => STATUS_INFO[status]?.label ?? status

/** { total, placed, processing, shipped, delivered, cancelled } */
export function countByStatus(orders = []) {
  const counts = { total: orders.length, placed: 0, processing: 0, shipped: 0, delivered: 0, cancelled: 0 }
  for (const o of orders) if (o.status in counts) counts[o.status] += 1
  return counts
}

/**
 * Timeline steps for one order: [{ status, label, state: 'done' | 'current' | 'upcoming', at }].
 * A cancelled order shows the steps it reached, then "Cancelled".
 */
export function timelineSteps(order) {
  const reached = new Map()
  for (const h of order.history ?? []) if (!reached.has(h.status)) reached.set(h.status, h.at)
  if (!reached.has('placed')) reached.set('placed', order.createdAt)

  if (order.status === 'cancelled') {
    const steps = ORDER_PROGRESS.filter((s) => reached.has(s)).map((s) => ({ status: s, label: STATUS_INFO[s].step, state: 'done', at: reached.get(s) }))
    return [...steps, { status: 'cancelled', label: STATUS_INFO.cancelled.step, state: 'current', at: reached.get('cancelled') ?? order.updatedAt }]
  }
  const current = Math.max(0, ORDER_PROGRESS.indexOf(order.status))
  return ORDER_PROGRESS.map((s, i) => ({
    status: s,
    label: STATUS_INFO[s].step,
    state: i < current ? 'done' : i === current ? (s === 'delivered' ? 'done' : 'current') : 'upcoming',
    at: i <= current ? reached.get(s) ?? null : null,
  }))
}

export const formatOrderDate = (iso, withTime = false) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) }) : ''
