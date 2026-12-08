import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowUp, Eye, ReceiptText, Sparkles, Trash2 } from 'lucide-react'
import Drawer from '../../components/ui/Drawer.jsx'
import EmptyState from '../../components/ui/EmptyState.jsx'
import Img from '../../components/ui/Img.jsx'
import { formatPrice, pluralize } from '../../lib/format.js'
import { ORDER_STATUSES } from '../../store/schema.js'
import { useStore } from '../../store/hooks.js'
import { deleteOrder, updateOrderStatus } from '../../store/store.js'
import { useToast } from '../../context/ToastContext.jsx'
import { useConfirm } from '../components/ConfirmContext.jsx'
import { Card, DemoNote, PageHeader, SearchInput, SelectField, StatusBadge, TextField } from '../components/ui.jsx'
import { formatDateTime } from '../lib/listUtils.js'

const STATUS_LABEL = { placed: 'Placed', processing: 'Processing', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' }
const customerName = (o) => `${o.customer.firstName} ${o.customer.lastName}`.trim() || o.customer.email || 'Unknown'

/**
 * An AI-personalised order line, for production. The structured design options - not the generated
 * image - are what the item is actually made from, so they come first; the preview is a reference.
 * `previewUrl` is a short-lived signed URL minted per request: private previews have no public URL.
 */
function CustomizationDetails({ c }) {
  const fields = [
    ['Type', c.design.type],
    ['Text', c.design.text],
    ['Placement', c.design.placement],
    ['Thread colour', c.design.color],
    ['Font', c.design.font],
    ['Size', c.design.size],
  ].filter(([, value]) => value)

  return (
    <div className="adm-cz">
      <div className="adm-cz__head">
        <Sparkles size={14} aria-hidden="true" />
        <strong>Personalised with AI</strong>
        {c.surcharge > 0 && <span className="adm-cz__fee">+{formatPrice(c.surcharge)}</span>}
      </div>

      {fields.length > 0 && (
        <dl className="adm-cz__spec">
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {c.instructions.length > 0 && (
        <div className="adm-cz__asked">
          <span className="muted">What the customer asked for</span>
          <ul role="list">
            {c.instructions.map((text, i) => (
              <li key={i}>“{text}”</li>
            ))}
          </ul>
        </div>
      )}

      <div className="adm-cz__foot">
        {c.previewUrl ? (
          <a href={c.previewUrl} target="_blank" rel="noreferrer noopener" className="adm-cz__preview">
            <img src={c.previewUrl} alt={`Approved design: ${c.summary}`} loading="lazy" />
            <span>Open approved preview</span>
          </a>
        ) : (
          <span className="muted">{c.hasPreview ? 'Preview unavailable right now.' : 'No preview saved.'}</span>
        )}
        <span className="muted adm-cz__status">
          {c.approvedAt ? `Approved ${formatDateTime(c.approvedAt)}` : 'Not approved'}
          {c.orderedAt ? ' · saved with this order' : ''}
          {c.revisionsUsed ? ` · ${pluralize(c.revisionsUsed, 'revision')}` : ''}
        </span>
      </div>
    </div>
  )
}

function OrderDetail({ order, onClose }) {
  const { notify } = useToast()
  const confirm = useConfirm()
  const [status, setStatus] = useState(order.status)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const applyStatus = async (next = status) => {
    if (busy) return
    if (next === 'cancelled') {
      const ok = await confirm({
        title: `Cancel order ${order.number}?`,
        message: 'Its items go back into stock. A cancelled order can’t be reopened. The customer is not e-mailed — contact them yourself if needed.',
        confirmLabel: 'Cancel order',
        tone: 'danger',
      })
      if (!ok) return
    }
    setBusy(true)
    const result = await updateOrderStatus(order.id, next, note)
    setBusy(false)
    if (!result.ok) return notify({ tone: 'error', title: 'Couldn’t update the order', message: result.error })
    setNote('')
    setStatus(next)
    notify({ title: `${order.number}: ${STATUS_LABEL[next]}`, message: next === 'cancelled' ? 'Its stock was returned. No e-mail was sent.' : 'Saved. No e-mail was sent to the customer.' })
  }

  const remove = async () => {
    const ok = await confirm({ title: `Delete cancelled order ${order.number}?`, message: 'The order and its history are removed permanently. This can’t be undone.', confirmLabel: 'Delete order', tone: 'danger' })
    if (!ok) return
    setBusy(true)
    const result = await deleteOrder(order.id)
    setBusy(false)
    if (!result.ok) return notify({ tone: 'error', title: 'Couldn’t delete the order', message: result.error })
    notify({ tone: 'info', title: `Deleted ${order.number}` })
    onClose()
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Order ${order.number}`}
      side="right"
      className="adm-drawer"
      footer={
        <>
          {order.status === 'cancelled' && (
            <button type="button" className="btn btn--light btn--sm" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>
              <Trash2 size={14} aria-hidden="true" /> Delete
            </button>
          )}
          <button type="button" className="btn btn--sm" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <div className="adm-inline">
        <StatusBadge status={order.status} />
        <span className="muted">{formatDateTime(order.createdAt)}</span>
      </div>
      {order.payment?.method && <DemoNote>Payment: {order.payment.method}. Nothing is charged online.</DemoNote>}

      <section className="adm-stack" aria-label="Customer and delivery">
        <dl className="adm-dl">
          <dt>Customer</dt>
          <dd>{customerName(order)}</dd>
          <dt>Email</dt>
          <dd>{order.customer.email || '—'}</dd>
          <dt>Phone</dt>
          <dd>{order.customer.phone || '—'}</dd>
          <dt>Ship to</dt>
          <dd>
            {[order.shippingAddress.address, order.shippingAddress.apartment].filter(Boolean).join(', ') || '—'}
            <br />
            {[order.shippingAddress.city, order.shippingAddress.postalCode].filter(Boolean).join(' ')}
            {order.shippingAddress.country && `, ${order.shippingAddress.country}`}
          </dd>
          <dt>Delivery</dt>
          <dd>
            {order.shippingMethod.name || '—'}
            {order.shippingMethod.eta && <span className="muted"> · {order.shippingMethod.eta}</span>}
          </dd>
          {order.notes && (
            <>
              <dt>Notes</dt>
              <dd>{order.notes}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="adm-stack" aria-labelledby="order-items" style={{ gap: 'var(--space-2)' }}>
        <h3 id="order-items" className="adm-card__title">
          Items
        </h3>
        <ul className="adm-order-lines" role="list">
          {order.items.map((item, i) => (
            <li key={i} className="adm-order-line">
              <Img name={item.imageKey} alt="" ratio="1 / 1" sizes="48px" />
              <div>
                <strong>{item.name}</strong> × {item.quantity}
                {item.type === 'custom-set' ? (
                  <ul className="adm-order-line__set" role="list" aria-label="Items in this custom set">
                    {item.components.map((c) => (
                      <li key={c.role}>
                        <strong>{c.roleLabel}:</strong> {c.quantity} × {c.name} — {c.details} · {formatPrice(c.unitPrice)} each
                      </li>
                    ))}
                    <li className="muted">One grouped custom set · regular prices, no set discount</li>
                  </ul>
                ) : (
                  item.options && <div className="muted">{item.options}</div>
                )}
                {item.customization && <CustomizationDetails c={item.customization} />}
              </div>
              <span className="price">{formatPrice(item.total)}</span>
            </li>
          ))}
        </ul>
        <dl className="adm-totals">
          <div>
            <dt>Subtotal ({pluralize(order.totals.itemCount, 'item')})</dt>
            <dd>{formatPrice(order.totals.subtotal)}</dd>
          </div>
          {order.totals.savings > 0 && (
            <div>
              <dt>Ready-made set savings</dt>
              <dd>−{formatPrice(order.totals.savings)}</dd>
            </div>
          )}
          <div>
            <dt>Shipping</dt>
            <dd>{order.totals.shipping === 0 ? 'Free' : formatPrice(order.totals.shipping)}</dd>
          </div>
          <div className="is-total">
            <dt>Total</dt>
            <dd>{formatPrice(order.totals.total)}</dd>
          </div>
        </dl>
      </section>

      <section className="adm-stack adm-card" aria-labelledby="order-status" style={{ gap: 'var(--space-3)' }}>
        <h3 id="order-status" className="adm-card__title">
          Update status
        </h3>
        <div className="adm-form-grid">
          <SelectField label="Status" value={status} onChange={setStatus} options={ORDER_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))} />
          <TextField label="Note (optional)" value={note} maxLength={300} onChange={setNote} placeholder="e.g. Packed for pick-up" />
        </div>
        <div className="adm-inline">
          <button type="button" className="btn btn--sm" onClick={() => applyStatus()} disabled={busy || (status === order.status && !note.trim())}>
            {busy ? 'Saving…' : 'Save status'}
          </button>
          {order.status !== 'cancelled' && (
            <button type="button" className="btn btn--light btn--sm" onClick={() => applyStatus('cancelled')} disabled={busy}>
              Cancel order
            </button>
          )}
        </div>
        <p className="adm-field__hint">A status change is saved to the order and its history. Cancelling returns the items to stock and can’t be undone. No e-mails are sent.</p>
        <ol className="adm-timeline" role="list" aria-label="Status history">
          {[...order.history].reverse().map((h, i) => (
            <li key={i}>
              <span>
                <strong>{STATUS_LABEL[h.status] ?? h.status}</strong> <span className="muted">· {formatDateTime(h.at)}</span>
              </span>
              {h.note && <span className="muted">{h.note}</span>}
            </li>
          ))}
        </ol>
      </section>
    </Drawer>
  )
}

export default function OrdersPage() {
  const { orders } = useStore()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [asc, setAsc] = useState(false)
  const [openId, setOpenId] = useState(null)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = orders.filter((o) => {
      if (status !== 'all' && o.status !== status) return false
      if (q && !`${o.number} ${customerName(o)} ${o.customer.email} ${o.items.map((i) => i.name).join(' ')}`.toLowerCase().includes(q)) return false
      return true
    })
    return [...list].sort((a, b) => (asc ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)))
  }, [orders, query, status, asc])

  const open = orders.find((o) => o.id === openId)

  return (
    <>
      <PageHeader title="Orders" description="Orders placed through the storefront checkout (guest checkout, Cash on Delivery), newest first." />

      {orders.length === 0 ? (
        <Card>
          <EmptyState
            icon={ReceiptText}
            title="No orders yet"
            actions={
              <a href="/shop" target="_blank" rel="noopener noreferrer" className="btn btn--sm">
                Open the store
              </a>
            }
          >
            <p>Orders appear here as soon as a customer completes the checkout.</p>
          </EmptyState>
        </Card>
      ) : (
        <Card className="adm-card--flush">
          <div className="adm-card__head" style={{ marginBottom: 0 }}>
            <div className="adm-toolbar" style={{ width: '100%' }}>
              <SearchInput value={query} onChange={setQuery} placeholder="Search order, customer or product" label="Search orders" />
              <label className="adm-filter">
                Status
                <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="all">All statuses</option>
                  {ORDER_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="adm-table-wrap">
            <table className="adm-table">
              <caption className="visually-hidden">Orders</caption>
              <thead>
                <tr>
                  <th>Order</th>
                  <th aria-sort={asc ? 'ascending' : 'descending'}>
                    <button type="button" className="adm-sort" onClick={() => setAsc((a) => !a)}>
                      Date {asc ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}
                    </button>
                  </th>
                  <th>Customer</th>
                  <th>Items</th>
                  <th className="num">Total</th>
                  <th>Status</th>
                  <th className="actions">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((o) => (
                  <tr key={o.id}>
                    <td className="nowrap">
                      <button type="button" className="text-btn" style={{ color: 'var(--text)', fontWeight: 500 }} onClick={() => setOpenId(o.id)}>
                        {o.number}
                      </button>
                    </td>
                    <td className="nowrap">{formatDateTime(o.createdAt)}</td>
                    <td>
                      <div>{customerName(o)}</div>
                      <div className="muted" style={{ fontSize: 'var(--fs-xs)' }}>
                        {o.customer.email}
                      </div>
                    </td>
                    <td>
                      {o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}
                      {o.items.some((i) => i.type === 'custom-set') && <div className="muted" style={{ fontSize: 'var(--fs-xs)' }}>Includes a custom bedding set</div>}
                    </td>
                    <td className="num">{formatPrice(o.totals.total)}</td>
                    <td>
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="actions">
                      <button type="button" className="adm-icon-btn" onClick={() => setOpenId(o.id)} aria-label={`View order ${o.number}`} title="View details">
                        <Eye size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 && <p className="muted" style={{ padding: 'var(--space-4)' }}>No orders match these filters.</p>}
          <div className="adm-table-foot">
            <span>
              {visible.length} of {orders.length} orders · Placing an order reserves its stock; cancelling returns it. <Link to="/admin/inventory">Inventory</Link>
            </span>
          </div>
        </Card>
      )}

      {open && <OrderDetail key={open.id} order={open} onClose={() => setOpenId(null)} />}
    </>
  )
}
