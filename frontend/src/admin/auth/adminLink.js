/**
 * A Supabase email link that returns to an Admin page (an admin confirming a new sign-in email) carries
 * its result in the address fragment (#access_token=…, #error=…). main.jsx loads this module before the
 * router starts, so the fragment is taken out of the address bar before the router, its history state or
 * the Admin's sign-in redirect ever see the tokens. It is kept in memory only, until the Admin reads it
 * (apiAuthProvider). The storefront's customer code leaves /admin links alone (lib/customerAuth.js).
 */
const AUTH_PARAMS = /(?:^|&)(?:access_token|refresh_token|error|error_code|error_description|message)=/

let fragment = null
if (typeof window !== 'undefined' && /^\/admin(\/|$)/.test(window.location.pathname) && AUTH_PARAMS.test(window.location.hash.slice(1))) {
  fragment = window.location.hash
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
}

/** The fragment of the email link that opened this Admin page: once, then null (null when there was none). */
export function takeAdminLinkFragment() {
  const value = fragment
  fragment = null
  return value
}
