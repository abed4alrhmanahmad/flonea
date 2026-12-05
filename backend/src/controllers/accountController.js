import { bearerToken } from '../middleware/auth.js'
import { unauthorized } from '../lib/errors.js'

/** Customer account endpoints. Tokens go back to the storefront only and are never logged. */
export function createAccountController({ account }) {
  const json = (res, body, status = 200) => res.set('Cache-Control', 'no-store').status(status).json(body)
  return {
    register: async (req, res) => json(res, await account.register(req.body), 201),
    login: async (req, res) => json(res, { session: await account.login(req.body.email, req.body.password) }),
    refresh: async (req, res) => json(res, { session: await account.refresh(req.body.refreshToken) }),
    logout: async (req, res) => {
      const token = bearerToken(req)
      if (token) await account.logout(token)
      res.set('Cache-Control', 'no-store').status(204).end()
    },
    forgotPassword: async (req, res) => {
      await account.forgotPassword(req.body.email, req.body.redirectTo)
      json(res, { sent: true }, 202)
    },
    resetPassword: async (req, res) => {
      const token = bearerToken(req)
      if (!token) throw unauthorized('reset_link_expired', 'This reset link has expired or was already used. Please request a new one.')
      await account.resetPassword(token, req.body.password)
      json(res, { updated: true })
    },
    me: (req, res) => json(res, account.me(req.customer)),
    updateProfile: async (req, res) => json(res, await account.updateProfile(req.customer, req.body)),
    changeEmail: async (req, res) => json(res, await account.changeEmail(req.customer, req.body)),
    changePassword: async (req, res) => {
      await account.changePassword(req.customer, req.body)
      json(res, { updated: true })
    },
    orders: async (req, res) => json(res, await account.listOrders(req.customer)),
    order: async (req, res) => json(res, await account.getOrder(req.customer, req.params.id)),
  }
}
