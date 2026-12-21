/**
 * Renders the customer's EXACT requested text onto a generated preview.
 *
 * Why this exists: an image model is not a typesetter. FLUX (and every other image model) rewrites,
 * misspells or invents letters, and with Arabic it also breaks cursive joining and right-to-left
 * order. A customer who asks for "عبد" must never be shown a different name, so the text is not
 * left to the model at all: the model produces the product and the embroidery's look, and the exact
 * characters are composited here from the spec.
 *
 * The spec is the source of truth. Nothing in this module alters the customer's characters.
 */
import sharp from 'sharp'

/** Thread colours, matching the ids in customizationSpec.js THREAD_COLORS. */
const THREAD_HEX = {
  gold: '#c9a227', silver: '#b9bec4', white: '#f6f4ef', ivory: '#efe6d2', beige: '#d8c7a9',
  'dark-green': '#2f4734', sage: '#8a9a7b', navy: '#223253', blush: '#d3a1a1',
  charcoal: '#3d3f43', black: '#1d1f22',
}
const DEFAULT_THREAD = '#c9a227'

/**
 * Font stacks. Every stack ends with a face that carries Arabic glyphs, so a non-Latin name is
 * shaped properly instead of falling back to blank boxes.
 */
const FONT_STACK = {
  script: "'Segoe Script','Gabriola','Brush Script MT','Segoe UI','Arial',cursive",
  serif: "'Georgia','Times New Roman','Segoe UI','Arial',serif",
  sans: "'Segoe UI','Helvetica Neue','Arial',sans-serif",
  monogram: "'Georgia','Times New Roman','Segoe UI','Arial',serif",
}
const DEFAULT_FONT = FONT_STACK.serif

/** Size as a fraction of image width. */
const SIZE_RATIO = { small: 0.055, medium: 0.085, large: 0.12 }

/** Placement anchors as fractions of width/height, matching PLACEMENTS ids. */
const ANCHOR = {
  'upper-left': [0.30, 0.30], 'upper-right': [0.70, 0.30],
  'lower-left': [0.30, 0.74], 'lower-right': [0.70, 0.74],
  centre: [0.50, 0.57], edge: [0.50, 0.88],
}
const DEFAULT_ANCHOR = ANCHOR.centre

const escapeXml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]))

/** True when the string contains right-to-left script (Arabic, Hebrew, Persian…). */
export const isRtl = (text) => /[֐-׿؀-ۿ܀-ݏݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/.test(String(text))

/** Everything the overlay needs, derived from the spec. Exported for testing. */
export function textStyle(spec = {}, width = 1024, height = 1024) {
  const [fx, fy] = ANCHOR[spec.placement] ?? DEFAULT_ANCHOR
  const ratio = SIZE_RATIO[spec.size] ?? SIZE_RATIO.medium
  const fontSize = Math.max(14, Math.round(width * ratio))
  return {
    fill: THREAD_HEX[spec.threadColor] ?? DEFAULT_THREAD,
    fontFamily: FONT_STACK[spec.font] ?? DEFAULT_FONT,
    fontSize,
    x: Math.round(width * fx),
    y: Math.round(height * fy),
    rtl: isRtl(spec.text ?? ''),
  }
}

/**
 * The SVG overlay. The text is drawn three times — a soft dark copy for the depression the thread
 * makes in the fabric, a light copy for the sheen on top of the stitches, then the thread colour
 * itself with a slight stroke so it reads as raised floss rather than flat print.
 */
export function buildOverlaySvg({ text, width, height, style }) {
  const t = escapeXml(text)
  const { fill, fontFamily, fontSize, x, y, rtl } = style
  const common = `x="${x}" y="${y}" font-family="${fontFamily}" font-size="${fontSize}" text-anchor="middle" ${rtl ? 'direction="rtl"' : ''}`
  const blur = Math.max(1, Math.round(fontSize * 0.035))
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <defs>
    <filter id="stitch" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="${blur}" />
    </filter>
  </defs>
  <g>
    <text ${common} fill="#000000" opacity="0.38" filter="url(#stitch)" transform="translate(0,${Math.round(fontSize * 0.045)})">${t}</text>
    <text ${common} fill="#ffffff" opacity="0.30" transform="translate(0,${-Math.max(1, Math.round(fontSize * 0.022))})">${t}</text>
    <text ${common} fill="${fill}" stroke="${fill}" stroke-width="${Math.max(0.5, fontSize * 0.012)}" stroke-linejoin="round">${t}</text>
  </g>
</svg>`,
    'utf8',
  )
}

/**
 * Composites the exact text onto the preview and reports what it did.
 *
 * Returns the original buffer untouched when the spec carries no text, so an ordinary
 * "make it smaller" turn is not altered. Never throws for styling reasons: if compositing fails the
 * caller is told, and can refuse to present the preview rather than show a wrong name.
 */
export async function applyExactText(imageBuffer, spec, { logger } = {}) {
  const text = typeof spec?.text === 'string' ? spec.text.trim() : ''
  if (!text) return { buffer: imageBuffer, applied: false, reason: 'no_text_requested' }

  try {
    const meta = await sharp(imageBuffer).metadata()
    const width = meta.width ?? 1024
    const height = meta.height ?? 1024
    const style = textStyle(spec, width, height)
    const svg = buildOverlaySvg({ text, width, height, style })
    const buffer = await sharp(imageBuffer)
      .composite([{ input: svg, top: 0, left: 0 }])
      .toBuffer()
    return { buffer, applied: true, text, style }
  } catch (error) {
    logger?.warn?.({ err: error.message }, 'exact text overlay failed')
    return { buffer: imageBuffer, applied: false, reason: 'overlay_failed', error: error.message }
  }
}
