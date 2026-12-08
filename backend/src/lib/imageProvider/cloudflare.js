/**
 * Cloudflare Workers AI image provider — FLUX.2 [klein] 9B.
 *
 *   POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/@cf/black-forest-labs/flux-2-klein-9b
 *   multipart/form-data: prompt, input_image_0..input_image_3 (raw binary), width, height, guidance, seed
 *
 * Documented constraints that shape this implementation (Cloudflare changelog, Jan 2026):
 *   • the model ALWAYS takes multipart form data, even for a plain prompt
 *   • reference images must be named input_image_0 … input_image_3 (max 4) and sent as BINARY
 *   • "All input images must be smaller than 512x512" — so the product photo is downscaled first
 *   • `steps` is not accepted (distilled model, fixed at 4)
 *   • width/height: 256-1920
 *
 * The account id and API token stay on the server: they are only ever used to build the URL and the
 * Authorization header, and are redacted from any text that could reach a response or a log.
 */
import sharp from 'sharp'
import { HttpError, badRequest, unavailable } from '../errors.js'

export const CF_IMAGE_MODEL = '@cf/black-forest-labs/flux-2-klein-9b'
/** Documented cap is "smaller than 512x512"; stay strictly under it. */
export const MAX_REFERENCE_EDGE = 480
export const MAX_REFERENCE_IMAGES = 4

const runUrl = (accountId, model) => `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`

/** Removes credentials from any text before it can reach a response or a log. */
export function redact(text, ...secrets) {
  let out = String(text)
  for (const s of secrets) if (s) out = out.split(s).join('[redacted]')
  return out
}

/**
 * Downscales a reference image to satisfy the model's "smaller than 512x512" rule.
 * Returns PNG bytes; the original file is never touched.
 */
export async function prepareReference(buffer, edge = MAX_REFERENCE_EDGE) {
  const out = await sharp(buffer, { limitInputPixels: 268402689 })
    .rotate()
    .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer()
  const meta = await sharp(out).metadata()
  return { buffer: out, width: meta.width, height: meta.height }
}

/** Pulls the base64 image out of Cloudflare's reply, with or without the `result` envelope. */
export function extractImage(payload) {
  const data = payload?.result ?? payload
  const b64 = typeof data?.image === 'string' ? data.image : null
  return b64 ? { mimeType: 'image/png', dataBase64: b64 } : null
}

export function createCloudflareImageProvider({
  accountId,
  apiToken,
  model = CF_IMAGE_MODEL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 120_000,
  now = () => Date.now(),
}) {
  const configured = Boolean(accountId && apiToken)
  const scrub = (text) => redact(text, apiToken, accountId)

  /**
   * One generation. `references` are already-prepared PNG buffers (≤ 480px).
   * No retries anywhere: a failure is reported, never repeated, so a free quota cannot be burned.
   */
  async function run({ prompt, references = [], width = 1024, height = 1024, guidance, seed }) {
    if (!configured) throw unavailable('ai_not_configured', 'Cloudflare image generation is not configured on this server.')
    if (!prompt || typeof prompt !== 'string') throw badRequest('ai_bad_request', 'A prompt is required.')
    if (references.length > MAX_REFERENCE_IMAGES) throw badRequest('ai_too_many_references', `At most ${MAX_REFERENCE_IMAGES} reference images are supported.`)

    const form = new FormData()
    form.append('prompt', prompt)
    references.forEach((buf, i) => {
      // Documented field names — input_image_0 … input_image_3, raw binary.
      form.append(`input_image_${i}`, new Blob([buf], { type: 'image/png' }), `reference_${i}.png`)
    })
    form.append('width', String(width))
    form.append('height', String(height))
    if (guidance !== undefined) form.append('guidance', String(guidance))
    if (seed !== undefined) form.append('seed', String(seed))

    const started = now()
    let response
    try {
      response = await fetchImpl(runUrl(accountId, model), {
        method: 'POST',
        // Content-Type (with boundary) is set by fetch from the FormData body.
        headers: { Authorization: `Bearer ${apiToken}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      throw unavailable('ai_unavailable', 'The design service is not responding right now. Please try again in a moment.')
    }

    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const detail = scrub(
        (payload?.errors ?? []).map((e) => `${e.code ?? ''} ${e.message ?? ''}`.trim()).join('; ') || JSON.stringify(payload?.error ?? payload ?? {}),
      ).slice(0, 300)
      if (response.status === 429) throw new HttpError(429, 'ai_rate_limited', 'The design service is busy or the free allowance is used up.', { detail })
      if (response.status === 400 || response.status === 422) throw badRequest('ai_rejected', 'The design service could not use this request.', { detail })
      if (response.status === 401 || response.status === 403) throw unavailable('ai_not_configured', 'AI customization is not available right now.')
      throw unavailable('ai_unavailable', 'The design service could not complete this request.', { detail })
    }

    const image = extractImage(payload)
    if (!image) throw new HttpError(502, 'ai_no_image', 'The design service did not return an image.')
    return { interactionId: null, image, text: '', model, usage: payload?.result?.usage ?? null, ms: now() - started }
  }

  return {
    id: 'cloudflare',
    model,
    get isConfigured() {
      return configured
    },

    /** First turn: edit the product photo. It is downscaled here to satisfy the <512x512 rule. */
    async editImage({ instruction, reference, width, height }) {
      // Check configuration BEFORE doing any image processing, so an unconfigured server answers
      // immediately and cleanly instead of spending CPU and failing with a decoder error.
      if (!configured) throw unavailable('ai_not_configured', 'Cloudflare image generation is not configured on this server.')
      if (!reference?.buffer) throw badRequest('ai_bad_request', 'A reference image is required.')
      const prepared = await prepareReference(reference.buffer)
      const result = await run({ prompt: instruction, references: [prepared.buffer], width, height })
      return { ...result, reference: { width: prepared.width, height: prepared.height, bytes: prepared.buffer.length } }
    },

    /**
     * Follow-up: this model has no server-side conversation, so the PREVIOUS RESULT is sent back as
     * the reference. That keeps iteration working, but each turn drifts further from the original —
     * unlike a provider with a real interaction chain.
     */
    async refineImage({ instruction, previousImage, width, height }) {
      if (!configured) throw unavailable('ai_not_configured', 'Cloudflare image generation is not configured on this server.')
      if (!previousImage?.buffer) throw badRequest('ai_bad_request', 'The previous image is required to refine.')
      const prepared = await prepareReference(previousImage.buffer)
      return run({ prompt: instruction, references: [prepared.buffer], width, height })
    },
  }
}
