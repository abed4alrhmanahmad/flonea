import { Link } from 'react-router-dom'
// flonea-logo.webp (1086 × 362) and flonea-logo-sm.webp (543 × 181) are lossless copies of the original
// flonea-logo.png, made by `npm run images:webp`. The logo is drawn 3 × --logo-h wide (≤ 72px tall), so
// the small copy has every pixel the screen shows up to ~2.5× pixel density (9 KB instead of 25 KB);
// sharper screens get the larger copy. The original PNG stays in src/assets/brand as the master file.
import logoSrc from '../../assets/brand/flonea-logo.webp'
import logoSmallSrc from '../../assets/brand/flonea-logo-sm.webp'
import { useSettings } from '../../store/hooks.js'
import { LOGO_SIZES } from './logoSizes.js'

/** Intrinsic aspect ratio of the logo file (used to reserve space and avoid layout shift). */
const LOGO_SIZE = { width: 1086, height: 362 }
const LOGO_SRCSET = `${logoSmallSrc} 543w, ${logoSrc} 1086w`

/**
 * The FLONEA wordmark. Size it with the `--logo-h` CSS variable;
 * see `.logo` in styles/layout.css. A logo URL set in Admin → Settings replaces it.
 */
export function LogoImage({ className = '', priority = false, alt = 'FLONEA', sizes = LOGO_SIZES.loader }) {
  const { logoUrl } = useSettings()
  if (logoUrl) {
    return <img src={logoUrl} alt={alt} className={`logo__img logo__img--custom ${className}`} decoding="async" loading={priority ? 'eager' : 'lazy'} draggable="false" />
  }
  return (
    <img
      src={logoSrc}
      srcSet={LOGO_SRCSET}
      sizes={sizes}
      alt={alt}
      width={LOGO_SIZE.width}
      height={LOGO_SIZE.height}
      className={`logo__img ${className}`}
      decoding="async"
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : 'auto'}
      draggable="false"
    />
  )
}

/** Logo linking to the homepage. `sizes`: one of LOGO_SIZES (its display width). */
export default function Logo({ className = '', priority = false, sizes = LOGO_SIZES.header, ...rest }) {
  const { storeName } = useSettings()
  return (
    <Link to="/" className={`logo ${className}`} aria-label={`${storeName || 'FLONEA'} — home`} {...rest}>
      <LogoImage priority={priority} alt="" sizes={sizes} />
    </Link>
  )
}
