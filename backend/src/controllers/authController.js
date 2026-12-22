import { bearerToken } from '../middleware/auth.js'

/** Admin session endpoints. Tokens are returned to the Admin app only; they are never logged. */
export function createAuthController({ auth }) {
  const json = (res, body) => res.set('Cache-Control', 'no-store').json(body)
  return {
    login: async (req, res) => {
      res.set('Cache-Control', 'no-store').json({ session: await auth.login(req.body.email, req.body.password) })
    },
    refresh: async (req, res) => {
      res.set('Cache-Control', 'no-store').json({ session: await auth.refresh(req.body.refreshToken) })
    },
    me: (req, res) => {
      const { id, email, name } = req.admin
      res.json({ user: { id, email, name } })
    },
    logout: async (req, res) => {
      const token = bearerToken(req)
      if (token) await auth.logout(token)
      res.set('Cache-Control', 'no-store').status(204).end()
    },

    // The signed-in admin's own account (mounted behind requireAdmin).
    account: async (req, res) => json(res, await auth.account(bearerToken(req))),
    changeEmail: async (req, res) => json(res, await auth.changeEmail(req.admin, bearerToken(req), req.body)),
    changePassword: async (req, res) => json(res, await auth.changePassword(req.admin, req.body)),
  }
}
