import { HttpError } from '../lib/errors.js'

export const notFoundHandler = (req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: `No API route for ${req.method} ${req.path}.` } })
}

/** Last middleware: every error becomes a JSON response without internals, keys or stack traces. */
export const errorHandler = (logger) => (error, req, res, _next) => {
  if (error instanceof HttpError) {
    if (error.status >= 500) logger.warn('request failed', { method: req.method, path: req.path, status: error.status, code: error.code, cause: error.cause })
    return res.status(error.status).json({ error: error.toJSON() })
  }
  if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'invalid_json', message: 'The request body is not valid JSON.' } })
  if (error?.type === 'entity.too.large') {
    const upload = req.path.endsWith('/uploads')
    return res.status(413).json({ error: { code: upload ? 'upload_too_large' : 'payload_too_large', message: upload ? 'This image is larger than 50 MB. Please choose a smaller image.' : 'The request is too large.' } })
  }
  if (error?.type === 'charset.unsupported' || error?.type === 'encoding.unsupported') return res.status(415).json({ error: { code: 'unsupported_encoding', message: 'Unsupported request encoding.' } })
  logger.error('unexpected error', { method: req.method, path: req.path, name: error?.name, message: String(error?.message ?? '').slice(0, 200) })
  return res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong on our side. Please try again.' } })
}
