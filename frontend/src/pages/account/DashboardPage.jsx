import { Link } from 'react-router-dom'
import { ChevronRight, Heart, Package, Settings, ShoppingBag, UserRound } from 'lucide-react'
import EmptyState from '../../components/ui/EmptyState.jsx'
import { FormAlert, Loading } from '../../components/account/AccountUi.jsx'
import { OrderRow } from '../../components/account/OrderParts.jsx'
import { useCustomer, useMyOrders } from '../../hooks/useCustomer.js'
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js'
import { countByStatus } from '../../lib/orderStatus.js'
import '../../styles/pages.css'

const STATS = [
  ['total', 'Total orders'],
  ['placed', 'Pending'],
  ['processing', 'Processing'],
  ['shipped', 'Shipped'],
  ['delivered', 'Delivered'],
]

const LINKS = [
  { to: '/account/orders', icon: Package, title: 'My Orders', text: 'Track orders and see past purchases' },
  { to: '/account/settings#profile', icon: UserRound, title: 'Profile', text: 'Name, phone and delivery address' },
  { to: '/account/settings#security', icon: Settings, title: 'Account Settings', text: 'Email address and password' },
  { to: '/wishlist', icon: Heart, title: 'Wishlist', text: 'Pieces you saved for later' },
]

export default function DashboardPage() {
  useDocumentTitle('My Account')
  const customer = useCustomer()
  const orders = useMyOrders()
  const counts = countByStatus(orders.data ?? [])
  const firstName = customer.fullName.split(' ')[0]

  return (
    <>
      <header className="account-head">
        <p className="eyebrow">My Account</p>
        <h1>Welcome back{firstName ? `, ${firstName}` : ''}.</h1>
        <p className="muted">Here’s an overview of your orders and account.</p>
      </header>

      <ul className="account-stats" role="list" aria-busy={orders.status === 'loading'} data-reveal-group="fast">
        {STATS.map(([key, label]) => (
          <li key={key} className={key === 'total' ? 'is-total' : ''}>
            <span className="account-stats__value">{orders.status === 'ready' ? counts[key] : '–'}</span>
            <span className="account-stats__label">{label}</span>
          </li>
        ))}
      </ul>

      <section className="account-section" aria-labelledby="recent-title">
        <div className="account-section__head">
          <h2 id="recent-title">Recent orders</h2>
          {orders.data?.length > 0 && (
            <Link to="/account/orders" className="text-btn">
              View all <ChevronRight size={14} aria-hidden="true" />
            </Link>
          )}
        </div>
        {orders.status === 'loading' && !orders.data && <Loading label="Loading your orders…" />}
        {orders.status === 'error' && (
          <FormAlert>
            {orders.error.message}{' '}
            <button type="button" className="text-btn" onClick={orders.reload}>Try again</button>
          </FormAlert>
        )}
        {orders.status === 'ready' && orders.data.length === 0 && (
          <EmptyState icon={ShoppingBag} title="No orders yet" actions={<Link to="/shop" className="btn">Shop Bedding</Link>}>
            <p>When you place an order, it will appear here so you can follow its progress.</p>
          </EmptyState>
        )}
        {orders.data?.length > 0 && (
          <ul className="order-list" role="list" data-reveal-group="fast">
            {orders.data.slice(0, 3).map((o) => (
              <li key={o.id}><OrderRow order={o} /></li>
            ))}
          </ul>
        )}
      </section>

      <section className="account-section" aria-labelledby="links-title">
        <h2 id="links-title" className="visually-hidden">Quick links</h2>
        <ul className="account__tiles" role="list" data-reveal-group="fast">
          {LINKS.map(({ to, icon: Icon, title, text }) => (
            <li key={to}>
              <Link to={to} className="account-tile">
                <Icon size={22} strokeWidth={1.4} aria-hidden="true" />
                <strong>{title}</strong>
                <span className="muted">{text}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
