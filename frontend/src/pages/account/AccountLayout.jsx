import { useEffect } from 'react'
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LayoutDashboard, LogOut, Package, Settings } from 'lucide-react'
import { useCustomer } from '../../hooks/useCustomer.js'
import { accountApi, justSignedOut, signOut, updateCustomer } from '../../lib/customerAuth.js'
import { useToast } from '../../context/ToastContext.jsx'
import '../../styles/account.css'

const NAV = [
  { to: '/account', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/account/orders', label: 'My Orders', icon: Package },
  { to: '/account/settings', label: 'Account Settings', icon: Settings },
]

/** Signed-in area: sends visitors to sign in first and brings them back afterwards. */
export default function AccountLayout() {
  const customer = useCustomer()
  const location = useLocation()
  const navigate = useNavigate()
  const { notify } = useToast()
  const signedIn = Boolean(customer)

  // Refresh the profile once per visit (e.g. a confirmed e-mail change), quietly.
  useEffect(() => {
    if (!signedIn) return
    accountApi.me().then(({ user }) => updateCustomer(user)).catch(() => {})
  }, [signedIn])

  if (!customer) {
    if (justSignedOut()) return <Navigate to="/" replace />
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  }

  const onSignOut = () => {
    signOut()
    notify({ title: 'Signed out', message: 'See you soon.' })
    navigate('/', { replace: true })
  }

  return (
    <div className="container page account-area">
      <aside className="account-nav" aria-label="Account">
        <p className="account-nav__who">
          <span className="account-nav__avatar" aria-hidden="true">{(customer.fullName || customer.email).charAt(0).toUpperCase()}</span>
          <span>
            <strong>{customer.fullName || 'Your account'}</strong>
            <span className="muted">{customer.email}</span>
          </span>
        </p>
        <ul role="list">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <li key={to}>
              <NavLink to={to} end={end} className="account-nav__link">
                <Icon size={17} strokeWidth={1.6} aria-hidden="true" /> {label}
              </NavLink>
            </li>
          ))}
          <li>
            <button type="button" className="account-nav__link" onClick={onSignOut}>
              <LogOut size={17} strokeWidth={1.6} aria-hidden="true" /> Log out
            </button>
          </li>
        </ul>
      </aside>
      <div className="account-main">
        <Outlet />
      </div>
    </div>
  )
}
