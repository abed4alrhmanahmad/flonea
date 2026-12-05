/**
 * HTTP errors and the translation of database / PostgREST errors into safe API responses.
 * Messages returned to clients never include SQL, constraint internals, keys or stack traces.
 */

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.extra = extra
  }

  toJSON() {
    return { code: this.code, message: this.message, ...this.extra }
  }
}

export const badRequest = (code, message, extra) => new HttpError(400, code, message, extra)
export const unauthorized = (code = 'auth_required', message = 'Please sign in to continue.') => new HttpError(401, code, message)
export const forbidden = (code = 'forbidden', message = 'You do not have permission to do this.') => new HttpError(403, code, message)
export const notFound = (code = 'not_found', message = 'Not found.') => new HttpError(404, code, message)
export const conflict = (code, message, extra) => new HttpError(409, code, message, extra)
export const unavailable = (code, message) => new HttpError(503, code, message)

const lineFromHint = (hint) => {
  const match = /^line (\d+)$/.exec(String(hint ?? '').trim())
  return match ? Number(match[1]) : undefined
}

/** True for messages written by FLONEA's own triggers/functions (safe and meant for people). */
const isFriendly = (text) => typeof text === 'string' && text.length > 0 && text.length <= 300 && !/violates|constraint|relation|column|syntax|permission denied|function|failing row|key \(|detail/i.test(text)
const isCode = (text) => /^[a-z_]+$/.test(String(text ?? ''))

/**
 * Converts a Supabase/PostgREST error ({ code, message, details, hint }) into an HttpError.
 * `context` adds friendlier wording for expected cases (e.g. a duplicate slug).
 */
export function fromDbError(error, context = {}) {
  if (error instanceof HttpError) return error
  const code = error?.code ?? ''
  const message = error?.message ?? ''
  const details = error?.details ?? ''

  // Our checkout functions: message = machine code, detail = customer-friendly sentence, hint = "line N".
  if (code === 'P0001') {
    return new HttpError(422, isCode(message) ? message : 'request_rejected', isFriendly(details) ? details : 'The request could not be completed.', {
      ...(lineFromHint(error?.hint) ? { line: lineFromHint(error.hint) } : {}),
    })
  }
  if (code === 'P0002') return notFound(context.notFoundCode ?? 'not_found', context.notFound ?? 'This item no longer exists.')
  if (code === '42501') return forbidden('forbidden', isFriendly(details) ? details : 'You do not have permission to do this.')
  if (code === '23505') return conflict(context.duplicateCode ?? 'duplicate', context.duplicate ?? 'This already exists.')
  if (code === '23503') return conflict(context.referencedCode ?? 'in_use', context.referenced ?? 'This is still used elsewhere, so it can’t be changed or removed.')
  if (code === '23514') {
    // Our own triggers raise either a sentence (message) or a code with a sentence in `detail`.
    // Postgres' generic CHECK violations put row data in `detail`, so that is never passed on.
    if (isCode(message)) return conflict(message, isFriendly(details) ? details : context.constraint ?? 'Some values are not allowed.')
    return conflict('not_allowed', isFriendly(message) ? message : context.constraint ?? 'Some values are not allowed.')
  }
  if (code === '22023' || code === '22P02' || code === '22007' || code === '22003' || code === '23502') return badRequest('invalid_value', context.invalid ?? 'Some values are not valid.')
  if (code === 'PGRST116') return notFound(context.notFoundCode ?? 'not_found', context.notFound ?? 'This item no longer exists.')
  if (code === 'PGRST301' || code === 'PGRST302' || /JWT/i.test(message)) return unauthorized('session_expired', 'Your session has expired. Please sign in again.')
  if (!code && /fetch failed|network|ECONN|ETIMEDOUT|timeout/i.test(message)) return unavailable('database_unavailable', 'The store database is not reachable right now. Please try again.')
  const wrapped = new HttpError(502, 'database_error', 'The database could not complete the request.')
  wrapped.cause = { code, message: message.slice(0, 200) }
  return wrapped
}

/** Unwraps a supabase-js result or throws a translated HttpError. */
export function unwrap({ data, error }, context) {
  if (error) throw fromDbError(error, context)
  return data
}
