/**
 * Structured customization specification.
 *
 * The generated image is only a picture. The SPEC is the record of what the customer actually asked
 * for, and it is what production would be made from. It is built up turn by turn: each instruction
 * updates the fields it mentions and leaves everything else alone, which is what makes the
 * conversation feel continuous instead of starting over on every message.
 *
 * Field extraction is deliberately deterministic (no model call): quoted text, a colour word, a
 * placement, a size, a font family. Anything it cannot classify is kept verbatim in `notes` and in
 * the turn history, so nothing the customer said is ever lost — see the limitation noted in
 * `describeSpec`: the image model understands the full sentence, the extractor only the parts it
 * recognises.
 */

export const THREAD_COLORS = [
  { id: 'gold', label: 'gold', match: /\bgold(en)?\b/i },
  { id: 'silver', label: 'silver', match: /\bsilver\b/i },
  { id: 'white', label: 'white', match: /\bwhite\b/i },
  { id: 'ivory', label: 'ivory', match: /\b(ivory|cream)\b/i },
  { id: 'beige', label: 'beige', match: /\b(beige|sand|taupe)\b/i },
  { id: 'dark-green', label: 'dark green', match: /\b(dark[- ]?green|forest[- ]?green|emerald)\b/i },
  { id: 'sage', label: 'sage green', match: /\bsage\b/i },
  { id: 'navy', label: 'navy', match: /\b(navy|dark[- ]?blue)\b/i },
  { id: 'blush', label: 'blush pink', match: /\b(blush|pink|rose)\b/i },
  { id: 'charcoal', label: 'charcoal', match: /\b(charcoal|dark[- ]?grey|dark[- ]?gray)\b/i },
  { id: 'black', label: 'black', match: /\bblack\b/i },
]

export const PLACEMENTS = [
  { id: 'upper-left', label: 'upper-left corner', match: /\b(upper|top)[- ]?left\b/i },
  { id: 'upper-right', label: 'upper-right corner', match: /\b(upper|top)[- ]?right\b/i },
  { id: 'lower-left', label: 'lower-left corner', match: /\b(lower|bottom)[- ]?left\b/i },
  { id: 'lower-right', label: 'lower-right corner', match: /\b(lower|bottom)[- ]?right\b/i },
  { id: 'centre', label: 'centre', match: /\b(centre|center|middle)\b/i },
  { id: 'edge', label: 'along the edge', match: /\b(along the )?(edge|hem|border|trim)\b/i },
]

export const FONTS = [
  { id: 'script', label: 'elegant script', match: /\b(script|cursive|handwritten|calligraph\w*)\b/i },
  { id: 'serif', label: 'classic serif', match: /\bserif\b/i },
  { id: 'sans', label: 'clean sans-serif', match: /\b(sans|modern|minimal)\b/i },
  { id: 'monogram', label: 'monogram', match: /\bmonogram\b/i },
]

export const SIZES = [
  { id: 'small', label: 'small', match: /\b(small|smaller|tiny|subtle|discreet)\b/i },
  { id: 'medium', label: 'medium', match: /\b(medium|normal|standard)\b/i },
  { id: 'large', label: 'large', match: /\b(large|larger|bigger|bold)\b/i },
]

export const TYPES = [
  { id: 'embroidery', label: 'embroidery', match: /\bembroider\w*\b/i },
  { id: 'monogram', label: 'monogram', match: /\bmonogram\b/i },
  { id: 'print', label: 'print', match: /\b(print|printed)\b/i },
]

const first = (list, text) => list.find((o) => o.match.test(text)) ?? null

/** Pulls the text to stitch out of quotes, or an "initials XX" / "name Sarah" phrase. */
/**
 * Words that follow the name rather than belong to it ("name Lina in gold" -> "Lina").
 * Arabic included, because the trigger words below accept Arabic requests too.
 */
// Two patterns, because \b is defined on [A-Za-z0-9_] and so never matches at an Arabic word edge —
// Arabic stopwords have to be delimited by whitespace/end instead.
const TRAILING_STOPWORDS_LATIN =
  /\s+(instead|please|on|in|at|to|with|using|for|and|the|a|an|centred|centered|colou?r|thread|font|style|size)\b[\s\S]*$/iu
const TRAILING_STOPWORDS_ARABIC =
  /\s+(بخط|بلون|على|في|من|مع|اللون|خط|حجم|رجاء|فضلك|وسط|صغير|كبير)(\s[\s\S]*)?$/u
/** A second trigger word inside the capture ("اكتب اسم محمد" -> drop "اسم"). */
const LEADING_TRIGGER = /^(?:initials?|names?|word|text|letters?|اسم|الاسم|كلمة|نص)\s+/iu

/**
 * Pulls the text to stitch out of the instruction: quoted text, or an
 * "initials XX" / "name Sarah" / "اسم عبد" phrase.
 *
 * SCRIPT-NEUTRAL ON PURPOSE. This used to match `[A-Za-z]` only, so an unquoted Arabic name was
 * never captured: spec.text stayed null, the prompt carried no exact-text instruction, and the
 * image model invented a name of its own — which is exactly how "عبد" came back as something else.
 * Any letter in any script is accepted now, and the customer's characters are never altered.
 */
