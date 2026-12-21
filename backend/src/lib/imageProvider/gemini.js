/**
 * Gemini image generation / editing provider (Google Interactions API).
 *
 *   POST https://generativelanguage.googleapis.com/v1beta/interactions
 *
 * Editing sends the reference image inline (base64) next to the instruction. Iterating on a result
 * uses `previous_interaction_id` — the follow-up carries ONLY the new instruction, and Google keeps
 * the prior image in the interaction, which is what preserves the product between turns.
 *
 * The API key is read from the environment by config.js and never leaves the server: it is sent only
 * in the `x-goog-api-key` request header, and is never logged, returned or included in an error.
 */
import { HttpError, badRequest, unavailable } from '../errors.js'

export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions'
/** Verified in the Gemini docs (Dec 2026): "Nano Banana 2.1", recommended for new projects. */
export const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-2.1'
/** The Interactions API is revision-pinned; sending it keeps the response shape stable. */
export const API_REVISION = '2026-05-20'

const SUPPORTED_INPUT_TYPES = ['image/png', 'image/jpeg', 'image/webp']
/** The Interactions API accepts only JPEG for `response_format.mime_type` (verified live, Dec 2026). */
export const OUTPUT_MIME_TYPE = 'image/jpeg'
/** Inline base64 input is capped by the API; keep well under it and tell the caller early. */
export const MAX_INLINE_IMAGE_BYTES = 14 * 1024 * 1024

/** Pulls the generated image + any text out of an Interactions response, whichever shape it uses. */
export function extractImage(payload) {
  const blocks = []
  // Preferred: the convenience field.
  if (payload?.output_image?.data) blocks.push(payload.output_image)
  // Raw: steps[] -> model_output -> content[] -> image blocks. Ignore `thought` steps.
  for (const step of payload?.steps ?? []) {
    if (step?.type !== 'model_output') continue
    for (const block of step?.content ?? []) if (block?.type === 'image' && block?.data) blocks.push(block)
  }
  const image = blocks.at(-1) ?? null
  const text = (payload?.steps ?? [])
    .filter((s) => s?.type === 'model_output')
    .flatMap((s) => s?.content ?? [])
    .filter((b) => b?.type === 'text' && b?.text)
    .map((b) => b.text)
    .join(' ')
    .trim()
  return {
    image: image ? { mimeType: image.mime_type ?? image.mimeType ?? 'image/png', dataBase64: image.data } : null,
    text,
  }
}

/** Removes the API key from any text before it can reach a response or a log. */
export function redact(text, apiKey) {
  if (!apiKey) return text
  return String(text).split(apiKey).join('[redacted]')
}

/** Aspect ratios the Interactions API accepts, as width/height. */
const ASPECT_RATIOS = [
  ['1:1', 1], ['2:3', 2 / 3], ['3:2', 3 / 2], ['3:4', 3 / 4], ['4:3', 4 / 3],
  ['4:5', 4 / 5], ['5:4', 5 / 4], ['9:16', 9 / 16], ['16:9', 16 / 9], ['21:9', 21 / 9],
]

/** The closest supported ratio to the reference image, so the result keeps the product's framing. */
export function nearestAspectRatio(width, height) {
  if (!width || !height) return undefined
  const target = width / height
  return ASPECT_RATIOS.reduce((best, r) => (Math.abs(r[1] - target) < Math.abs(best[1] - target) ? r : best))[0]
}

/**
 * Accepts either dialect of reference image and returns Gemini's: { dataBase64, mimeType }.
 * A raw Buffer is sniffed for its real type rather than trusted, because the type decides whether
 * the API will accept it at all.
 */
export async function normalizeReference(reference) {
  if (!reference) return reference
  if (reference.dataBase64) return reference
  if (!reference.buffer) return reference
  let mimeType = reference.mimeType
  if (!mimeType) {
    const { default: sharp } = await import('sharp')
    const format = (await sharp(reference.buffer).metadata()).format
    mimeType = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[format]
    if (!mimeType) throw badRequest('ai_bad_image', `Reference images must be ${SUPPORTED_INPUT_TYPES.join(', ')}.`)
  }
  return { ...reference, mimeType, dataBase64: Buffer.from(reference.buffer).toString('base64') }
}

