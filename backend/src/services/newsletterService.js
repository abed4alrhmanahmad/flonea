/**
 * Newsletter sign-ups. Written with the service role (visitors have no access to the table). An address
 * that is already subscribed gets the same friendly answer, so the form never reveals who is subscribed.
 */
import { unavailable } from '../lib/errors.js'

export function createNewsletterService({ gateway }) {
  return {
    async subscribe(email) {
      if (!gateway.service) throw unavailable('newsletter_unavailable', 'Newsletter sign-up is not available right now. Please try again later.')
      const { error } = await gateway.service.from('newsletter_subscribers').insert({ email })
      if (error && error.code !== '23505') throw unavailable('newsletter_unavailable', 'Newsletter sign-up is not available right now. Please try again later.')
      return { subscribed: true }
    },
  }
}
