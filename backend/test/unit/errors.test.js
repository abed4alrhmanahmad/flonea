import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromDbError, HttpError } from '../../src/lib/errors.js'

test('checkout errors keep their code, customer-friendly detail and line number', () => {
  const e = fromDbError({ code: 'P0001', message: 'insufficient_stock', details: 'Only 2 of Signature Duvet Cover left in this option.', hint: 'line 3' })
  assert.equal(e.status, 422)
  assert.deepEqual(e.toJSON(), { code: 'insufficient_stock', message: 'Only 2 of Signature Duvet Cover left in this option.', line: 3 })
})

test('database internals are never passed to clients', () => {
  const generic = fromDbError({ code: '23514', message: 'new row for relation "products" violates check constraint "products_slug_check"', details: 'Failing row contains (secret stuff)' })
  assert.equal(generic.status, 409)
  assert.doesNotMatch(generic.message, /relation|constraint|Failing row/)
  const unknown = fromDbError({ code: 'XX000', message: 'internal: could not open relation with OID 1234' })
  assert.equal(unknown.status, 502)
  assert.doesNotMatch(JSON.stringify(unknown.toJSON()), /OID|relation/)
})

test('FLONEA trigger messages are shown as they are written', () => {
  const e = fromDbError({ code: '23514', message: 'Core collections are linked across the storefront and cannot be deleted.' })
  assert.equal(e.message, 'Core collections are linked across the storefront and cannot be deleted.')
  const cancelled = fromDbError({ code: '23514', message: 'order_cancelled', details: 'A cancelled order cannot be reopened: its stock has already been returned.' })
  assert.equal(cancelled.code, 'order_cancelled')
  assert.match(cancelled.message, /cannot be reopened/)
})

test('maps permission, duplicate, reference and network errors', () => {
  assert.equal(fromDbError({ code: '42501', message: 'not_authorized', details: 'Only FLONEA admins can change an order\'s status.' }).status, 403)
  assert.equal(fromDbError({ code: '23505', message: 'duplicate key' }, { duplicate: 'Another product already uses this URL slug.' }).message, 'Another product already uses this URL slug.')
  assert.equal(fromDbError({ code: '23503', message: 'fk' }).status, 409)
  assert.equal(fromDbError({ code: 'PGRST301', message: 'JWT expired' }).status, 401)
  assert.equal(fromDbError({ message: 'TypeError: fetch failed' }).status, 503)
  const http = new HttpError(418, 'teapot', 'x')
  assert.equal(fromDbError(http), http)
})
