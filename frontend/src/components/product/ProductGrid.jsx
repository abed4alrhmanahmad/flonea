import ProductCard from './ProductCard.jsx'

export default function ProductGrid({ products, columns = 4, priorityCount = 0, className = '', setMode = false }) {
  return (
    // Each card rises into place as its row comes into view, a moment after the one beside it
    // (lib/motion.js). Cards already on screen when the page opens are simply there.
    <ul className={`product-grid product-grid--${columns} ${className}`} role="list" data-reveal-each>
      {products.map((p, i) => (
        <li key={p.id}>
          <ProductCard product={p} priority={i < priorityCount} setMode={setMode} />
        </li>
      ))}
    </ul>
  )
}
