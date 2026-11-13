import { Link } from 'react-router-dom'
// flonea-logo.webp is a lossless, half-size (1086 × 362) copy of the original flonea-logo.png, made by
// `npm run images:webp`: identical pixels at every size the logo is shown (≤ 72px tall, up to 5× DPR),
// ~24 KB instead of ~172 KB. The original PNG stays in src/assets/brand as the master file.
import logoSrc from '../../assets/brand/flonea-logo.webp'
import { useSettings } from '../../store/hooks.js'

/** Intrinsic aspect ratio of the logo file (used to reserve space and avoid layout shift). */
const LOGO_SIZE = { width: 1086, height: 362 }

/**
 * The FLONEA wordmark. Size it with the `--logo-h` CSS variable;
 * see `.logo` in styles/layout.css. A logo URL set in Admin → Settings replaces it.
 */
export function LogoImage({ className = '', priority = false, alt = 'FLONEA' }) {
  const { logoUrl } = useSettings()
  if (logoUrl) {
    return <img src={logoUrl} alt={alt} className={`logo__img logo__img--custom ${className}`} decoding="async" loading={priority ? 'eager' : 'lazy'} draggable="false" />
  }
  return (
    <img
      src={logoSrc}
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

/** Logo linking to the homepage. */
export default function Logo({ className = '', priority = false, ...rest }) {
  const { storeName } = useSettings()
  return (
    <Link to="/" className={`logo ${className}`} aria-label={`${storeName || 'FLONEA'} — home`} {...rest}>
      <LogoImage priority={priority} alt="" />
    </Link>
  )
}
