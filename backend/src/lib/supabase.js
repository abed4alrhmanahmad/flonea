/**
 * Supabase clients. Three kinds, each with the least privilege it needs:
 *   - public:   publishable key, never signed in → anonymous role, RLS shows only public data.
 *   - service:  secret key, used ONLY for place_order and newsletter sign-ups (null if not configured).
 *   - forUser:  publishable key + the signed-in admin's JWT → RLS and private.is_admin() apply.
 * No client ever persists a session, so one request can never leak its identity into another.
 */
import { createClient } from '@supabase/supabase-js'

const AUTH = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }

export function createGateway({ url, publishableKey, secretKey }) {
  const options = (headers = {}) => ({ auth: AUTH, global: { headers: { 'X-Client-Info': 'flonea-backend', ...headers } } })
  const publicClient = createClient(url, publishableKey, options())
  const serviceClient = secretKey ? createClient(url, secretKey, options()) : null
  return {
    public: publicClient,
    service: serviceClient,
    forUser: (accessToken) => createClient(url, publishableKey, options({ Authorization: `Bearer ${accessToken}` })),
  }
}
