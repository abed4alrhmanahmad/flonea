/**
 * Customer-facing AI customization endpoints. No account required: ownership is proved by the
 * session secret the browser received when the session was created, sent as X-Customization-Secret.
 * The preview is streamed only to that owner and is never written to public Storage.
 */
import { unauthorized } from '../lib/errors.js'

const secretOf = (req) => {
  const value = req.get('x-customization-secret')
  if (!value) throw unauthorized('session_secret_required', 'This customization session could not be verified.')
  return value
}

export function createCustomizationController({ customization }) {
  return {
    availability: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.availability(req.params.productId))
    },

    start: async (req, res) => {
      res.set('Cache-Control', 'no-store').status(201).json(await customization.start(req.body))
    },

    get: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(customization.get(req.params.id, secretOf(req)))
    },

    send: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.send({ sessionId: req.params.id, secret: secretOf(req), message: req.body.message }))
    },

    /**
     * Saves the design. The response carries the raw guest token exactly once - the browser keeps
     * it, the database only ever holds its SHA-256 digest. Never logged.
     */
    approve: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.approve({ sessionId: req.params.id, secret: secretOf(req) }))
    },

    /** Links a guest design to the now signed-in customer. Requires a verified session. */
    claim: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.claim(
        { customizationId: req.params.id, guestToken: req.body.guestToken },
        req.customer,
      ))
    },

    /**
     * A short-lived signed URL for a SAVED preview. Authorized by the guest token (sent as a
     * header, so it stays out of URLs and access logs) or by the signed-in customer's session.
     */
    previewUrl: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.previewUrl(req.params.id, {
        guestToken: req.get('x-customization-token') || null,
        customer: req.customer ?? null,
      }))
    },

    /** DEVELOPMENT ONLY: in-memory enable/disable for local testing. Never persisted. */
    setDevOverride: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.setDevOverride(req.params.id, req.body.config ?? {}))
    },
    clearDevOverride: async (req, res) => {
      res.set('Cache-Control', 'no-store').json(await customization.clearDevOverride(req.params.id))
    },

    /** Raw preview bytes — owner only, never cached, never public. */
    preview: async (req, res) => {
      const preview = customization.preview(req.params.id, secretOf(req))
      res.set('Cache-Control', 'no-store').set('Content-Type', preview.mimeType).send(preview.buffer)
    },
  }
}