export function extractText(instruction) {
  const quoted = instruction.match(/["“”'‘’«»]([^"“”'‘’«»]{1,40})["“”'‘’«»]/u)
  if (quoted) return quoted[1].trim() || null

  // \p{L} letters, \p{M} combining marks (Arabic diacritics), plus spaces and name punctuation.
  const named = instruction.match(
    /(?:initials?|names?|word|text|letters?|اسم|الاسم|كلمة|نص|اكتب|أكتب)\s*[:：]?\s*(?:to\s+|is\s+)?([\p{L}\p{M}][\p{L}\p{M} .'’-]{0,39})/iu,
  )
  if (!named) return null
  const cleaned = named[1]
    .replace(LEADING_TRIGGER, '')
    .replace(TRAILING_STOPWORDS_LATIN, '')
    .replace(TRAILING_STOPWORDS_ARABIC, '')
    .trim()
  return cleaned || null
}

export const emptySpec = (product) => ({
  productId: product.id,
  productName: product.name,
  text: null,
  type: 'embroidery',
  threadColor: null,
  font: null,
  placement: null,
  size: 'medium',
  notes: [],
})

/**
 * Applies one instruction to the spec. Only fields the instruction mentions change — that is what
 * keeps earlier choices intact when the customer says "now make it smaller".
 */
export function applyInstruction(spec, instruction, limits = {}) {
  const text = String(instruction)
  const next = { ...spec, notes: [...(spec.notes ?? [])] }

  const wantsRemoval = /\b(remove|delete|get rid of|take off)\b/i.test(text)
  const newText = extractText(text)
  if (newText) next.text = limits.maxTextLength ? newText.slice(0, limits.maxTextLength) : newText
  else if (wantsRemoval && !newText) next.text = null

  const color = first(THREAD_COLORS, text)
  if (color) next.threadColor = color.id
  const placement = first(PLACEMENTS, text)
  if (placement) next.placement = placement.id
  const font = first(FONTS, text)
  if (font) next.font = font.id
  const size = first(SIZES, text)
  if (size) next.size = size.id
  const type = first(TYPES, text)
  if (type) next.type = type.id

  // Anything not captured above still matters: keep the sentence so nothing is silently dropped.
  const captured = Boolean(newText || color || placement || font || size || type)
  if (!captured) next.notes = [...next.notes, text.trim()].slice(-5)
  return next
}

const labelOf = (list, id) => list.find((o) => o.id === id)?.label ?? id

/**
 * Human-readable summary of the spec — shown to the customer and to the admin on the order.
 *
 * `includeText` separates the two audiences, which is the point: people must always see the exact
 * requested name (that is the record production works from), while the IMAGE MODEL must not be told
 * it at all, or it will try to spell it and get it wrong. buildPrompt passes includeText: false.
 */
export function describeSpec(spec, { includeText = true } = {}) {
  const bits = []
  if (includeText && spec.text) bits.push(`“${spec.text}”`)
  bits.push(labelOf(TYPES, spec.type))
  if (spec.threadColor) bits.push(`in ${labelOf(THREAD_COLORS, spec.threadColor)} thread`)
  if (spec.font) bits.push(`${labelOf(FONTS, spec.font)} style`)
  if (spec.placement) bits.push(`on the ${labelOf(PLACEMENTS, spec.placement)}`)
  if (spec.size) bits.push(`${labelOf(SIZES, spec.size)} size`)
  return bits.join(', ')
}

/**
 * Builds the image instruction from the WHOLE spec plus the newest sentence, so the model is told
 * the complete current design every turn rather than just the latest delta.
 */
/**
 * Removes the requested name from a sentence shown to the image model, so a follow-up such as
 * "make عبد bigger" does not hand the characters back to it. The customer's own wording is kept in
 * the transcript and the spec; only the model's copy is redacted.
 */
export function redactText(sentence, text) {
  if (!text) return sentence
  const escaped = String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return String(sentence).replace(new RegExp(escaped, 'gu'), 'the requested text').trim()
}

export function buildPrompt({ product, spec, instruction, isFirstTurn }) {
  const kind = product.category || 'bedding product'
  // No text in the model's description: the exact characters are composited afterwards.
  const design = describeSpec(spec, { includeText: false })
  const lines = [
    `This is a photograph of an existing product: ${product.name} (${kind}).`,
    isFirstTurn
      ? `Add this customization to it: ${design}.`
      : `The product already carries this customization: ${design}. Apply this change: ${redactText(instruction, spec.text)}.`,
    'Keep the product itself unchanged: same shape, fabric, texture, colour, folds, lighting, shadows, camera angle and background.',
    'Do not restyle, re-render or replace the product, and do not add any other object.',
    'The customization must look physically applied to the fabric, following its folds and lighting.',
  ]
  // The model is NOT asked to write the text. It rewrites, misspells and invents names, and with
  // Arabic it also breaks cursive joining and right-to-left order — which is how a request for
  // "عبد" came back as a different name. The exact characters are composited afterwards from the
  // spec (lib/embroideryText.js), so here the model is asked to leave that area clear instead.
  if (spec.text) {
    lines.push(
      'Do not write, letter or spell any text, name, monogram or lettering in the image.',
      `Leave the ${labelOf(PLACEMENTS, spec.placement) || 'centre'} area clean and unmarked, ready for stitching to be added there.`,
    )
  }
  if (spec.notes?.length) lines.push(`Also respect: ${spec.notes.join('; ')}`)
  return lines.join(' ')
}
