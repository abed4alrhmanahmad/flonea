import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { earlyStart } from './src/boot/earlyStart.js'
import { createSitemap } from './src/seo/sitemap.js'

// The FLONEA API (backend/). In development and `vite preview`, requests to /api are forwarded to it,
// so the browser talks to one origin and no Supabase key ever reaches the frontend.
const apiProxy = { '/api': { target: process.env.FLONEA_API_ORIGIN || 'http://127.0.0.1:4000', changeOrigin: false } }

/**
 * Pages are separate chunks (App.jsx, lazy routes). Without help the browser only learns which chunk a
 * page needs after the main bundle has downloaded and run — one extra round trip before the page (and
 * its main image) can render. At build time this plugin finds each route's chunk, the chunks it imports
 * and its CSS, and adds a tiny script that preloads them for the current URL, in parallel with the main
 * bundle. Nothing else changes: code splitting stays as it is and other pages' code isn't downloaded.
 */
const ROUTE_MODULES = [
  ['^/(shop|collections/[^/]+)/?$', ['src/pages/ShopPage.jsx']],
  ['^/products/[^/]+/?$', ['src/pages/ProductPage.jsx']],
  ['^/bedding-sets/builder/?$', ['src/pages/SetBuilderPage.jsx']],
  ['^/cart/?$', ['src/pages/CartPage.jsx']],
  ['^/checkout/?$', ['src/pages/CheckoutPage.jsx']],
  ['^/wishlist/?$', ['src/pages/WishlistPage.jsx']],
  ['^/about/?$', ['src/pages/AboutPage.jsx']],
  ['^/login/?$', ['src/pages/account/LoginPage.jsx']],
  ['^/register/?$', ['src/pages/account/RegisterPage.jsx']],
  ['^/forgot-password/?$', ['src/pages/account/ForgotPasswordPage.jsx']],
  ['^/reset-password/?$', ['src/pages/account/ResetPasswordPage.jsx']],
  ['^/account/?$', ['src/pages/account/AccountLayout.jsx', 'src/pages/account/DashboardPage.jsx']],
  ['^/account/orders/?$', ['src/pages/account/AccountLayout.jsx', 'src/pages/account/OrdersPage.jsx']],
  ['^/account/orders/[^/]+/?$', ['src/pages/account/AccountLayout.jsx', 'src/pages/account/OrderDetailPage.jsx']],
  ['^/account/settings/?$', ['src/pages/account/AccountLayout.jsx', 'src/pages/account/SettingsPage.jsx']],
  ['^/help/[^/]+/?$', ['src/pages/HelpPage.jsx']],
  ['^/admin(/|$)', ['src/admin/AdminApp.jsx']],
]

/** Inlines src/boot/earlyStart.js into index.html (replaces the `flonea:early-start` placeholder). */
function earlyStartScript() {
  let cfg = { api: '', base: '/' }
  return {
    name: 'flonea-early-start',
    configResolved(config) {
      cfg = { api: String(config.env.VITE_API_URL ?? ''), base: config.base }
    },
    transformIndexHtml(html) {
      const marker = '<!-- flonea:early-start -->'
      if (!html.includes(marker)) throw new Error('[flonea-early-start] placeholder missing in index.html')
      return html.replace(marker, `<script>(${earlyStart.toString()})(window, ${JSON.stringify(cfg)})</script>`)
    },
  }
}

function routePreload() {
  let root = process.cwd()
  let base = '/'
  return {
    name: 'flonea-route-preload',
    apply: 'build',
    configResolved(config) {
      root = config.root
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle
        if (!bundle) return html
        const chunks = Object.values(bundle).filter((c) => c.type === 'chunk')
        const entry = chunks.find((c) => c.isEntry)
        // Files the page already loads through the entry (Vite adds modulepreload/stylesheet tags for them).
        const initial = new Set()
        const walk = (fileName, into) => {
          if (into.has(fileName)) return
          into.add(fileName)
          for (const dep of bundle[fileName]?.imports ?? []) walk(dep, into)
        }
        if (entry) walk(entry.fileName, initial)
        const norm = (id) => path.resolve(id).replace(/\\/g, '/').toLowerCase()
        const routes = []
        for (const [pattern, modules] of ROUTE_MODULES) {
          const js = new Set()
          for (const mod of modules) {
            const target = norm(path.join(root, mod))
            const chunk = chunks.find((c) => c.facadeModuleId && norm(c.facadeModuleId) === target)
            if (!chunk) throw new Error(`[flonea-route-preload] no chunk for ${mod} — update ROUTE_MODULES in vite.config.js`)
            walk(chunk.fileName, js)
          }
          const files = [...js].filter((f) => !initial.has(f))
          const css = [...new Set(files.flatMap((f) => [...(bundle[f]?.viteMetadata?.importedCss ?? [])]))]
          routes.push([pattern, files.map((f) => base + f), css.map((f) => base + f)])
        }
        const code = `(function(){var r=${JSON.stringify(routes)},p=location.pathname;function a(rel,h,as){var l=document.createElement('link');l.rel=rel;l.href=h;if(as)l.as=as;else l.crossOrigin='';document.head.appendChild(l)}for(var i=0;i<r.length;i++){if(new RegExp(r[i][0]).test(p)){r[i][1].forEach(function(h){a('modulepreload',h)});r[i][2].forEach(function(h){a('preload',h,'style')});break}}})()`
        return [{ tag: 'script', children: code, injectTo: 'head' }]
      },
    },
  }
}

/** Writes dist/sitemap.xml from the live catalog (src/seo/sitemap.js). It is as fresh as the last build. */
function sitemap() {
  let api = ''
  return {
    name: 'flonea-sitemap',
    apply: 'build',
    configResolved(config) {
      api = String(config.env.VITE_API_URL ?? '')
    },
    async generateBundle() {
      const source = await createSitemap({ api, warn: (message) => this.warn(message) })
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source })
    },
  }
}

export default defineConfig({
  plugins: [react(), earlyStartScript(), routePreload(), sitemap()],
  preview: { host: '127.0.0.1', proxy: apiProxy },
  server: {
    proxy: apiProxy,
    // On this Windows setup "localhost" resolves to IPv6 (::1) first, so by default Vite only
    // listened on [::1] and http://127.0.0.1:5173 was refused (ERR_CONNECTION_REFUSED).
    // Binding the IPv4 loopback makes both http://localhost:5173 and http://127.0.0.1:5173 work,
    // while keeping the dev server private to this computer (not exposed on the network).
    host: '127.0.0.1',
    port: 5173,
    open: false,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.js'],
  },
})
