import { useId, useState } from 'react'
import { Plus, Search } from 'lucide-react'

/**
 * Searchable list for assigning an existing Store Attribute (size, colour, material) to a product.
 * Type to filter, use ↑ ↓ and Enter, or click. Nothing here creates or edits an attribute — that is
 * done in Admin → Store Attributes.
 */
export default function AttributePicker({ items, onPick, label, placeholder, meta, swatch = false, emptyText }) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const q = query.trim().toLowerCase()
  const matches = items.filter((a) => !q || `${a.name} ${a.short ?? ''} ${a.dims ?? ''} ${a.id}`.toLowerCase().includes(q)).slice(0, 60)
  const current = matches[Math.min(active, matches.length - 1)]

  const pick = (item) => {
    onPick(item)
    setQuery('')
    setActive(0)
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, matches.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && current) pick(current)
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div
      className="adm-picker"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
      }}
    >
      <label htmlFor={id} className="adm-field__label">
        {label}
      </label>
      <div className="adm-picker__control">
        <Search size={15} aria-hidden="true" />
        <input
          id={id}
          className="input"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && current ? `${id}-${current.id}` : undefined}
          autoComplete="off"
          value={query}
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            setOpen(true)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open && (
        <ul id={`${id}-list`} role="listbox" aria-label={label} className="adm-picker__list">
          {matches.length ? (
            matches.map((item) => (
              <li
                key={item.id}
                id={`${id}-${item.id}`}
                role="option"
                aria-selected={item === current}
                className={`adm-picker__option ${item === current ? 'is-active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(matches.indexOf(item))}
                onClick={() => pick(item)}
              >
                {swatch && <span className="adm-swatch" style={{ background: item.hex }} aria-hidden="true" />}
                <span className="adm-picker__name">{item.name}</span>
                {meta?.(item) && <span className="adm-picker__meta">{meta(item)}</span>}
                <Plus size={14} aria-hidden="true" className="adm-picker__add" />
              </li>
            ))
          ) : (
            <li className="adm-picker__empty" role="presentation">
              {q ? `Nothing matches “${query.trim()}”.` : emptyText}
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
