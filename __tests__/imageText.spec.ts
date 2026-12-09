import {
  createTextMeasurer,
  wrapText,
  normalizeCellText,
  isWideCodePoint,
  codePointToString,
  forEachCodePoint,
} from '../src/image/text'

describe('deterministic text measurement', () => {
  const measurer = createTextMeasurer({ fontSize: 14 })

  it('measures narrow and wide code points with a stable ratio', () => {
    const narrow = measurer.measureText('abc')
    const narrowSingle = measurer.measureCodePoint('a'.charCodeAt(0))
    const wide = measurer.measureCodePoint('中'.codePointAt(0) as number)

    expect(narrow).toBe(narrowSingle * 3)
    // A wide glyph occupies two narrow cells, sharing the same tracking gap.
    expect(wide).toBe(narrowSingle * 2 - measurer.tracking)
  })

  it('classifies CJK and emoji code points as wide', () => {
    expect(isWideCodePoint('中'.codePointAt(0) as number)).toBe(true)
    expect(isWideCodePoint('あ'.codePointAt(0) as number)).toBe(true)
    expect(isWideCodePoint('😀'.codePointAt(0) as number)).toBe(true)
    expect(isWideCodePoint('a'.charCodeAt(0))).toBe(false)
  })

  it('produces identical widths for identical input', () => {
    const text = 'stable width 123'

    expect(measurer.measureText(text)).toBe(measurer.measureText(text))
  })

  it('handles surrogate pairs as single code points', () => {
    const codePoints: number[] = []
    forEachCodePoint('a😀b', codePoint => codePoints.push(codePoint))

    expect(codePoints).toEqual([97, 0x1F600, 98])
    expect(codePointToString(0x1F600)).toBe('😀')
    expect(measurer.measureText('😀')).toBe(measurer.measureCodePoint(0x1F600))
  })

  it('normalizes tabs, CRLF and control characters', () => {
    expect(normalizeCellText('a\tb')).toBe('a    b')
    expect(normalizeCellText('a\r\nb')).toBe('a\nb')
    expect(normalizeCellText('a\x01b')).toBe('a b')
  })
})

describe('greedy line wrapping', () => {
  const measurer = createTextMeasurer({ fontSize: 14 })

  it('wraps long ASCII text without dropping content', () => {
    const text = 'lorem '.repeat(40).trim()
    const maxWidth = measurer.measureText('lorem lorem')
    const result = wrapText(text, maxWidth, measurer)

    expect(result.lines.length).toBeGreaterThan(1)
    expect(result.lines.every(line => line.width <= maxWidth)).toBe(true)
    expect(result.lines.map(line => line.text).join(' ').replace(/\s+/g, ' ')).toBe(text)
    expect(result.height).toBe(result.lines.length * measurer.lineHeight)
  })

  it('splits a single oversized token at code point boundaries', () => {
    const token = 'x'.repeat(100)
    const maxWidth = measurer.measureCodePoint('x'.charCodeAt(0)) * 5
    const result = wrapText(token, maxWidth, measurer)

    expect(result.lines.length).toBeGreaterThan(1)
    expect(result.lines.every(line => line.width <= maxWidth)).toBe(true)
    expect(result.lines.map(line => line.text).join('')).toBe(token)
  })

  it('wraps CJK text one wide character at a time', () => {
    const text = '中文测试'.repeat(10)
    const wide = measurer.measureCodePoint('中'.codePointAt(0) as number)
    const result = wrapText(text, wide * 3, measurer)

    expect(result.lines.length).toBeGreaterThan(1)
    expect(result.lines.every(line => line.width <= wide * 3)).toBe(true)
    expect(result.lines.map(line => line.text).join('')).toBe(text)
  })

  it('preserves explicit hard line breaks', () => {
    const result = wrapText('line1\nline2\nline3', Number.POSITIVE_INFINITY, measurer)

    expect(result.lines.map(line => line.text)).toEqual(['line1', 'line2', 'line3'])
  })

  it('wraps empty and whitespace strings into a single empty line', () => {
    expect(wrapText('', 100, measurer).lines).toEqual([{ text: '', width: 0 }])
    expect(wrapText('   ', 100, measurer).lines).toEqual([{ text: '', width: 0 }])
  })
})
