// Global styles first, so page-level stylesheets imported by components can build on them.
import './styles/fonts.css'
import './styles/tokens.css'
import './styles/base.css'
import './styles/components.css'
import './styles/layout.css'
import './styles/motion.css'
// Takes an Admin email link's tokens out of the address bar before the router starts (see the file).
import './admin/auth/adminLink.js'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import { ToastProvider } from './context/ToastContext.jsx'
import { CartProvider } from './context/CartContext.jsx'
import { WishlistProvider } from './context/WishlistContext.jsx'
import { SetBuilderProvider } from './context/SetBuilderContext.jsx'
import { QuickAddProvider } from './components/product/QuickAdd.jsx'
import { getSnapshot, loadStorefront } from './store/store.js'
import { markAppStarted } from './lib/firstView.js'
import { startMotion } from './lib/motion.js'
import HeadTags from './seo/HeadTags.jsx'

/**
 * On a first visit (nothing saved from an earlier visit) the page waits this long, at most, for the
 * live catalog and content (requested by index.html in parallel with this script) before it renders.
 * Rendering the bundled catalog first and then swapping in different live content made the page jump
 * and briefly show outdated products or sections. If the live data is slower than this, the page
 * renders from the bundled catalog as before and updates when the data arrives.
 */
const FIRST_VISIT_WAIT_MS = 2500

// Live catalog, content and settings from the FLONEA API. A returning visitor's page renders right away
// from the catalog this browser saved last time and updates when the API answers.
const live = loadStorefront()

function mount() {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <BrowserRouter>
        <HeadTags />
        <ToastProvider>
          <CartProvider>
            <WishlistProvider>
              <SetBuilderProvider>
                <QuickAddProvider>
                  <App />
                </QuickAddProvider>
              </SetBuilderProvider>
            </WishlistProvider>
          </CartProvider>
        </ToastProvider>
      </BrowserRouter>
    </StrictMode>,
  )
  markAppStarted()
  startMotion()
}

const firstVisit = getSnapshot().status.source === 'bundled' && !window.location.pathname.startsWith('/admin')
if (firstVisit) Promise.race([live, new Promise((resolve) => setTimeout(resolve, FIRST_VISIT_WAIT_MS))]).then(mount)
else mount()
