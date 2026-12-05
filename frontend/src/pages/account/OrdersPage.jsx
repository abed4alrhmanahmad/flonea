import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ShoppingBag } from 'lucide-react'
import EmptyState from '../../components/ui/EmptyState.jsx'
import { FormAlert, Loading } from '../../components/account/AccountUi.jsx'
import { OrderRow } from '../../components/account/OrderParts.jsx'
import { useMyOrders } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { countByStatus, ORDER_PROGRESS, statusLabel } from '../../lib/orderStatus.js'

const FILTERS = ['all', ...ORDER_PROGRESS, 'cancelled']

export default function OrdersPage() {
  useDocumentTitle('My Orders')
  const orders = useMyOrders()
  const [filter, setFilter] = useState('all')
  const counts = countByStatus(orders.data ?? [])
  const list = (orders.data ?? []).filter((o) => filter === 'all' || o.status === filter)

  return (
    <>
      <header className="account-head">
        <p className="eyebrow">My Account</p>
        <h1>My Orders</h1>
        <p className="muted">Every order you’ve placed with your account, newest first.</p>
      </header>

      {orders.status === 'loading' && !orders.data && <Loading label="Loading your orders…" />}
      {orders.status === 'error' && (
        <FormAlert>
          {orders.error.message}{' '}
          <button type="button" className="text-btn" onClick={orders.reload}>Try again</button>
        </FormAlert>
      )}
      {orders.status === 'ready' && orders.data.length === 0 && (
        <EmptyState icon={ShoppingBag} title="No orders yet" actions={<Link to="/shop" className="btn">Shop Bedding</Link>}>
          <p>Your orders will appear here once you’ve checked out.</p>
        </EmptyState>
      )}

      {orders.data?.length > 0 && (
        <>
          <div className="order-filters" role="group" aria-label="Filter by status">
            {FILTERS.filter((f) => f === 'all' || counts[f] > 0).map((f) => (
              <button key={f} type="button" className={`chip ${filter === f ? 'chip--active' : ''}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {f === 'all' ? `All (${counts.total})` : `${statusLabel(f)} (${counts[f]})`}
              </button>
            ))}
          </div>
          <ul className="order-list" role="list" data-reveal-group="fast">
            {list.map((o) => (
              <li key={o.id}><OrderRow order={o} /></li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}
