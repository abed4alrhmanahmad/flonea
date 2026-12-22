/**
 * Per-IP rate limits (in memory — one API instance; use a shared store if the API is ever scaled out).
 * Behind a proxy (Render, a load balancer) set TRUST_PROXY so the client IP is read correctly.
 */
import { rateLimit } from 'express-rate-limit'

const limiter = (windowMinutes, limit, message, options = {}) =>
  rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit,
    ...options,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: { code: 'rate_limited', message } }),
  })

export function createRateLimits({ disabled = false } = {}) {
  const pass = (_req, _res, next) => next()
  if (disabled) return { api: pass, quote: pass, orders: pass, newsletter: pass, login: pass, refresh: pass, adminAccount: pass, accountLogin: pass, register: pass, recover: pass, uploads: pass, ai: pass, customizationStart: pass, customizationGenerate: pass }
  return {
    api: limiter(5, 600, 'Too many requests. Please slow down and try again in a few minutes.'),
    quote: limiter(1, 60, 'Too many price checks. Please wait a moment and try again.'),
    orders: limiter(10, 10, 'Too many order attempts from this connection. Please wait a few minutes and try again.'),
    newsletter: limiter(10, 5, 'Too many sign-up attempts. Please try again later.'),
    login: limiter(15, 10, 'Too many sign-in attempts. Please wait 15 minutes and try again.'),
    refresh: limiter(15, 60, 'Too many session refreshes. Please sign in again in a few minutes.'),
    // The signed-in admin changing their own email or password: each attempt checks the current password,
    // so it is limited like a sign-in (its own counter, so it never locks the Admin sign-in itself).
    adminAccount: limiter(15, 10, 'Too many attempts to change your sign-in details. Please wait 15 minutes and try again.'),
    // Customer accounts (own counters, so shoppers never lock the Admin sign-in and vice versa).
    accountLogin: limiter(15, 10, 'Too many sign-in attempts. Please wait 15 minutes and try again.'),
    // Two limits on sign-ups: attempts of any outcome, and accounts actually created (successful answers only,
    // so a typo or an e-mail problem never locks a real customer out for an hour).
    register: [
      limiter(15, 20, 'Too many sign-up attempts from this connection. Please wait 15 minutes and try again.'),
      limiter(60, 5, 'Too many accounts were created from this connection. Please try again in an hour.', { skipFailedRequests: true }),
    ],
    recover: limiter(15, 5, 'Too many requests. Please wait 15 minutes and try again.'),
    uploads: limiter(15, 120, 'Too many image uploads. Please wait a few minutes and try again.'),
    // AI Studio: each call costs money at the provider, so it is capped tighter than the rest.
    ai: limiter(5, 20, 'Too many design requests. Please wait a few minutes and try again.'),
    // Customer AI customization: starting a session is cheap, generating is not.
    customizationStart: limiter(15, 20, 'Too many customization sessions. Please wait a few minutes and try again.'),
    customizationGenerate: limiter(10, 12, 'Too many design changes. Please wait a few minutes and try again.'),
  }
}
