import { fromDbError } from '../lib/errors.js'

const PAGE = 1000

/**
 * Reads every row of a query, page by page. PostgREST caps rows per request (max-rows), so a plain
 * select could silently return a truncated catalog; this keeps reading until the exact count is reached.
 * `makeQuery(select)` must return a fresh, ordered query builder for the given select options.
 */
export async function fetchAll(makeQuery) {
  const rows = []
  let total = Infinity
  while (rows.length < total) {
    const first = rows.length === 0
    const { data, error, count } = await makeQuery(first ? { count: 'exact' } : undefined).range(rows.length, rows.length + PAGE - 1)
    if (error) throw fromDbError(error)
    if (first) total = typeof count === 'number' ? count : Infinity
    if (!data?.length) break
    rows.push(...data)
  }
  return rows
}

/** Runs a single query and throws a translated error on failure. */
export async function run(query, context) {
  const { data, error } = await query
  if (error) throw fromDbError(error, context)
  return data
}

/** PostgREST `in` list for ids that were already validated as slugs. */
export const inList = (ids) => `(${ids.map((id) => `"${id}"`).join(',')})`
