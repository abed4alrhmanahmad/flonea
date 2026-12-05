import { badRequest } from '../lib/errors.js'

/**
 * Validates request parts with zod schemas. Valid data replaces the raw input (unknown fields are
 * dropped); invalid input gets a 400 listing the problems (field path + message, never the values).
 */
export const validate = (schemas) => (req, _res, next) => {
  for (const [part, schema] of Object.entries(schemas)) {
    const result = schema.safeParse(req[part] ?? {})
    if (!result.success) {
      throw badRequest('invalid_request', 'Some fields are missing or not valid.', {
        fields: result.error.issues.slice(0, 25).map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      })
    }
    if (part === 'body') req.body = result.data
    else if (part === 'params') req.params = result.data
  }
  next()
}
