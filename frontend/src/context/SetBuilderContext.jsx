import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { emptyDraft, resolveSet, sanitizeDraft } from '../lib/customSet.js'
import { readStorage, STORAGE_KEYS, writeStorage } from '../lib/storage.js'
import { useCatalog, useStoreStatus } from '../store/hooks.js'
import { getSnapshot } from '../store/store.js'

const SetBuilderContext = createContext(null)

/** Keeps a stored draft's shape without checking it against the catalog (used until live data loads). */
function structuralDraft(raw) {
  const draft = emptyDraft()
  if (!raw || typeof raw !== 'object') return draft
  for (const role of Object.keys(draft)) {
    const c = raw[role]
    if (!c || typeof c.productId !== 'string' || !c.productId || !c.selection || typeof c.selection !== 'object') continue
    const { material, color, size } = c.selection
    if (![material, color, size].every((v) => typeof v === 'string' && v)) continue
    draft[role] = { productId: c.productId, selection: { material, color, size }, quantity: Math.max(1, Math.floor(Number(c.quantity)) || 1) }
  }
  return draft
}

const readDraft = () => {
  const raw = readStorage(STORAGE_KEYS.setDraft, null)
  return getSnapshot().status.ready ? sanitizeDraft(raw) : structuralDraft(raw)
}

/**
 * The custom set being built (one Pillows & Pillowcases product + one duvet cover).
 * Kept in localStorage so the selection survives moving between collection, product and builder pages.
 */
export function SetBuilderProvider({ children }) {
  const [draft, setDraft] = useState(readDraft)

  // Once the live catalog has loaded, check the stored selection against it (adjusted during render).
  const { ready } = useStoreStatus()
  const [checkedReady, setCheckedReady] = useState(ready)
  if (ready !== checkedReady) {
    setCheckedReady(ready)
    if (ready) setDraft((d) => sanitizeDraft(d))
  }

  useEffect(() => {
    writeStorage(STORAGE_KEYS.setDraft, draft)
  }, [draft])

  // Keep multiple tabs in sync.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === STORAGE_KEYS.setDraft) setDraft(readDraft())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  /** Puts a product + variant + quantity into a role, replacing whatever was there. */
  const setComponent = useCallback((roleId, component) => {
    setDraft((d) => sanitizeDraft({ ...d, [roleId]: component }))
  }, [])
  const setComponentQuantity = useCallback((roleId, quantity) => {
    setDraft((d) => (d[roleId] ? sanitizeDraft({ ...d, [roleId]: { ...d[roleId], quantity } }) : d))
  }, [])
  const removeComponent = useCallback((roleId) => setDraft((d) => ({ ...d, [roleId]: null })), [])
  const clear = useCallback(() => setDraft(emptyDraft()), [])

  // Resolved against the live catalog: prices, stock and eligibility follow Admin changes.
  const catalog = useCatalog()
  const set = useMemo(() => resolveSet(draft, catalog), [draft, catalog])

  const value = useMemo(
    () => ({ draft, set, setComponent, setComponentQuantity, removeComponent, clear }),
    [draft, set, setComponent, setComponentQuantity, removeComponent, clear],
  )

  return <SetBuilderContext.Provider value={value}>{children}</SetBuilderContext.Provider>
}

export function useSetBuilder() {
  const ctx = useContext(SetBuilderContext)
  if (!ctx) throw new Error('useSetBuilder must be used inside <SetBuilderProvider>')
  return ctx
}
