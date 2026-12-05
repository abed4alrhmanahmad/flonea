/**
 * Store Attributes — the one source of category, size, colour and material names, dimensions and
 * swatches (Admin → Store Attributes, database tables categories / attribute_*).
 *
 * The store calls `setAttributes()` with the attributes from the API whenever its data changes; every
 * label, swatch, filter and category lookup reads from here. The presets in data/catalog.js are only
 * the bundled first-paint fallback used until the API answers (see `presetAttributes`).
 *
 * Shape: { categories, sizes, colors, materials }, each an array in display order:
 *   category { id, name, singular, blurb, image, setRole, active, sortOrder }
 *   size     { id, name, width, length, unit, dims, active, sortOrder, categoryIds }
 *   color    { id, name, hex, active, sortOrder }
 *   material { id, name, short, description, defaultSurcharge, active, sortOrder }
 */
import { CATEGORIES, COLORS, MATERIALS, SIZES } from '../data/catalog.js'

export const ATTRIBUTE_KINDS = ['categories', 'sizes', 'colors', 'materials']
/** Product dimension → attribute list. */
export const KIND_FOR_DIMENSION = { size: 'sizes', color: 'colors', material: 'materials', category: 'categories' }

const SET_ROLE_PRESET = { 'duvet-covers': 'duvet', pillows: 'pillow', pillowcases: 'pillow' }

const parseDims = (dims) => {
  const m = /^(\d+(?:\.\d)?) × (\d+(?:\.\d)?) (cm|in)$/.exec(dims ?? '')
  return m ? { width: Number(m[1]), length: Number(m[2]), unit: m[3] } : { width: null, length: null, unit: 'cm' }
}

/** Dimension label exactly as the database derives it (e.g. "220 × 240 cm"). */
export function formatDims({ width, length, unit = 'cm' }) {
  const n = (v) => String(Math.round(Number(v) * 10) / 10)
  return width == null || length == null || width === '' || length === '' ? '' : `${n(width)} × ${n(length)} ${unit}`
}

/** The bundled presets in the attribute shape (same values and order the database was seeded with). */
export function presetAttributes() {
  return {
    categories: CATEGORIES.map((c, i) => ({ id: c.id, name: c.name, singular: c.singular, blurb: c.blurb, image: c.image, setRole: SET_ROLE_PRESET[c.id] ?? null, active: true, sortOrder: i + 1 })),
    sizes: Object.values(SIZES).map((s) => ({
      id: s.id,
      name: s.name,
      ...parseDims(s.dims),
      dims: s.dims,
      active: true,
      sortOrder: s.order,
      categoryIds: s.order < 10 ? ['duvet-covers'] : ['pillowcases', 'pillows'],
    })),
    colors: Object.values(COLORS).map((c, i) => ({ id: c.id, name: c.name, hex: c.hex, active: true, sortOrder: i + 1 })),
    materials: Object.values(MATERIALS).map((m, i) => ({ id: m.id, name: m.name, short: m.short, description: m.description, defaultSurcharge: 0, active: true, sortOrder: i + 1 })),
  }
}

function indexAttributes(attributes) {
  const byId = (list) => Object.fromEntries((list ?? []).map((a) => [a.id, a]))
  return {
    lists: attributes,
    category: byId(attributes.categories),
    size: byId(attributes.sizes),
    color: byId(attributes.colors),
    material: byId(attributes.materials),
  }
}

let current = null
let currentSource = null

/** Makes these attributes the ones every lookup uses (called by the store). */
export function setAttributes(attributes) {
  if (!attributes || attributes === currentSource) return
  currentSource = attributes
  current = indexAttributes(attributes)
}

/** { lists, category, size, color, material } — lookups by id. */
export function attributeIndex() {
  if (!current) setAttributes(presetAttributes())
  return current
}

/** One attribute by dimension ('size' | 'color' | 'material' | 'category') and id, or null. */
export const getAttribute = (dimension, id) => attributeIndex()[dimension]?.[id] ?? null

/** Inactive attributes keep their labels but are not offered for sale or for new assignments. */
export const isAttributeActive = (dimension, id) => getAttribute(dimension, id)?.active !== false

export const categoryName = (id) => getAttribute('category', id)?.name ?? id
