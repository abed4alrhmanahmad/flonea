import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { accountApi, getCustomer, subscribeCustomer } from '../lib/customerAuth.js'

/** The signed-in customer's profile, or null. Re-renders on sign-in, sign-out and profile changes (all tabs). */
export function useCustomer() {
  return useSyncExternalStore(subscribeCustomer, getCustomer, () => null)
}

/**
 * Loads data for the signed-in customer: { status: 'loading' | 'ready' | 'error', data, error, reload }.
 * `load` is called again when `key` changes.
 */
export function useAccountData(load, key) {
  const [state, setState] = useState({ key: null, data: null, error: null })
  const [attempt, setAttempt] = useState(0)
  const stateKey = `${key}|${attempt}`

  useEffect(() => {
    let cancelled = false
    load()
      .then((data) => !cancelled && setState({ key: stateKey, data, error: null }))
      .catch((error) => !cancelled && setState({ key: stateKey, data: null, error }))
    return () => {
      cancelled = true
    }
    // `load` is identified by `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey])

  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  if (state.key !== stateKey) return { status: 'loading', data: state.data, error: null, reload }
  return state.error ? { status: 'error', data: null, error: state.error, reload } : { status: 'ready', data: state.data, error: null, reload }
}

/** The customer's orders, newest first. */
export const useMyOrders = () => useAccountData(() => accountApi.orders().then((r) => r.orders), 'orders')
