/**
 * Is AI customization switched on for this product?
 *
 * Asked of the API rather than read from the catalog: the setting lives in store content, and the
 * backend is the only authority on whether the provider is configured and the product is active.
 * Returns null until known, so the button never flashes on for products that can't be customized.
 */
import { useEffect, useState } from 'react'
import { customizationApi } from '../lib/customization.js'

export function useCustomizationAvailability(productId) {
  const [availability, setAvailability] = useState(null)

  useEffect(() => {
    if (!productId) return undefined
    let alive = true
    customizationApi
      .availability(productId)
      .then((a) => alive && setAvailability(a))
      .catch(() => alive && setAvailability({ enabled: false })) // offline or old backend: just hide it
    return () => {
      alive = false
    }
  }, [productId])

  return availability
}
