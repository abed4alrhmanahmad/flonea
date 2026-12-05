import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Palette, Pencil, Plus, Ruler, Shapes, SwatchBook, Trash2 } from 'lucide-react'
import { formatDims } from '../../../lib/attributes.js'
import { currencySymbol, formatPrice } from '../../../lib/format.js'
import { SET_ROLES_BY_ID } from '../../../data/setBuilder.js'
import { useStore } from '../../../store/hooks.js'
import { deleteAttribute, reorderAttributes, saveAttribute } from '../../../store/store.js'
import { useToast } from '../../../context/ToastContext.jsx'
import { useConfirm } from '../../components/ConfirmContext.jsx'
import { useUnsavedChanges } from '../../components/UnsavedChangesContext.jsx'
import ImagePicker from '../../components/ImagePicker.jsx'
import { Card, NumberField, PageHeader, ReorderButtons, SearchInput, SelectField, StatusBadge, TextField, Toggle } from '../../components/ui.jsx'
import { HEX_PATTERN } from '../../lib/productForm.js'
import { isEqualJson, moveItem, slugify, uniqueSlug } from '../../lib/listUtils.js'

const TABS = [
  { id: 'categories', label: 'Categories', noun: 'category', plural: 'categories', icon: Shapes, description: 'Product types. They drive the shop’s category filter, the product editor and Build a Set.' },
  { id: 'sizes', label: 'Sizes', noun: 'size', plural: 'sizes', icon: Ruler, description: 'Shared size names and dimensions. Each product keeps its own price per size.' },
  { id: 'colors', label: 'Colours', noun: 'colour', plural: 'colours', icon: Palette, description: 'Shared colour names and swatches. Each product keeps its own colour images.' },
  { id: 'materials', label: 'Materials', noun: 'material', plural: 'materials', icon: SwatchBook, description: 'Shared fabric names, labels and descriptions. Each product keeps its own surcharge.' },
]
const DIMENSION = { sizes: 'size', colors: 'color', materials: 'material' }
const FIELD = { sizes: 'sizes', colors: 'colors', materials: 'materials' }
/** Categories Build a Set and ready-made sets rely on: editable, never deletable. */
const isProtectedCategory = (c) => Boolean(c.setRole) || c.id === 'bedding-sets'
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export default function StoreAttributesPage() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.find((t) => t.id === params.get('tab')) ?? TABS[0]
  return (
    <>
      <PageHeader
        title="Store Attributes"
        description="One place for the categories, sizes, colours and materials your products use. A change here updates every product, filter and label at once; products only choose from these."
      />
      <div className="adm-tabs" role="tablist" aria-label="Store attributes">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`attr-tab-${t.id}`} aria-selected={tab.id === t.id} aria-controls="attr-panel" className="adm-tab" onClick={() => setParams({ tab: t.id }, { replace: true })}>
            <span className="adm-tab__inner">
              <t.icon size={14} aria-hidden="true" />
              {t.label}
            </span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id="attr-panel" aria-labelledby={`attr-tab-${tab.id}`}>
        <AttributeTab key={tab.id} tab={tab} />
      </div>
    </>
  )
}

// ─── Usage ───────────────────────────────────────────────────────────────────

/** id → { products, active, variants }: products that use it and the sellable variants that depend on it. */
function usageFor(kind, products, catalogAll) {
  const map = {}
  const entry = (id) => (map[id] ??= { products: [], active: 0, variants: 0 })
  for (const p of products) {
    const ids = kind === 'categories' ? [p.category] : (p[FIELD[kind]] ?? []).map((o) => o.id)
    for (const id of ids) {
      const u = entry(id)
      u.products.push(p)
      if (p.status === 'active') u.active += 1
    }
  }
  for (const p of catalogAll) {
    if (!p.isPurchasable) continue
    for (const v of p.variants) {
      const id = kind === 'categories' ? p.category : v[DIMENSION[kind]]
      entry(id).variants += 1
    }
  }
  return map
}

// ─── Forms ───────────────────────────────────────────────────────────────────

