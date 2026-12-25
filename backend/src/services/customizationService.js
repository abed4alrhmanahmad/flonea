/**
 * Customer-facing AI customization sessions.
 *
 * No account required: a session is an opaque id plus a secret the browser keeps. Both must be sent
 * on every call, so one customer can never read or continue another customer's session.
 *
 * Cost protection, all enforced server-side and all checked BEFORE the provider is called:
 *   • per-session revision cap (from the product's admin config, default 5)
 *   • a global daily cap across all sessions, reset at 00:00 UTC
 *   • only a SUCCESSFUL generation consumes either budget
 *   • no retries, no fallback provider, no background or on-open generation
 *
 * Sessions live in memory for this process only. Nothing is written to the database and no preview
 * is uploaded, so a restart loses in-flight sessions — the UI says so rather than implying
 * previews are kept forever.
 */
import { randomUUID, randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { badRequest, conflict, forbidden, notFound, unauthorized, unavailable } from '../lib/errors.js'
import { applyInstruction, buildPrompt, describeSpec, emptySpec } from '../lib/customizationSpec.js'
import { applyExactText } from '../lib/embroideryText.js'

/** An unclaimed guest design is kept this long, then swept with its preview. */
const GUEST_EXPIRY_DAYS = 30
const sha256Hex = (value) => createHash('sha256').update(String(value)).digest('hex')

const SESSION_TTL_MS = 2 * 60 * 60 * 1000 // 2 hours
const MAX_TURNS_KEPT = 40
/** The provider accepts 256–1920 per side; keep the long edge here so one image stays ~1MP. */
const OUTPUT_LONG_EDGE = 1024

export const DEFAULT_PRODUCT_CONFIG = Object.freeze({
  enabled: false,
  types: ['embroidery', 'monogram'],
  colors: ['gold', 'silver', 'ivory', 'beige', 'dark-green', 'navy', 'charcoal'],
  placements: ['upper-left', 'upper-right', 'lower-left', 'lower-right', 'centre'],
  fonts: ['script', 'serif', 'sans', 'monogram'],
  maxTextLength: 24,
  maxRevisions: 5,
  surcharge: 0,
})

/** Output size that keeps the product photo's own proportions instead of forcing a square. */
export function outputSize(width, height, longEdge = OUTPUT_LONG_EDGE) {
  if (!width || !height) return { width: longEdge, height: longEdge }
  const scale = longEdge / Math.max(width, height)
  const round16 = (n) => Math.max(256, Math.min(1920, Math.round((n * scale) / 16) * 16))
  return { width: round16(width), height: round16(height) }
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

export function createCustomizationService({ provider, storefront, loadReference, logger, gateway, previews, dailyLimit = 25, forceProducts = [], overrideFile = null, now = () => Date.now() }) {
  const sessions = new Map()
  // DEVELOPMENT ONLY. Lets an admin switch a product on for local testing without writing to the
  // database. Lives in this process, is never persisted, and disappears on restart. The route that
  // sets it is not mounted when NODE_ENV=production.
  // Persisted to a local, gitignored file in DEVELOPMENT ONLY (overrideFile is null in production),
  // because an override that evaporates on every `node --watch` restart makes the customer-facing
  // feature look broken for no reason. Still never touches the database.
  const devOverrides = new Map()
  if (overrideFile) {
    try {
      for (const [id, cfg] of Object.entries(JSON.parse(readFileSync(overrideFile, 'utf8')))) devOverrides.set(id, cfg)
    } catch {
      /* no file yet, or unreadable: start empty */
    }
  }
  const persistOverrides = () => {
    if (!overrideFile) return
    try {
      writeFileSync(overrideFile, JSON.stringify(Object.fromEntries(devOverrides), null, 2))
    } catch (error) {
      logger?.warn?.('customization: could not persist dev overrides', { message: String(error.message).slice(0, 120) })
    }
  }
  let day = new Date(now()).toISOString().slice(0, 10)
  let dailyUsed = 0
  /** Generations in progress. They count against the daily cap, so parallel requests cannot pass it. */
  let dailyPending = 0
  /** AI_CUSTOMER_DAILY_LIMIT=0 / "unlimited": the daily cap stops rejecting requests. The
   *  provider's own quota, rate limits and billing are untouched and still apply. */
  const dailyUnlimited = !Number.isFinite(dailyLimit)
  /** Infinity would serialise to null, so unlimited is reported explicitly. */
  const dailyBudget = () => ({ used: dailyUsed, max: dailyUnlimited ? null : dailyLimit, unlimited: dailyUnlimited })

  function rollDay() {
    const today = new Date(now()).toISOString().slice(0, 10)
    if (today !== day) {
      day = today
      dailyUsed = 0
    }
  }

  function sweep() {
    for (const [id, s] of sessions) if (now() - s.lastAt > SESSION_TTL_MS) sessions.delete(id)
  }

  /** Admin config for a product, merged over the defaults. */
  async function configFor(productId) {
    const data = await storefront.getStorefront()
    const product = (data.products ?? []).find((p) => p.id === productId || p.slug === productId)
    if (!product) throw notFound('product_not_found', 'That product does not exist.')
    const raw = data.aiStudio?.products?.[product.id] ?? {}
    // Local development override (never set in production) — see config.js.
    const forced = forceProducts.includes(product.id) || forceProducts.includes(product.slug)
    const override = devOverrides.get(product.id) ?? null
    return {
      product,
      config: { ...DEFAULT_PRODUCT_CONFIG, ...raw, ...(forced ? { enabled: true } : {}), ...(override ?? {}) },
      source: override ? 'dev-override' : forced ? 'dev-env' : Object.keys(raw).length ? 'saved' : 'default',
    }
  }

  function getOwned(sessionId, secret) {
    sweep()
    const session = sessions.get(sessionId)
    if (!session) throw notFound('session_not_found', 'This customization session has expired. Please start again.')
    if (!secret || !safeEqual(session.secret, secret)) throw forbidden('session_forbidden', 'This customization session belongs to a different browser.')
    return session
  }

  const publicView = (s) => ({
    sessionId: s.id,
    productId: s.productId,
    productName: s.productName,
    spec: s.spec,
    summary: describeSpec(s.spec),
    turns: s.turns.map((t) => ({ role: t.role, text: t.text, at: t.at })),
    revisions: { used: s.revisionsUsed, max: s.maxRevisions, remaining: Math.max(0, s.maxRevisions - s.revisionsUsed) },
    approved: s.approved,
    hasPreview: Boolean(s.preview),
    // The requested text is composited from the spec, so what is shown always matches it exactly.
    exactText: s.spec?.text ?? null,
    exactTextApplied: Boolean(s.textApplied),
    originalImage: s.originalRef,
    surcharge: s.surcharge,
    // Set once the design is approved and saved. This is what a cart line carries.
    customizationId: s.customizationId ?? null,
  })

  /** The service-role client. Previews are private and the table is service-role only. */
  const serviceDb = () => {
    if (!gateway?.service) {
      throw unavailable('customization_unavailable', 'Saving personalised designs is not available right now.')
    }
    return gateway.service
  }

  /** Reads one saved design with the service role, then authorizes the caller against it. */
  async function ownedRow(customizationId, { guestToken, customer }) {
    const { data, error } = await serviceDb()
      .from('customizations')
      .select('*')
      .eq('id', customizationId)
      .maybeSingle()
    if (error) {
      logger?.error?.({ err: error.message }, 'customization read failed')
      throw unavailable('customization_unavailable', 'This design could not be read right now.')
    }
    // A missing row and a row owned by somebody else are deliberately the same
    // answer, so this cannot be used to discover which ids exist.
    const denied = () => forbidden('customization_forbidden', 'This design is not available.')
    if (!data) throw denied()
    if (data.customer_id) {
      if (!customer?.id || data.customer_id !== customer.id) throw denied()
    } else {
      if (!guestToken || !data.guest_token_hash) throw denied()
      if (sha256Hex(guestToken) !== data.guest_token_hash) throw denied()
      if (data.expires_at && new Date(data.expires_at).getTime() <= now()) {
        throw forbidden('customization_expired', 'This design has expired. Please personalise the item again.')
      }
    }
    return data
  }

  return {
    /** Is this product customizable, and with which options? Used by the product page. */
    async availability(productId) {
      const { product, config, source } = await configFor(productId)
      return {
        productId: product.id,
        enabled: Boolean(config.enabled) && provider.isConfigured && product.status === 'active',
        reason: !provider.isConfigured ? 'provider_not_configured' : !config.enabled ? 'disabled_for_product' : null,
        options: { types: config.types, colors: config.colors, placements: config.placements, fonts: config.fonts, maxTextLength: config.maxTextLength },
        maxRevisions: config.maxRevisions,
        surcharge: config.surcharge,
        source,
      }
    },

    /** Opens a session. Deliberately generates NOTHING — the first image needs an explicit action. */
    async start({ productId, selection }) {
      const { product, config } = await configFor(productId)
      if (!config.enabled) throw forbidden('customization_disabled', 'This product cannot be customized.')
      if (!provider.isConfigured) throw unavailable('ai_not_configured', 'Customization is not available right now.')
      if (product.status !== 'active') throw forbidden('customization_disabled', 'This product cannot be customized.')

      sweep()
      const id = randomUUID()
      const session = {
        id,
        secret: randomBytes(24).toString('base64url'),
        productId: product.id,
        productName: product.name,
        selection: selection ?? null,
        config,
        maxRevisions: config.maxRevisions,
        surcharge: config.surcharge,
        spec: emptySpec(product),
        turns: [],
        preview: null,
        originalRef: product.images?.[0] ?? null,
        revisionsUsed: 0,
        approved: false,
        createdAt: now(),
        lastAt: now(),
      }
      sessions.set(id, session)
      logger?.info?.('customization: session started', { product: product.id, session: id })
      return { ...publicView(session), secret: session.secret }
    },

    get(sessionId, secret) {
      const s = getOwned(sessionId, secret)
      s.lastAt = now()
      return publicView(s)
    },

    /** The generated preview, served only to the owner of the session. */
    preview(sessionId, secret) {
      const s = getOwned(sessionId, secret)
      if (!s.preview) throw notFound('no_preview', 'Nothing has been generated yet.')
      return s.preview
    },

    /**
     * One conversational turn: update the spec, then generate. Explicit customer action only.
     */
    async send({ sessionId, secret, message }) {
      const s = getOwned(sessionId, secret)
      const text = String(message ?? '').trim()
      if (!text) throw badRequest('empty_message', 'Describe the change you want.')
      if (s.approved) throw forbidden('session_approved', 'This design was already approved. Start a new session to change it.')

      rollDay()
      if (s.revisionsUsed >= s.maxRevisions) {
        throw forbidden('revision_limit_reached', `You have used all ${s.maxRevisions} revisions for this design.`)
      }
      if (s.generating) throw conflict('generation_in_progress', 'Your previous change is still being prepared. Please wait a moment.')
      if (dailyUsed + dailyPending >= dailyLimit) {
        throw unavailable('daily_limit_reached', 'The design service has reached today’s limit. Please try again tomorrow.')
      }
      // Reserved before the first await and always released, so a failure still costs nothing.
      s.generating = true
      dailyPending += 1
      try {
        return await this.generate(s, text)
      } finally {
        s.generating = false
        dailyPending -= 1
      }
    },

    /** Runs one generation. Only called by send(), which has checked and reserved the budget. */
    async generate(s, text) {

      const isFirstTurn = !s.preview
      s.spec = applyInstruction(s.spec, text, { maxTextLength: s.config.maxTextLength })
      const prompt = buildPrompt({ product: { id: s.productId, name: s.productName, category: s.spec.category }, spec: s.spec, instruction: text, isFirstTurn })

      // First turn edits the ORIGINAL product photo. Later turns edit the PREVIOUS PREVIEW so the
      // change is incremental, while the spec above stays the source of truth for production.
      let referenceBuffer
      let dims
      if (isFirstTurn) {
        const ref = await loadReference(s.productId)
        referenceBuffer = ref.buffer
        dims = ref.dims
        s.originalRef = ref.ref ?? s.originalRef
        s.originalDims = ref.dims
      } else {
        // Iterate on the model's own output, NOT the version carrying the composited text:
        // feeding rendered letters back in makes the model redraw (and mangle) them.
        referenceBuffer = (s.previewClean ?? s.preview).buffer
        dims = s.originalDims ?? (await sharp(referenceBuffer).metadata())
      }
      const { width, height } = outputSize(dims?.width, dims?.height)

      const result = await provider.editImage({ instruction: prompt, reference: { buffer: referenceBuffer }, width, height })

      // Only a success consumes either budget.
      s.revisionsUsed += 1
      dailyUsed += 1
      const generated = Buffer.from(result.image.dataBase64, 'base64')
      s.previewClean = { buffer: generated, mimeType: result.image.mimeType, at: now() }
      // The customer's characters are applied here, not by the model. An image model
      // rewrites, misspells and (in Arabic) disjoins text; the spec is the source of truth.
      const stamped = await applyExactText(generated, s.spec, { logger })
      s.textApplied = stamped.applied
      s.textAppliedReason = stamped.reason ?? null
      if (s.spec.text && !stamped.applied) {
        // Never present a preview whose name we could not guarantee.
        throw unavailable('exact_text_failed', 'Your preview could not be prepared with the exact name you asked for. Please try again.')
      }
      s.preview = { buffer: stamped.buffer, mimeType: result.image.mimeType, at: now() }
      s.turns = [...s.turns, { role: 'customer', text, at: now() }, { role: 'studio', text: describeSpec(s.spec), at: now() }].slice(-MAX_TURNS_KEPT)
      s.lastAt = now()

      logger?.info?.('customization: revision', { session: s.id, product: s.productId, used: s.revisionsUsed, dailyUsed, ms: result.ms })
      return { ...publicView(s), ms: result.ms, daily: dailyBudget() }
    },

    /**
     * Freezes the design and SAVES it, so it survives this process and can be attached to a cart
     * line. The raw guest token is returned exactly once, here: only its SHA-256 digest is stored,
     * so a database leak cannot be replayed as a guest identity.
     */
    async approve({ sessionId, secret }) {
      const s = getOwned(sessionId, secret)
      if (!s.preview) throw badRequest('nothing_to_approve', 'Generate a preview before approving.')
      // Idempotent: approving twice must not create a second row or a second token.
      if (s.customizationId) {
        return { ...publicView(s), customizationId: s.customizationId, guestToken: s.guestToken }
      }

      const db = serviceDb()
      const id = randomUUID()
      const guestToken = randomBytes(32).toString('base64url')

      // Stored as WebP: smaller, and one known type instead of whatever the provider returned.
      const webp = await sharp(s.preview.buffer).webp({ quality: 88 }).toBuffer()
      const previewPath = await previews.save(webp, { customizationId: id, contentType: 'image/webp' })

      const expiresAt = new Date(now() + GUEST_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString()
      const { error } = await db.from('customizations').insert({
        id,
        product_id: s.productId,
        product_name: s.productName,
        guest_token_hash: sha256Hex(guestToken),
        expires_at: expiresAt,
        material_id: s.selection?.material ?? null,
        color_id: s.selection?.color ?? null,
        size_id: s.selection?.size ?? null,
        spec: s.spec,
        summary: describeSpec(s.spec),
        transcript: s.turns.map((t) => ({ role: t.role, text: t.text, at: t.at })),
        revisions_used: s.revisionsUsed,
        original_ref: s.originalRef ?? '',
        preview_path: previewPath,
        // Recorded for provenance. place_order recomputes the charge from store settings.
        surcharge: s.surcharge ?? 0,
        // Providers expose `id` ('gemini' / 'cloudflare'); `name` does not exist, so this used to
        // save an empty string and the Admin could not tell which service made a design.
        provider: provider.id ?? '',
        model: provider.model ?? '',
        approved_at: new Date(now()).toISOString(),
      })
      if (error) {
        // The row is the record of truth; a preview with no row is unreachable, so remove it.
        await previews.remove(previewPath).catch(() => {})
        logger?.error?.({ err: error.message }, 'customization insert failed')
        throw unavailable('customization_unavailable', 'This design could not be saved. Please try again.')
      }

      s.approved = true
      s.customizationId = id
      s.guestToken = guestToken
      s.lastAt = now()
      logger?.info?.('customization: approved and saved', { session: s.id, product: s.productId, customization: id })
      return { ...publicView(s), customizationId: id, guestToken }
    },

    /**
     * Transfers a guest design to the signed-in customer. Atomic and replay-proof in the database
     * (public.claim_customization): the token digest is cleared on success.
     */
    async claim({ customizationId, guestToken }, customer) {
      if (!customer?.id) throw unauthorized('auth_required', 'Please sign in to continue.')
      const { data, error } = await serviceDb().rpc('claim_customization', {
        p_customization_id: customizationId,
        p_guest_token: guestToken,
        p_customer_id: customer.id,
      })
      if (error) {
        logger?.warn?.({ err: error.message, customization: customizationId }, 'customization claim refused')
        throw forbidden('customization_claim_failed', 'This design could not be linked to your account.')
      }
      const row = Array.isArray(data) ? data[0] : data
      logger?.info?.('customization: claimed', { customization: customizationId, customer: customer.id })
      return { customizationId: row?.id ?? customizationId, claimed: true, productId: row?.product_id ?? null }
    },

    /**
     * A short-lived signed URL for an approved preview, for the design's owner (guest token or
     * signed-in customer). There is no public URL for any preview.
     */
    async previewUrl(customizationId, { guestToken, customer }) {
      const row = await ownedRow(customizationId, { guestToken, customer })
      const url = await previews.signedUrl(row.preview_path)
      if (!url) throw unavailable('preview_unavailable', 'This preview could not be opened right now.')
      return { url, expiresIn: 300, summary: row.summary, spec: row.spec, approved: Boolean(row.approved_at) }
    },

    /** Sweeps expired, unclaimed, unordered guest designs and their preview objects. */
    async purgeExpired() {
      const { data, error } = await serviceDb().rpc('purge_expired_customizations')
      if (error) {
        logger?.warn?.({ err: error.message }, 'customization purge failed')
        return { removed: 0 }
      }
      const rows = Array.isArray(data) ? data : []
      for (const row of rows) {
        if (row?.preview_path) await previews.remove(row.preview_path).catch(() => {})
      }
      if (rows.length) logger?.info?.('customization: purged expired designs', { count: rows.length })
      return { removed: rows.length }
    },

    /** DEVELOPMENT ONLY — see devOverrides above. Returns the effective config. */
    async setDevOverride(productId, patch) {
      const { product } = await configFor(productId)
      const current = devOverrides.get(product.id) ?? {}
      const next = { ...current, ...patch }
      devOverrides.set(product.id, next)
      persistOverrides()
      logger?.info?.('customization: dev override set (local only, never written to the database)', { product: product.id, enabled: next.enabled })
      return this.availability(product.id)
    },

    async clearDevOverride(productId) {
      const { product } = await configFor(productId)
      devOverrides.delete(product.id)
      persistOverrides()
      return this.availability(product.id)
    },

    devOverrides: () => Object.fromEntries(devOverrides),

    stats() {
      sweep()
      rollDay()
      return { sessions: sessions.size, daily: { ...dailyBudget(), day } }
    },
  }
}