export function createGeminiImageProvider({ apiKey, model = DEFAULT_IMAGE_MODEL, fetchImpl = globalThis.fetch, timeoutMs = 120_000, now = () => Date.now() }) {
  const configured = Boolean(apiKey)

  async function call(body) {
    if (!configured) {
      throw unavailable('ai_not_configured', 'AI customization is not configured on this server.')
    }
    const started = now()
    let response
    try {
      response = await fetchImpl(GEMINI_ENDPOINT, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
          'Api-Revision': API_REVISION,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch {
      // Network failure or timeout — never surface the key or the raw cause.
      throw unavailable('ai_unavailable', 'The design service is not responding right now. Please try again in a moment.')
    }

    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      // Provider text is passed through for operators, but never verbatim: the key is redacted
      // defensively so no upstream echo can ever put a credential into a response or a log.
      const detail = redact(String(data?.error?.message ?? ''), apiKey).slice(0, 200)
      // `detail` is Google's own quota/limit text (no credential in it) — operators need it to tell a
      // transient burst limit from an exhausted quota or a tier that excludes image models.
      if (response.status === 429) throw new HttpError(429, 'ai_rate_limited', 'The design service is busy. Please wait a moment and try again.', { detail })
      if (response.status === 400) throw badRequest('ai_rejected', 'The design service could not use this request.', { detail })
      if (response.status === 401 || response.status === 403) {
        // A credential problem is an operator problem, not something to describe to a customer.
        throw unavailable('ai_not_configured', 'AI customization is not available right now.')
      }
      throw unavailable('ai_unavailable', 'The design service could not complete this request. Please try again.')
    }

    const { image, text } = extractImage(data)
    if (!image) throw new HttpError(502, 'ai_no_image', 'The design service did not return an image. Please try rephrasing your request.')

    return {
      interactionId: data?.id ?? data?.interaction?.id ?? null,
      image,
      text,
      model: data?.model ?? model,
      usage: data?.usage ?? null,
      ms: now() - started,
    }
  }

  return {
    id: 'gemini',
    model,
    get isConfigured() {
      return configured
    },

    /**
     * First turn: edit a reference image with an instruction.
     * `reference` = { mimeType, dataBase64 } — the product photo, sent inline.
     */
    async editImage({ instruction, reference: rawReference, imageSize = '1K', aspectRatio, width, height }) {
      if (!instruction || typeof instruction !== 'string') throw badRequest('ai_bad_request', 'An instruction is required.')
      // Two callers speak two dialects: the Admin harness supplies { dataBase64, mimeType }, while
      // the customer journey supplies { buffer } plus width/height (the shape Cloudflare takes).
      // Normalise here so the same provider serves both without changing either caller.
      const reference = await normalizeReference(rawReference)
      if (!aspectRatio && width && height) aspectRatio = nearestAspectRatio(width, height)
      if (!reference?.dataBase64) throw badRequest('ai_bad_request', 'A reference image is required.')
      if (!SUPPORTED_INPUT_TYPES.includes(reference.mimeType)) {
        throw badRequest('ai_bad_image', `Reference images must be ${SUPPORTED_INPUT_TYPES.join(', ')}.`)
      }
      // base64 inflates by ~4/3; check the decoded size.
      if (Math.floor((reference.dataBase64.length * 3) / 4) > MAX_INLINE_IMAGE_BYTES) {
        throw badRequest('ai_image_too_large', 'That reference image is too large to send.')
      }
      return call({
        model,
        input: [
          { type: 'text', text: instruction },
          { type: 'image', mime_type: reference.mimeType, data: reference.dataBase64 },
        ],
        response_format: { type: 'image', mime_type: OUTPUT_MIME_TYPE, image_size: imageSize, ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}) },
      })
    },

    /**
     * Follow-up turn: refine the previous result. Only the new instruction is sent; the prior image
     * stays in the interaction, which is how the product is preserved across turns.
     */
    async refineImage({ instruction, previousInteractionId, imageSize = '1K' }) {
      if (!instruction || typeof instruction !== 'string') throw badRequest('ai_bad_request', 'An instruction is required.')
      if (!previousInteractionId) throw badRequest('ai_bad_request', 'A previous interaction id is required to refine.')
      return call({
        model,
        previous_interaction_id: previousInteractionId,
        input: [{ type: 'text', text: instruction }],
        response_format: { type: 'image', mime_type: OUTPUT_MIME_TYPE, image_size: imageSize },
      })
    },
  }
}