function blankAttribute(kind) {
  if (kind === 'categories') return { id: '', name: '', singular: '', blurb: '', image: '', active: true }
  if (kind === 'sizes') return { id: '', name: '', width: '', length: '', unit: 'cm', active: true, categoryIds: [] }
  if (kind === 'colors') return { id: '', name: '', hex: '#FFFFFF', active: true }
  return { id: '', name: '', short: '', description: '', defaultSurcharge: 0, active: true }
}

/** Editable copy of a stored attribute (numbers as text so a half-typed value is allowed). */
function toDraft(kind, a) {
  if (kind === 'categories') return { id: a.id, name: a.name, singular: a.singular ?? '', blurb: a.blurb ?? '', image: a.image ?? '', active: a.active }
  if (kind === 'sizes') return { id: a.id, name: a.name, width: a.width ?? '', length: a.length ?? '', unit: a.unit ?? 'cm', active: a.active, categoryIds: [...a.categoryIds] }
  if (kind === 'colors') return { id: a.id, name: a.name, hex: a.hex, active: a.active }
  return { id: a.id, name: a.name, short: a.short ?? '', description: a.description ?? '', defaultSurcharge: a.defaultSurcharge ?? 0, active: a.active }
}

const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v))

/** Draft → the attribute sent to the API. */
function toAttribute(kind, d) {
  const name = d.name.trim()
  if (kind === 'categories') return { id: d.id, name, singular: d.singular.trim(), blurb: d.blurb.trim(), image: d.image, active: d.active }
  if (kind === 'sizes') {
    const width = numOrNull(d.width)
    const length = numOrNull(d.length)
    return { id: d.id, name, width, length, unit: d.unit, dims: formatDims({ width, length, unit: d.unit }), active: d.active, categoryIds: [...d.categoryIds].sort() }
  }
  if (kind === 'colors') return { id: d.id, name, hex: d.hex.trim().toUpperCase(), active: d.active }
  return { id: d.id, name, short: d.short.trim() || name, description: d.description.trim(), defaultSurcharge: numOrNull(d.defaultSurcharge) ?? 0, active: d.active }
}

function validateAttribute(kind, d) {
  const errors = {}
  const name = d.name.trim()
  if (!name) errors.name = 'Enter a name.'
  else if (name.length > (kind === 'categories' ? 80 : 120)) errors.name = 'This name is too long.'
  else if (!d.id) errors.name = 'Use letters or numbers in the name.'
  if (kind === 'colors' && !HEX_PATTERN.test(d.hex.trim())) errors.hex = 'Enter a colour like #4D644F.'
  if (kind === 'sizes') {
    const width = numOrNull(d.width)
    const length = numOrNull(d.length)
    if ((width === null) !== (length === null)) errors.width = 'Enter both width and length, or leave both empty.'
    if (width !== null && !(width > 0 && width <= 10000)) errors.width = 'Width must be a number above 0.'
    if (length !== null && !(length > 0 && length <= 10000)) errors.length = 'Length must be a number above 0.'
  }
  if (kind === 'materials') {
    if (d.short.trim().length > 60) errors.short = 'Keep the short label under 60 characters.'
    if (d.description.length > 1000) errors.description = 'Keep the description under 1,000 characters.'
    const s = numOrNull(d.defaultSurcharge)
    if (s !== null && !(Number.isFinite(s) && Math.abs(s) <= 100000)) errors.defaultSurcharge = 'Enter a number (it can be 0).'
  }
  if (kind === 'categories' && d.blurb.length > 200) errors.blurb = 'Keep the description under 200 characters.'
  return errors
}

