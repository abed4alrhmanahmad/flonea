/**
 * AI Studio — provider spike (backend only).
 *
 * Takes a real FLONEA product, sends its own photograph to an image provider as the reference, and
 * asks for a customization (embroidered name, monogram, placement…).
 *
 * Deliberately NOT done in this phase: no database writes, no Storage writes, no cart/order link.
 * Generated previews are returned inline to the signed-in admin who asked for them and are never
 * persisted, so they cannot become publicly reachable and cannot overwrite a product photo.
 *
 * Cost protection: a hard server-side budget caps how many images may be generated in this process.
 * It is checked BEFORE the provider is called, is decremented only on success, and there are no
 * retries anywhere in the stack — a failed call never silently triggers another paid request.
 */
import { badRequest, forbidden, notFound, unavailable } from '../lib/errors.js'

/**
 * The product must survive the edit. This frames the request as a localised addition to an existing
 * photograph rather than "make me a pillow", which is what stops the model inventing a new product.
 */
export function buildInstruction({ product, request }) {
  const kind = product.categoryName || product.category || 'bedding product'
  return [
    `This is a photograph of an existing product: ${product.name} (${kind}).`,
    `Apply exactly this customization: ${request}`,
    'Keep the product itself unchanged: same shape, fabric, texture, colour, folds, lighting, shadows, camera angle and background.',
    'Do not restyle, re-render or replace the product, and do not add any other object.',
    'The customization must look physically applied to the fabric, following its folds and lighting.',
    'If text was requested, reproduce it exactly as written, spelled character for character.',
  ].join(' ')
}

/** Product photos are library keys ("duvetWhite3"), site paths ("/images/x.jpg") or absolute URLs. */
export function resolveImageUrl(ref, { siteUrl }) {
  const value = String(ref ?? '').trim()
  if (!value) return null
  if (/^https?:\/\//i.test(value)) return value
  if (!siteUrl) return null
  if (value.startsWith('/')) return `${siteUrl}${value}`
  return `${siteUrl}/images/${value}-lg.jpg` // library key -> the largest static copy
}

/**
 * SSRF guard. Product image references come from admin-editable data, so an absolute URL is only
 * fetched when its origin is one we already trust: the storefront itself or the project's Supabase
 * Storage host. Everything else (internal IPs, metadata endpoints, arbitrary hosts) is refused.
 */
export function isAllowedReferenceUrl(url, { siteUrl, storageUrl }) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false
  const allowed = [siteUrl, storageUrl].filter(Boolean).map((u) => {
    try {
      return new URL(u).origin
    } catch {
      return null
    }
  })
  return allowed.includes(parsed.origin)
}

export function createAiStudioService({ providers, defaultProvider, storefront, siteUrl, storageUrl, fetchImpl = globalThis.fetch, logger, maxGenerations = 2 }) {
  let used = 0
  /** Generations in progress. They count against the cap, so parallel requests cannot pass it. */
  let pending = 0

  const pick = (name) => {
    const id = name || defaultProvider
    const provider = providers[id]
    if (!provider) throw badRequest('ai_unknown_provider', `Unknown provider "${id}".`)
    return provider
  }

  /** True when the local counter is switched off (AI_MAX_GENERATIONS=0 / "unlimited"). */
  const unlimited = !Number.isFinite(maxGenerations)

  /**
   * The local budget, checked before any paid call. When unlimited, this never rejects — but the
   * provider's own quota, rate limits and billing are untouched and still apply.
   */
  function assertBudget() {
    if (used + pending >= maxGenerations) {
      throw forbidden('ai_test_limit_reached', `Test limit reached: ${used}/${maxGenerations} generations used. Restart the server to reset.`)
    }
  }

  /** JSON-safe: Infinity would serialise to null, so unlimited is reported explicitly. */
  const budget = () => ({
    used,
    max: unlimited ? null : maxGenerations,
    remaining: unlimited ? null : Math.max(0, maxGenerations - used),
    unlimited,
  })

  /** Downloads a product photo once. Returns both encodings so any provider can use it. */
  async function loadReference(url) {
    if (!isAllowedReferenceUrl(url, { siteUrl, storageUrl })) {
      throw badRequest('reference_not_allowed', 'That product image is not on an allowed host.')
    }
    let res
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000), redirect: 'error' })
    } catch {
      throw unavailable('reference_unavailable', 'The product image could not be loaded.')
    }
    if (!res.ok) throw unavailable('reference_unavailable', `The product image could not be loaded (HTTP ${res.status}).`)
    const mimeType = String(res.headers.get('content-type') ?? '').split(';')[0].trim() || 'image/jpeg'
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType)) {
      throw badRequest('reference_bad_type', `Unsupported product image type: ${mimeType}.`)
    }
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > 20 * 1024 * 1024) throw badRequest('reference_too_large', 'That product image is too large to use.')
    return { mimeType, dataBase64: buffer.toString('base64'), buffer, bytes: buffer.length, url }
  }

  async function findProduct(productId) {
    const data = await storefront.getStorefront()
    const product = (data.products ?? []).find((p) => p.id === productId || p.slug === productId)
    if (!product) throw notFound('product_not_found', 'That product does not exist.')
    return product
  }

  return {
    status() {
      return {
        defaultProvider,
        providers: Object.fromEntries(Object.entries(providers).map(([id, p]) => [id, { configured: p.isConfigured, model: p.model }])),
        generations: budget(),
      }
    },

    /** First turn: customize a real product photo. */
    async customize({ productId, request, provider: providerName, imageSize }) {
      if (!request || typeof request !== 'string' || !request.trim()) {
        throw badRequest('ai_bad_request', 'Describe the customization you want.')
      }
      const provider = pick(providerName)
      if (!provider.isConfigured) throw unavailable('ai_not_configured', `The "${provider.id}" provider is not configured on this server.`)
      assertBudget()

      // Reserved before the first await and always released, so a failure still costs nothing.
      pending += 1
      let product, url, instruction, result
      try {
        product = await findProduct(productId)
        url = resolveImageUrl(product.images?.[0], { siteUrl })
        if (!url) throw badRequest('no_reference_image', 'That product has no image to customize.')

        const reference = await loadReference(url)
        instruction = buildInstruction({ product, request: request.trim() })
        result = await provider.editImage({ instruction, reference, imageSize })
        used += 1 // only a SUCCESSFUL generation consumes the budget
      } finally {
        pending -= 1
      }
      logger?.info?.('ai studio: customize', { provider: provider.id, product: product.id, model: result.model, ms: result.ms, used, max: unlimited ? 'unlimited' : maxGenerations })
      return {
        product: { id: product.id, name: product.name, referenceUrl: url },
        provider: provider.id,
        instruction,
        generations: budget(),
        ...result,
      }
    },
  }
}
