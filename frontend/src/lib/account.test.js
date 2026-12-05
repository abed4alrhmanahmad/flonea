import { describe, expect, test } from 'vitest'
import { countByStatus, timelineSteps } from './orderStatus.js'
import { safeNext } from './customerAuth.js'
import { passwordProblem } from './validation.js'

describe('customer accounts', () => {
  test('dashboard counts use the real order statuses', () => {
    const counts = countByStatus([{ status: 'placed' }, { status: 'placed' }, { status: 'shipped' }, { status: 'cancelled' }])
    expect(counts).toEqual({ total: 4, placed: 2, processing: 0, shipped: 1, delivered: 0, cancelled: 1 })
  })

  test('the timeline marks reached, current and upcoming steps', () => {
    const order = { status: 'shipped', createdAt: '2026-11-18T10:00:00Z', history: [{ status: 'placed', at: '2026-11-18T10:00:00Z' }, { status: 'processing', at: '2026-11-18T12:00:00Z' }, { status: 'shipped', at: '2026-11-19T08:00:00Z' }] }
    expect(timelineSteps(order).map((s) => [s.status, s.state, Boolean(s.at)])).toEqual([
      ['placed', 'done', true],
      ['processing', 'done', true],
      ['shipped', 'current', true],
      ['delivered', 'upcoming', false],
    ])
    expect(timelineSteps({ ...order, status: 'delivered', history: [...order.history, { status: 'delivered', at: '2026-11-20T08:00:00Z' }] }).at(-1).state).toBe('done')
    const cancelled = timelineSteps({ status: 'cancelled', createdAt: order.createdAt, history: [{ status: 'placed', at: order.createdAt }, { status: 'cancelled', at: '2026-11-18T11:00:00Z' }] })
    expect(cancelled.map((s) => s.status)).toEqual(['placed', 'cancelled'])
  })

  test('after sign-in, only same-site storefront pages are allowed as the return address', () => {
    expect(safeNext('/checkout')).toBe('/checkout')
    expect(safeNext('/account/orders?x=1')).toBe('/account/orders?x=1')
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil.example', '/admin', 'checkout', null]) expect(safeNext(bad)).toBe(null)
  })

  test('passwords follow the same rule as the API', () => {
    expect(passwordProblem('short1')).toMatch(/8 characters/)
    expect(passwordProblem('onlyletters')).toMatch(/letter and one number/)
    expect(passwordProblem('linen2026')).toBe('')
  })
})
