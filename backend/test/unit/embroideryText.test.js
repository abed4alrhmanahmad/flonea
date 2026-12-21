import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { applyExactText, buildOverlaySvg, isRtl, textStyle } from '../../src/lib/embroideryText.js'
import { applyInstruction, buildPrompt, describeSpec, emptySpec, extractText } from '../../src/lib/customizationSpec.js'

const product = { id: 'cloud-pillow', name: 'Cloud Pillow', category: 'pillows' }
const base = async () => sharp({ create: { width: 400, height: 300, channels: 3, background: '#eee' } }).png().toBuffer()

describe('the requested name is preserved exactly', () => {
  test('names are extracted in any script, quoted or not', () => {
    const cases = [
      ['Add the name عبد in gold', 'عبد'],
      ['Add the name محمد in gold script', 'محمد'],
      ['اكتب اسم محمد', 'محمد'],
      ['اسم عبد بخط ذهبي', 'عبد'],
      ['Add the name Lina in gold', 'Lina'],
      ['embroider initials AA in gold', 'AA'],
      ['add the name "عبد"', 'عبد'],
      ['change the name to محمد', 'محمد'],
      ['make it smaller', null],
    ]
    for (const [input, want] of cases) assert.equal(extractText(input), want, input)
  })

  test('REGRESSION: an unquoted Arabic name used to vanish, leaving the model to invent one', () => {
    const spec = applyInstruction(emptySpec(product), 'Add the name عبد in gold')
    assert.equal(spec.text, 'عبد', 'the spec must carry the exact characters')
    // Byte-for-byte identical: never transliterated, normalised or autocorrected.
    assert.deepEqual([...spec.text], ['ع', 'ب', 'د'])
  })

  test('the spec keeps the name while the model-facing description does not', () => {
    const spec = applyInstruction(emptySpec(product), 'Add the name عبد in gold, centered')
    assert.ok(describeSpec(spec).includes('عبد'), 'people see the exact name')
    assert.ok(!describeSpec(spec, { includeText: false }).includes('عبد'), 'the model does not')
    for (const isFirstTurn of [true, false]) {
      const prompt = buildPrompt({ product, spec, instruction: 'اكتب اسم عبد', isFirstTurn })
      assert.ok(!prompt.includes('عبد'), `the name must not reach the model (isFirstTurn=${isFirstTurn})`)
      assert.ok(/Do not write, letter or spell any text/.test(prompt))
    }
  })

  test('a follow-up mentioning the name is redacted before the model sees it', () => {
    const spec = applyInstruction(emptySpec(product), 'add the name Lina')
    const prompt = buildPrompt({ product, spec, instruction: 'make Lina bigger', isFirstTurn: false })
    assert.ok(!prompt.includes('Lina'))
    assert.ok(prompt.includes('the requested text'))
  })
})

describe('exact text is composited onto the preview', () => {
  test('right-to-left scripts are detected', () => {
    assert.equal(isRtl('عبد'), true)
    assert.equal(isRtl('محمد'), true)
    assert.equal(isRtl('Lina'), false)
  })

  test('style follows the spec: colour, size and placement', () => {
    const s = textStyle({ text: 'عبد', threadColor: 'navy', font: 'script', size: 'large', placement: 'lower-right' }, 1000, 1000)
    assert.equal(s.fill, '#223253')
    assert.equal(s.rtl, true)
    assert.ok(s.fontSize > textStyle({ text: 'x', size: 'small' }, 1000, 1000).fontSize, 'large > small')
    assert.ok(s.x > 500 && s.y > 500, 'lower-right anchor')
  })

  test('the overlay contains the exact characters and is XML-safe', () => {
    const svg = buildOverlaySvg({ text: 'عبد', width: 400, height: 300, style: textStyle({ text: 'عبد' }, 400, 300) }).toString('utf8')
    assert.ok(svg.includes('عبد'))
    assert.ok(svg.includes('direction="rtl"'))
    const risky = buildOverlaySvg({ text: 'A & <B>', width: 400, height: 300, style: textStyle({ text: 'A & <B>' }, 400, 300) }).toString('utf8')
    assert.ok(risky.includes('A &amp; &lt;B&gt;'), 'text is escaped, not injected')
  })

  test('Arabic and Latin names both render real glyphs onto the image', async () => {
    for (const name of ['عبد', 'محمد', 'Lina']) {
      const src = await base()
      const out = await applyExactText(src, { text: name, threadColor: 'black', size: 'large', placement: 'centre' })
      assert.equal(out.applied, true, name)
      assert.notDeepEqual(out.buffer, src, `${name}: the image must change`)
      const { data } = await sharp(out.buffer).greyscale().raw().toBuffer({ resolveWithObject: true })
      let ink = 0
      for (const v of data) if (v < 120) ink++
      assert.ok(ink > 200, `${name}: glyphs must actually be drawn (ink=${ink})`)
    }
  })

  test('a turn with no text leaves the image untouched', async () => {
    const src = await base()
    const out = await applyExactText(src, { text: null })
    assert.equal(out.applied, false)
    assert.equal(out.reason, 'no_text_requested')
    assert.equal(out.buffer, src)
  })

  test('a broken image is reported, never silently passed off as correct', async () => {
    const out = await applyExactText(Buffer.from('not an image'), { text: 'عبد' })
    assert.equal(out.applied, false)
    assert.equal(out.reason, 'overlay_failed')
  })
})