function AttributeForm({ kind, draft, setDraft, errors, isNew, categories, usage }) {
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  const symbol = currencySymbol()
  const used = usage?.products.length ?? 0
  return (
    <div className="adm-stack">
      <div className="adm-form-grid">
        <TextField
          label="Name"
          value={draft.name}
          onChange={(name) => set({ name })}
          error={errors.name}
          required
          maxLength={kind === 'categories' ? 80 : 120}
          hint={isNew ? `ID: ${draft.id || '…'} (set once, used in links and carts)` : used ? `Renaming updates all ${plural(used, 'product')} that use it.` : `ID: ${draft.id}`}
        />
        {kind === 'categories' && <TextField label="Singular name" value={draft.singular} onChange={(singular) => set({ singular })} placeholder="e.g. Duvet Cover" hint="Optional. Used when one item is meant." maxLength={80} />}
        {kind === 'materials' && <TextField label="Short label" value={draft.short} onChange={(short) => set({ short })} error={errors.short} hint="Shown on option buttons and in filters. Empty = the name." maxLength={60} />}
        {kind === 'colors' && (
          <div className="adm-field">
            <span className="adm-field__label">Colour (HEX)</span>
            <span className="adm-swatch-input">
              <input type="color" aria-label={`Pick ${draft.name || 'colour'}`} value={HEX_PATTERN.test(draft.hex) && draft.hex.length === 7 ? draft.hex : '#ffffff'} onChange={(e) => set({ hex: e.target.value.toUpperCase() })} />
              <input className="input" value={draft.hex} onChange={(e) => set({ hex: e.target.value })} aria-label="HEX value" aria-invalid={Boolean(errors.hex) || undefined} maxLength={7} />
              <span className="adm-swatch adm-swatch--lg" style={{ background: HEX_PATTERN.test(draft.hex) ? draft.hex : 'transparent' }} title="Swatch preview" aria-hidden="true" />
            </span>
            {errors.hex && <span className="adm-field__error">{errors.hex}</span>}
          </div>
        )}
        {kind === 'sizes' && (
          <>
            <NumberField label="Width" min="0" step="0.1" value={draft.width} onChange={(width) => set({ width })} error={errors.width} />
            <NumberField label="Length" min="0" step="0.1" value={draft.length} onChange={(length) => set({ length })} error={errors.length} />
            <SelectField label="Unit" value={draft.unit} onChange={(unit) => set({ unit })} options={[{ value: 'cm', label: 'Centimetres (cm)' }, { value: 'in', label: 'Inches (in)' }]} />
            <div className="adm-field">
              <span className="adm-field__label">Shown to customers as</span>
              <span>{formatDims({ width: numOrNull(draft.width), length: numOrNull(draft.length), unit: draft.unit }) || <span className="muted">No dimensions</span>}</span>
            </div>
          </>
        )}
        {kind === 'materials' && (
          <NumberField
            label="Default surcharge"
            prefix={symbol}
            step="0.01"
            value={draft.defaultSurcharge}
            onChange={(defaultSurcharge) => set({ defaultSurcharge })}
            error={errors.defaultSurcharge}
            hint="Only pre-filled when this material is added to a product. Products that already use it keep their own surcharge and prices."
          />
        )}
      </div>
      {kind === 'materials' && <TextField label="Description" multiline rows={2} value={draft.description} onChange={(description) => set({ description })} error={errors.description} hint="Shown under the material options on product pages." maxLength={1000} />}
      {kind === 'categories' && (
        <div className="adm-form-grid">
          <TextField label="Description" multiline rows={2} value={draft.blurb} onChange={(blurb) => set({ blurb })} error={errors.blurb} maxLength={200} hint="A short line about this category (e.g. Soft & breathable)." />
          <ImagePicker label="Category image" value={draft.image} onChange={(image) => set({ image })} allowEmpty hint="Optional. Homepage category cards are chosen in Content → Homepage." />
        </div>
      )}
      {kind === 'sizes' && (
        <fieldset className="adm-fieldset">
          <legend className="adm-field__label">Offered for</legend>
          <div className="adm-check-grid">
            {categories
              .filter((c) => c.id !== 'bedding-sets')
              .map((c) => (
                <label key={c.id} className="checkbox">
                  <input
                    type="checkbox"
                    checked={draft.categoryIds.includes(c.id)}
                    onChange={(e) => set({ categoryIds: e.target.checked ? [...draft.categoryIds, c.id] : draft.categoryIds.filter((x) => x !== c.id) })}
                  />
                  <span>
                    {c.name}
                    {!c.active && <span className="muted"> (inactive)</span>}
                  </span>
                </label>
              ))}
          </div>
          <span className="adm-field__hint">The product editor only suggests this size for these product types. Products that already use it keep it.</span>
        </fieldset>
      )}
      {isNew && <Toggle checked={draft.active} onChange={(active) => set({ active })} label="Active" description="Inactive items can’t be added to products or bought." />}
    </div>
  )
}

