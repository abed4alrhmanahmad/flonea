import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react'
import { currencySymbol } from '../../../lib/format.js'
import { categoryName } from '../../../lib/attributes.js'
import { useCatalog } from '../../../store/hooks.js'
import AttributePicker from '../../components/AttributePicker.jsx'
import ImageListEditor from '../../components/ImageListEditor.jsx'
import { useConfirm } from '../../components/ConfirmContext.jsx'
import { useUnsavedChangesGuard } from '../../components/UnsavedChangesContext.jsx'
import { NumberField, ReorderButtons, StatusBadge, Toggle } from '../../components/ui.jsx'
import { moveItem, removeAt, replaceAt } from '../../lib/listUtils.js'

const CONFIG = {
  size: { field: 'sizes', kind: 'sizes', label: 'Size', plural: 'sizes' },
  color: { field: 'colors', kind: 'colors', label: 'Colour', plural: 'colours' },
  material: { field: 'materials', kind: 'materials', label: 'Material', plural: 'materials' },
}

/** Link to Admin → Store Attributes that asks before leaving unsaved product edits. */
export function ManageAttributesLink({ kind, children }) {
  const navigate = useNavigate()
  const { confirmLeave } = useUnsavedChangesGuard()
  const to = `/admin/attributes?tab=${kind}`
  return (
    <a
      href={to}
      className="adm-link"
      onClick={async (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        if (await confirmLeave()) navigate(to)
      }}
    >
      <SlidersHorizontal size={13} aria-hidden="true" /> {children}
    </a>
  )
}

/** A new assignment: the shared attribute plus this product's own starting values. */
function assignment(dimension, attribute, list) {
  if (dimension === 'size') return { id: attribute.id, name: attribute.name, dims: attribute.dims, price: list.length ? list[list.length - 1].price : '', enabled: true }
  if (dimension === 'color') return { id: attribute.id, name: attribute.name, hex: attribute.hex, enabled: true }
  return { id: attribute.id, name: attribute.name, short: attribute.short, description: attribute.description, surcharge: attribute.defaultSurcharge ?? 0, enabled: true }
}

/**
 * Assigns Store Attributes (sizes, colours or materials) to ONE product and edits only what is the
 * product's own: size price, material surcharge, colour images, on/off for this product and order.
 * Names, dimensions and swatches are edited in Store Attributes. Removing an assignment never deletes
 * the attribute itself.
 */
