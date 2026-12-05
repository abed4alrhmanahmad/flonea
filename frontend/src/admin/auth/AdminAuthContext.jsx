import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { clearAdminData } from '../../store/store.js'
import { apiAuthProvider } from './apiAuthProvider.js'

const AdminAuthContext = createContext(null)

/**
 * Admin session state on top of an auth provider (Supabase Auth through the FLONEA API by default).
 * The server verifies the session on every Admin request; this context only decides what to render.
 */
export function AdminAuthProvider({ provider = apiAuthProvider, children }) {
  const [session, setSession] = useState(() => provider.getSession())

  // Sign-in / sign-out / expiry (also from another tab or a refused refresh) update the UI.
  useEffect(() => provider.onChange?.(() => setSession(provider.getSession())), [provider])

  // When the session ends, admin-only data (drafts, orders, activity) leaves this page's memory.
  useEffect(() => {
    if (!session) clearAdminData()
  }, [session])

  const signIn = useCallback(
    async (credentials) => {
      const result = await provider.signIn(credentials)
      if (result.ok) setSession(result.session)
      return result
    },
    [provider],
  )

  const signOut = useCallback(() => {
    provider.signOut()
    setSession(null)
  }, [provider])

  const value = useMemo(() => ({ session, provider, signIn, signOut }), [session, provider, signIn, signOut])
  return <AdminAuthContext.Provider value={value}>{children}</AdminAuthContext.Provider>
}

export function useAdminAuth() {
  const ctx = useContext(AdminAuthContext)
  if (!ctx) throw new Error('useAdminAuth must be used inside <AdminAuthProvider>')
  return ctx
}

/**
 * Route guard: without a session, admin URLs redirect to the login page (remembering where the user was
 * going). Navigation only — the API refuses every Admin request without a valid admin session.
 */
export function RequireAdmin({ children }) {
  const { session } = useAdminAuth()
  const location = useLocation()
  if (!session) return <Navigate to="/admin/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}` }} />
  return children
}
