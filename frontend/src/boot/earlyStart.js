/**
 * Runs inline in index.html, before the app's JavaScript has downloaded (vite.config.js inlines this
 * function's source — it must stay self-contained: no imports, no outside variables, ES2015 syntax).
 *
 * 1. Requests the storefront's live data right away, in parallel with the app's JavaScript;
 *    src/lib/api.js takes this request over instead of starting a second one.
 * 2. Preloads the current page's main image (its LCP) as soon as it is known — from the data this
 *    browser saved on its last visit, otherwise from the live data the moment it arrives — so the image
 *    downloads while the JavaScript is still loading. Only for pages whose main image is certain, with
 *    exactly the files and `sizes` the page itself uses (earlyStart.test.js checks this against the app).
 *
 * Called with no window (tests), it only returns the image chooser.
 */
export function earlyStart(win, cfg) {
  var SIZES = {
    hero: '100vw',
    category: '(max-width: 700px) 120px, 33vw',
    listing: '100vw',
    gallery: '(max-width: 900px) 100vw, (max-width: 1280px) 45vw, 600px',
  }
  var SHOP_IMAGE = 'heroRoom'
  var isUrl = function (ref) {
    return /^(https?:\/\/|\/(?!\/))\S+$/i.test(ref)
  }
  var enabled = function (list) {
    return (Array.isArray(list) ? list : []).filter(function (x) {
      return x && x.enabled
    })
  }
  var image = function (ref, sizes) {
    ref = typeof ref === 'string' ? ref.trim() : ''
    if (!ref) return null
    if (isUrl(ref)) {
      // An image uploaded in the Admin: same copies as uploadedSrcSet() in src/data/images.js.
      var up = /^(.*\/storage\/v1\/object\/public\/site-images\/uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\/)(\d+)w\.webp$/i.exec(ref)
      if (!up) return { href: ref }
      var top = Number(up[2])
      var set = [360, 540, 700, 1100, 1600].filter(function (w) { return w < top }).concat([top])
      return { href: ref, srcset: set.map(function (w) { return up[1] + w + 'w.webp ' + w + 'w' }).join(', '), sizes: sizes }
    }
    var b = cfg.base + 'images/' + ref
    return {
      href: b + '-lg.webp',
      srcset: b + '-360.webp 360w, ' + b + '-540.webp 540w, ' + b + '-sm.webp 700w, ' + b + '-md.webp 1100w, ' + b + '-lg.webp 1600w',
      sizes: sizes,
    }
  }

  /** The main image of the page at `path`, or null when it isn't certain. */
  function mainImage(data, path) {
    path = path.replace(/\/+$/, '') || '/'
    // The shop's photo is fixed: it can start before any data is known.
    if (path === '/shop') return image(SHOP_IMAGE, SIZES.listing)
    if (!data || typeof data !== 'object') return null
    var collections = Array.isArray(data.collections) ? data.collections : []
    var collection = function (id) {
      return collections.filter(function (c) {
        return c && c.id === id
      })[0]
    }
    if (path === '/') {
      var home = data.content && data.content.home
      if (!home) return null
      var slides = home.hero && home.hero.enabled ? enabled(home.hero.slides) : []
      if (slides.length) return image(slides[0].image, SIZES.hero)
      var cats = home.categories && home.categories.enabled ? enabled(home.categories.cards) : []
      var cards = cats.filter(function (c) {
        var col = collection(c.collectionId)
        return col && col.enabled
      })
      return cards.length ? image(cards[0].image || collection(cards[0].collectionId).image, SIZES.category) : null
    }
    var m = /^\/collections\/([^/]+)$/.exec(path)
    if (m) {
      var col = collection(decodeURIComponent(m[1]))
      return col && col.enabled !== false ? image(col.image, SIZES.listing) : null
    }
    m = /^\/products\/([^/]+)$/.exec(path)
    if (m) {
      var slug = decodeURIComponent(m[1])
      var product = (Array.isArray(data.products) ? data.products : []).filter(function (p) {
        return p && p.slug === slug
      })[0]
      if (!product || !Array.isArray(product.images)) return null
      var byColor = product.colorImages && typeof product.colorImages === 'object' ? product.colorImages : {}
      var hasColorImages = Object.keys(byColor).some(function (k) {
        return Array.isArray(byColor[k]) && byColor[k].length
      })
      // Which colour (and so which photos) is shown first depends on availability rules and the
      // ?color= parameter — only preload when every colour shows the same photos.
      if (hasColorImages) return null
      return image(product.images[0], SIZES.gallery)
    }
    return null
  }

  if (!win) return { mainImage: mainImage, sizes: SIZES }

  var loc = win.location
  if (loc.pathname.indexOf('/admin') === 0) return null
  var doc = win.document
  var done = false
  var preload = function (data) {
    if (done) return
    var img = mainImage(data, loc.pathname)
    if (!img) return
    done = true
    var link = doc.createElement('link')
    link.rel = 'preload'
    link.as = 'image'
    link.href = img.href
    link.setAttribute('fetchpriority', 'high')
    if (img.srcset) {
      link.type = 'image/webp'
      link.setAttribute('imagesrcset', img.srcset)
      link.setAttribute('imagesizes', img.sizes)
    }
    doc.head.appendChild(link)
  }
  var saved = null
  try {
    saved = JSON.parse(win.localStorage.getItem('flonea.catalog.v1') || 'null')
  } catch {
    // no saved catalog
  }
  preload(saved && saved.version === 1 ? saved.data : null)
  try {
    var request = win
      .fetch(cfg.api.replace(/\/+$/, '') + '/api/storefront', { headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return res.json()
      })
    request.then(preload).catch(function () {})
    win.__FLONEA_STOREFRONT__ = request
  } catch {
    // the app loads the data itself
  }
  return null
}
