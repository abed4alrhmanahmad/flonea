import { useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { LayoutDashboard, LogOut, Package, Settings, User } from 'lucide-react'
import { useCustomer } from '../../hooks/useCustomer.js'
import { signOut } from '../../lib/customerAuth.js'
import { useToast } from '../../context/ToastContext.jsx'

const LINKS = [
  { to: '/account', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/account/orders', label: 'My Orders', icon: Package },
  { to: '/account/settings', label: 'Account Settings', icon: Settings },
]

function useSignOut() {
  const navigate = useNavigate()
  const { notify } = useToast()
  return () => {
    signOut()
    notify({ title: 'Signed out', message: 'See you soon.' })
    navigate('/')
  }
}

/** Header account entry: "Sign in" for visitors, an Account menu for signed-in customers (desktop). */
export default function AccountMenu() {
  const customer = useCustomer()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const buttonRef = useRef(null)
  const menuId = useId()
  const location = useLocation()
  const onSignOut = useSignOut()

  // Close on route change, outside click and Escape.
  const [lastPath, setLastPath] = useState(location.pathname)
  if (lastPath !== location.pathname) {
    setLastPath(location.pathname)
    setOpen(false)
  }
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => !wrapRef.current?.contains(e.target) && setOpen(false)
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!customer) {
    const next = location.pathname.startsWith('/account') || ['/login', '/register'].includes(location.pathname) ? '' : `?next=${encodeURIComponent(location.pathname)}`
    return (
      <Link to={`/login${next}`} className="icon-btn header__hide-sm account-menu__signin" aria-label="Sign in or create an account">
        <User size={19} />
      </Link>
    )
  }

  const firstName = customer.fullName.split(' ')[0]
  return (
    <div className="account-menu header__hide-sm" ref={wrapRef}>
      <button
        type="button"
        ref={buttonRef}
        className={`icon-btn account-menu__btn ${open ? 'is-active' : ''}`}
        aria-label={`Account menu${firstName ? ` for ${firstName}` : ''}`}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
      >
        <User size={19} />
        <span className="account-menu__dot" aria-hidden="true" />
      </button>
      {open && (
        <div className="account-menu__panel" id={menuId}>
          <p className="account-menu__who">
            <strong>{customer.fullName || 'My account'}</strong>
            <span className="muted">{customer.email}</span>
          </p>
          <ul role="list">
            {LINKS.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <Link to={to} className="account-menu__item">
                  <Icon size={16} strokeWidth={1.6} aria-hidden="true" /> {label}
                </Link>
              </li>
            ))}
            <li>
              <button type="button" className="account-menu__item" onClick={onSignOut}>
                <LogOut size={16} strokeWidth={1.6} aria-hidden="true" /> Log out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  )
}

/** Account links in the mobile menu. */
export function MobileAccountLinks({ onNavigate }) {
  const customer = useCustomer()
  const onSignOut = useSignOut()
  return (
    <div className="mobile-account">
      <p className="mobile-account__title">{customer ? customer.fullName || customer.email : 'Your account'}</p>
      <ul role="list" className="mobile-menu__secondary">
        {customer ? (
          <>
            {LINKS.map(({ to, label }) => (
              <li key={to}><Link to={to} onClick={onNavigate}>{label}</Link></li>
            ))}
            <li>
              <button type="button" className="mobile-account__logout" onClick={() => { onNavigate(); onSignOut() }}>Log out</button>
            </li>
          </>
        ) : (
          <>
            <li><Link to="/login" onClick={onNavigate}>Log in</Link></li>
            <li><Link to="/register" onClick={onNavigate}>Create account</Link></li>
          </>
        )}
      </ul>
    </div>
  )
}