// ─── One tab ─────────────────────────────────────────────────────────────────

function AttributeTab({ tab }) {
  const kind = tab.id
  const { data, catalog } = useStore()
  const { notify } = useToast()
  const confirm = useConfirm()
  const list = catalog.attributes[kind]
  const categories = catalog.attributes.categories
  const usage = useMemo(() => usageFor(kind, data.products, catalog.all), [kind, data.products, catalog.all])
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState(null) // { id: null (new) | id, draft, initial }
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)

  const formDirty = Boolean(editing) && !isEqualJson(editing.draft, editing.initial)
  useUnsavedChanges(formDirty)

  const q = query.trim().toLowerCase()
  const shown = q ? list.filter((a) => `${a.name} ${a.short ?? ''} ${a.dims ?? ''} ${a.hex ?? ''} ${a.id}`.toLowerCase().includes(q)) : list
  const errors = editing ? validateAttribute(kind, editing.draft) : {}
  const shownErrors = submitted ? errors : {}

  const leaveForm = async () => {
    if (!formDirty) return true
    return confirm({ title: 'Discard your changes?', message: `The ${tab.noun} you were editing hasn’t been saved.`, confirmLabel: 'Discard changes', tone: 'danger' })
  }

  const startNew = async () => {
    if (!(await leaveForm())) return
    const draft = blankAttribute(kind)
    setEditing({ id: null, draft, initial: draft })
    setSubmitted(false)
  }
  const startEdit = async (a) => {
    if (editing?.id === a.id) return
    if (!(await leaveForm())) return
    const draft = toDraft(kind, a)
    setEditing({ id: a.id, draft, initial: draft })
    setSubmitted(false)
  }
  const setDraft = (fn) =>
    setEditing((e) => {
      const draft = typeof fn === 'function' ? fn(e.draft) : fn
      // A new item's id follows its name until it is saved; after that it never changes.
      if (e.id === null) draft.id = uniqueSlug(slugify(draft.name), new Set(list.map((a) => a.id)))
      return { ...e, draft }
    })

  const submit = async () => {
    setSubmitted(true)
    if (Object.keys(errors).length) return
    setBusy(true)
    const isNew = editing.id === null
    const attribute = toAttribute(kind, editing.draft)
    const result = await saveAttribute(kind, attribute, { isNew })
    setBusy(false)
    if (!result.ok) return notify({ tone: 'error', title: `Couldn’t save the ${tab.noun}`, message: result.error })
    notify({ title: isNew ? `Added “${attribute.name}”` : `Saved “${attribute.name}”`, message: isNew ? `It can now be assigned to products.` : usage[attribute.id]?.products.length ? `Updated on ${plural(usage[attribute.id].products.length, 'product')}.` : undefined })
    setEditing(null)
    setSubmitted(false)
  }

  const setActive = async (a, active) => {
    const u = usage[a.id] ?? { products: [], active: 0, variants: 0 }
    if (!active && kind === 'categories' && u.active > 0) {
      notify({
        tone: 'error',
        title: `“${a.name}” can’t be deactivated yet`,
        message: `${plural(u.active, 'active product')} still ${u.active === 1 ? 'uses' : 'use'} this category. Move these products to another category or set them to Draft before deactivating it.`,
      })
      return
    }
    if (!active) {
      const message =
        kind === 'categories'
          ? `“${a.name}” will be hidden from the shop filters and can’t be chosen for products.${u.products.length ? ` Its ${plural(u.products.length, 'draft or archived product')} keep${u.products.length === 1 ? 's' : ''} this category.` : ''} You can reactivate it at any time.`
          : u.products.length
            ? `“${a.name}” is assigned to ${plural(u.products.length, 'product')}. ${plural(u.variants, 'sellable variant')} (ready-made sets included) will stop being sold until you reactivate it. Product assignments, colour images, prices, stock and past orders are kept.`
            : `“${a.name}” isn’t used by any product. It can’t be added to products while it is inactive.`
      const ok = await confirm({ title: `Deactivate “${a.name}”?`, message, confirmLabel: 'Deactivate', tone: 'danger' })
      if (!ok) return
    }
    setBusy(true)
    const result = await saveAttribute(kind, { ...toAttribute(kind, toDraft(kind, a)), active })
    setBusy(false)
    if (!result.ok) return notify({ tone: 'error', title: `Couldn’t ${active ? 'activate' : 'deactivate'} “${a.name}”`, message: result.error })
    notify({ tone: active ? 'success' : 'info', title: active ? `“${a.name}” is active again` : `“${a.name}” is now inactive`, message: active && u.variants === 0 && u.products.length ? 'Its variants are on sale again.' : undefined })
  }

  const remove = async (a) => {
    const ok = await confirm({ title: `Delete “${a.name}”?`, message: `No product uses this ${tab.noun}. It is removed from Store Attributes permanently. Items that appear in past orders can’t be deleted — deactivate them instead.`, confirmLabel: 'Delete', tone: 'danger' })
    if (!ok) return
    setBusy(true)
    const result = await deleteAttribute(kind, a.id)
    setBusy(false)
    if (!result.ok) return notify({ tone: 'error', title: `Couldn’t delete “${a.name}”`, message: result.error })
    if (editing?.id === a.id) setEditing(null)
    notify({ title: `Deleted “${a.name}”` })
  }

  const move = async (from, to) => {
    const ids = moveItem(list, from, to).map((a) => a.id)
    setBusy(true)
    const result = await reorderAttributes(kind, ids)
    setBusy(false)
    if (!result.ok) notify({ tone: 'error', title: 'Couldn’t change the order', message: result.error })
  }

  const detail = (a) => {
    if (kind === 'categories') return a.setRole ? `Build a Set: ${SET_ROLES_BY_ID[a.setRole]?.label ?? a.setRole}` : a.id === 'bedding-sets' ? 'Ready-made sets' : a.blurb || '—'
    if (kind === 'sizes') return a.categoryIds.length ? a.categoryIds.map((id) => catalog.categoriesById[id]?.name ?? id).join(', ') : 'No product types'
    if (kind === 'colors') return a.hex
    return `Default surcharge ${formatPrice(a.defaultSurcharge)}`
  }
  const sub = (a) => (kind === 'sizes' ? a.dims || 'No dimensions' : kind === 'materials' ? (a.short && a.short !== a.name ? a.short : '') : kind === 'categories' ? `/${a.id}` : '')

  const form = (isNew) => (
    <div className="adm-attr__form">
      <AttributeForm kind={kind} draft={editing.draft} setDraft={setDraft} errors={shownErrors} isNew={isNew} categories={categories} usage={isNew ? null : usage[editing.id]} />
      <div className="adm-inline" style={{ marginTop: 'var(--space-4)' }}>
        <button type="button" className="btn btn--sm" onClick={submit} disabled={busy}>
          {busy ? 'Saving…' : isNew ? `Add ${tab.noun}` : 'Save changes'}
        </button>
        <button
          type="button"
          className="btn btn--light btn--sm"
          onClick={() => {
            setEditing(null)
            setSubmitted(false)
          }}
          disabled={busy}
        >
          Cancel
        </button>
      </div>
    </div>
  )

  return (
    <Card className="adm-card--flush" title={tab.label} description={tab.description}>
      <div className="adm-toolbar adm-attr__toolbar">
        <SearchInput value={query} onChange={setQuery} placeholder={`Search ${tab.plural}`} label={`Search ${tab.plural}`} />
        <span className="adm-toolbar__spacer" />
        <button type="button" className="btn btn--sm" onClick={startNew} disabled={busy || editing?.id === null}>
          <Plus size={15} aria-hidden="true" /> Add {tab.noun}
        </button>
      </div>

      {editing?.id === null && (
        <section className="adm-attr adm-attr--new" aria-label={`New ${tab.noun}`}>
          {form(true)}
        </section>
      )}

      {q && <p className="adm-field__hint adm-attr__hint">Clear the search to change the order.</p>}

      {shown.length === 0 ? (
        <div className="adm-empty">
          <tab.icon size={28} strokeWidth={1.4} aria-hidden="true" />
          <p className="muted">{q ? `No ${tab.plural} match “${query.trim()}”.` : `No ${tab.plural} yet. Add the first one.`}</p>
        </div>
      ) : (
        <ul className="adm-attr-list" role="list" aria-busy={busy || undefined}>
          <li className="adm-attr__head" aria-hidden="true">
            <span>Order</span>
            <span>Name</span>
            <span>{kind === 'sizes' ? 'Offered for' : kind === 'colors' ? 'HEX' : kind === 'categories' ? 'Role' : 'Pricing'}</span>
            <span>Used by</span>
            <span>Status</span>
            <span />
          </li>
          {shown.map((a) => {
            const index = list.indexOf(a)
            const u = usage[a.id] ?? { products: [], active: 0, variants: 0 }
            const protectedCategory = kind === 'categories' && isProtectedCategory(a)
            const deleteBlocked = u.products.length ? `Used by ${plural(u.products.length, 'product')} — deactivate it instead` : protectedCategory ? 'Build a Set and ready-made sets depend on this category' : ''
            return (
              <li key={a.id} className={`adm-attr ${a.active ? '' : 'is-inactive'} ${editing?.id === a.id ? 'is-editing' : ''}`}>
                <div className="adm-attr__row">
                  <span className="adm-attr__order">
                    {q ? <span className="muted">{index + 1}</span> : <ReorderButtons index={index} count={list.length} label={a.name} onMove={busy ? () => {} : move} />}
                  </span>
                  <span className="adm-attr__name">
                    {kind === 'colors' && <span className="adm-swatch adm-swatch--lg" style={{ background: a.hex }} aria-hidden="true" />}
                    <span className="adm-attr__text">
                      <span className="adm-attr__title">{a.name}</span>
                      {sub(a) && <span className="adm-attr__sub">{sub(a)}</span>}
                    </span>
                  </span>
                  <span className="adm-attr__detail">{detail(a)}</span>
                  <span className="adm-attr__usage">
                    {u.products.length ? (
                      <>
                        {plural(u.products.length, 'product')}
                        <span className="adm-attr__sub">{plural(u.variants, 'sellable variant')}</span>
                      </>
                    ) : (
                      <span className="muted">Not used</span>
                    )}
                  </span>
                  <span className="adm-attr__status">
                    <span className="adm-switch-row">
                      <Toggle size="sm" hideLabel checked={a.active} disabled={busy} onChange={(on) => setActive(a, on)} label={`Active: ${a.name}`} />
                      <span className={`adm-switch-row__text ${a.active ? '' : 'is-off'}`}>{a.active ? 'Active' : 'Inactive'}</span>
                    </span>
                  </span>
                  <span className="adm-attr__actions">
                    <button type="button" className="adm-icon-btn" onClick={() => startEdit(a)} aria-label={`Edit ${a.name}`} aria-expanded={editing?.id === a.id} disabled={busy}>
                      <Pencil size={14} />
                    </button>
                    <button type="button" className="adm-icon-btn adm-icon-btn--danger" onClick={() => remove(a)} aria-label={deleteBlocked ? `Delete ${a.name} (not possible: ${deleteBlocked})` : `Delete ${a.name}`} title={deleteBlocked || `Delete ${a.name}`} disabled={busy || Boolean(deleteBlocked)}>
                      <Trash2 size={14} />
                    </button>
                  </span>
                </div>
                {!a.active && kind === 'categories' && <p className="adm-attr__note"><StatusBadge status="disabled" label="Inactive" /> Hidden from the shop filters and the product editor.</p>}
                {editing?.id === a.id && form(false)}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