export default function AttributeAssignments({ dimension, draft, onChange, errors, variantCounts }) {
  const config = CONFIG[dimension]
  const { attributes } = useCatalog()
  const confirm = useConfirm()
  const [openImages, setOpenImages] = useState(null)
  const symbol = currencySymbol()
  const library = useMemo(() => Object.fromEntries(attributes[config.kind].map((a) => [a.id, a])), [attributes, config.kind])
  const list = draft[config.field]
  const assigned = new Set(list.map((o) => o.id))

  // Only active attributes can be added; sizes only for this product type.
  const fitsCategory = (a) => dimension !== 'size' || a.categoryIds.includes(draft.category)
  const candidates = attributes[config.kind].filter((a) => a.active && !assigned.has(a.id) && fitsCategory(a))
  const otherTypeSizes = dimension === 'size' ? attributes.sizes.filter((a) => a.active && !assigned.has(a.id) && !fitsCategory(a)).length : 0

  const setList = (next, extra = {}) => onChange({ ...draft, [config.field]: next, ...extra })
  const update = (i, patch) => setList(replaceAt(list, i, { ...list[i], ...patch }))

  const remove = async (i) => {
    const option = list[i]
    const name = library[option.id]?.name ?? option.name ?? option.id
    const count = variantCounts?.[option.id] ?? 0
    const ok = await confirm({
      title: `Remove “${name}” from this product?`,
      message: `Only this product changes${count ? `: its ${count} variant${count === 1 ? '' : 's'} with “${name}”, their stock and price settings${dimension === 'color' ? ' and its colour images' : ''} are removed when you save` : ''}. The ${config.label.toLowerCase()} stays in Store Attributes for other products. To stop selling it here for a while, switch it off instead.`,
      confirmLabel: `Remove from product`,
      tone: 'danger',
    })
    if (!ok) return
    const extra = { unavailable: draft.unavailable.filter((rule) => rule[dimension] !== option.id) }
    if (dimension === 'color') {
      const colorImages = { ...draft.colorImages }
      delete colorImages[option.id]
      extra.colorImages = colorImages
    }
    setList(removeAt(list, i), extra)
  }

  return (
    <div className="adm-stack">
      {list.length === 0 && <p className="muted">No {config.plural} yet. Add at least one — a product needs a size, a colour and a material to be purchasable.</p>}
      <ul className="adm-options" role="list">
        {list.map((o, i) => {
          const shared = library[o.id]
          const name = shared?.name ?? o.name ?? o.id
          const e = (f) => errors[`${dimension}.${i}.${f}`]
          const inactive = shared?.active === false
          return (
            <li key={o.id} className={`adm-option ${o.enabled === false || inactive ? 'is-disabled' : ''}`}>
              <div className="adm-option__fields">
                <div className="adm-assign">
                  {dimension === 'color' && <span className="adm-swatch adm-swatch--lg" style={{ background: shared?.hex ?? o.hex }} aria-hidden="true" />}
                  <span className="adm-assign__text">
                    <span className="adm-assign__name">{name}</span>
                    <span className="adm-assign__meta">
                      {dimension === 'size' && (shared?.dims || 'No dimensions')}
                      {dimension === 'color' && shared?.hex}
                      {dimension === 'material' && shared?.short && shared.short !== name && shared.short}
                    </span>
                  </span>
                  {inactive && <StatusBadge status="disabled" label="Inactive — not sold" />}
                  {!shared && <StatusBadge status="cancelled" label="Not in Store Attributes" />}
                  {dimension === 'size' && shared && !shared.categoryIds.includes(draft.category) && (
                    <span className="adm-field__hint">Not set up for {categoryName(draft.category)}</span>
                  )}
                  {e('id') && <span className="adm-field__error">{e('id')}</span>}
                </div>
                {dimension === 'size' && (
                  <NumberField label="Price for this product" prefix={symbol} min="0" step="0.01" value={o.price} onChange={(v) => update(i, { price: v })} error={e('price')} required />
                )}
                {dimension === 'material' && (
                  <NumberField label="Surcharge for this product" prefix={symbol} step="0.01" value={o.surcharge} onChange={(v) => update(i, { surcharge: v })} error={e('surcharge')} hint="Added to every size price" />
                )}
              </div>
              <div className="adm-option__side">
                <span className="adm-switch-row">
                  <Toggle size="sm" hideLabel checked={o.enabled !== false && !inactive} disabled={inactive} onChange={(on) => update(i, { enabled: on })} label={`Offer ${name} on this product`} />
                  <span className={`adm-switch-row__text ${o.enabled !== false ? '' : 'is-off'}`}>{inactive ? 'Off while inactive' : o.enabled !== false ? 'Offered' : 'Not offered'}</span>
                </span>
                <ReorderButtons index={i} count={list.length} label={name} onMove={(from, to) => setList(moveItem(list, from, to))} onRemove={remove} removeLabel={`Remove ${name} from this product`} />
                {variantCounts && <span className="adm-option__id">{variantCounts[o.id] ?? 0} offered</span>}
              </div>
              {dimension === 'color' && (
                <div className="adm-option__images">
                  <button type="button" className="text-btn" aria-expanded={openImages === o.id} onClick={() => setOpenImages(openImages === o.id ? null : o.id)}>
                    {openImages === o.id ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />} Colour images ({draft.colorImages?.[o.id]?.length ?? 0})
                    {!draft.colorImages?.[o.id]?.length && ' — uses the default gallery'}
                  </button>
                  {openImages === o.id && (
                    <ImageListEditor
                      label={`${name} images`}
                      images={draft.colorImages?.[o.id] ?? []}
                      onChange={(imgs) => onChange({ ...draft, colorImages: { ...draft.colorImages, [o.id]: imgs } })}
                      emptyHint="Without colour images, customers see the default gallery when this colour is selected."
                    />
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <div className="adm-add-option">
        <AttributePicker
          items={candidates}
          onPick={(a) => setList([...list, assignment(dimension, a, list)])}
          label={`Add a ${config.label.toLowerCase()}`}
          placeholder={`Search ${config.plural}…`}
          swatch={dimension === 'color'}
          meta={(a) => (dimension === 'size' ? a.dims : dimension === 'material' ? (a.short !== a.name ? a.short : '') : a.hex)}
          emptyText={`Every active ${config.label.toLowerCase()}${dimension === 'size' ? ` for ${categoryName(draft.category)}` : ''} is already assigned.`}
        />
        <p className="adm-field__hint" style={{ width: '100%', margin: 0 }}>
          {dimension === 'size' && otherTypeSizes > 0 && `${otherTypeSizes} size${otherTypeSizes === 1 ? '' : 's'} for other product types ${otherTypeSizes === 1 ? 'is' : 'are'} not listed. `}
          New {config.plural} are offered in every combination your restriction rules allow, at the default stock level.{' '}
          <ManageAttributesLink kind={config.kind}>Add or edit {config.plural} in Store Attributes</ManageAttributesLink>
        </p>
      </div>
    </div>
  )
}
