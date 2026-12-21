import { getImage } from '../../data/images.js'

/**
 * Responsive image from the central registry.
 * `ratio` reserves space (prevents layout shift); `priority` loads eagerly (above the fold).
 * `reveal` puts an entrance on the frame (`data-reveal`, styles/motion.css) — never on a page's main image.
 */
export default function Img({ name, alt, sizes = '(max-width: 700px) 100vw, 50vw', ratio, priority = false, className = '', reveal, ...rest }) {
  const img = getImage(name)
  return (
    <span className={`img-frame ${className}`} style={ratio ? { aspectRatio: ratio } : undefined} data-reveal={reveal}>
      <img
        src={img.src}
        srcSet={img.srcSet}
        sizes={sizes}
        alt={alt ?? img.alt}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : 'auto'}
        decoding="async"
        {...rest}
      />
    </span>
  )
}
