import { memo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Heart, Plus } from 'lucide-react'
import Img from '../ui/Img.jsx'
import { ColorSwatches } from './Options.jsx'
import { formatPriceRange } from '../../lib/format.js'
import { getProductImageKeys } from '../../lib/variants.js'
import { roleForProduct } from '../../lib/customSet.js'
import { SET_MODE_PARAM, SET_MODE_VALUE } from '../../data/setBuilder.js'
import { useShopActions } from '../../hooks/useShopActions.js'
import { useQuickAdd } from './QuickAdd.jsx'
import { useFirstViewDone } from '../../lib/firstView.js'

/**
 * Width of a card image in every product grid (2 columns up to 820px, 3 up to 1100px, 4 above, in a
 * container of at most 1280px). Never smaller than the real slot, so the chosen file is always sharp.
 */
const CARD_IMAGE_SIZES = '(max-width: 820px) 50vw, (max-width: 1100px) 33vw, (max-width: 1280px) 25vw, 320px'

/** `setMode`: the card is shown inside the Build a Set flow, so it links to and adds into the set. */
function ProductCard({ product, priority = false, setMode = false }) {
  const [color, setColor] = useState(product.availableColors[0])
  // The hover photo (pointer devices only, see .product-card__alt) loads after the first view is done,
  // or right away when the card is hovered or focused — never ahead of the page's main images.
  const firstViewDone = useFirstViewDone()
  const [wantAlt, setWantAlt] = useState(false)
  const { toggleWishlist, isWishlisted } = useShopActions()
  const openQuickAdd = useQuickAdd()
  const images = getProductImageKeys(product, color)
  const forSet = setMode && Boolean(roleForProduct(product))
  const params = new URLSearchParams()
  if (forSet) params.set(SET_MODE_PARAM, SET_MODE_VALUE)
  if (color && product.availableColors.length > 1) params.set('color', color)
  const query = params.toString()
  const href = `/products/${product.slug}${query ? `?${query}` : ''}`
  const saved = isWishlisted(product.id)

  return (
    <article className="product-card" onPointerEnter={wantAlt ? undefined : () => setWantAlt(true)} onFocus={wantAlt ? undefined : () => setWantAlt(true)}>
      <div className="product-card__media">
        <Link to={href} tabIndex={-1} aria-hidden="true" className="product-card__image-link">
          <Img name={images[0]} alt="" ratio="1 / 1" sizes={CARD_IMAGE_SIZES} priority={priority} />
          {images[1] && (firstViewDone || wantAlt) && <Img name={images[1]} alt="" ratio="1 / 1" className="product-card__alt" sizes={CARD_IMAGE_SIZES} />}
        </Link>
        <div className="product-card__badges">
          {product.isBundle && <span className="badge badge--green">Set · Save {product.bundle.discountPercent}%</span>}
          {!product.isBundle && product.isNew && <span className="badge">New</span>}
          {!product.isBundle && !product.isNew && product.bestSeller && <span className="badge badge--gold">Best Seller</span>}
        </div>
        <button
          type="button"
          className={`product-card__wish ${saved ? 'is-active' : ''}`}
          aria-pressed={saved}
          aria-label={saved ? `Remove ${product.name} from wishlist` : `Save ${product.name} to wishlist`}
          onClick={() => toggleWishlist(product)}
        >
          <Heart size={17} fill={saved ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          className="product-card__quick"
          onClick={() => openQuickAdd(product, color, { setMode: forSet })}
          aria-label={forSet ? `Add ${product.name} to your set` : `Quick add ${product.name}`}
        >
          <Plus size={15} aria-hidden="true" />
          <span>{forSet ? 'Add to Set' : 'Quick Add'}</span>
        </button>
      </div>
      <div className="product-card__body">
        <h3 className="product-card__title">
          <Link to={href}>{product.name}</Link>
        </h3>
        <p className="product-card__price price">{formatPriceRange(product.priceRange)}</p>
        {product.availableColors.length > 1 ? (
          <ColorSwatches colors={product.availableColors} product={product} value={color} onChange={setColor} size="sm" label={`${product.name} colours`} />
        ) : (
          <p className="product-card__meta">{product.tagline}</p>
        )}
      </div>
    </article>
  )
}

export default memo(ProductCard)
