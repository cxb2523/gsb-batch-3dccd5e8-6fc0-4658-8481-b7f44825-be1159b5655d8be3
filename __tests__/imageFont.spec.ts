import { FONT_CODE_POINT_RANGE, getGlyph, GLYPH_HEIGHT, GLYPH_WIDTH } from '../src/image/font'
import { layoutTable } from '../src/image/layout'
import { renderTablePages } from '../src/image/renderer'
import { createRecordingSurface } from '../src/image/surface'

describe('embedded bitmap font', () => {
  it('covers the full printable ASCII range with well-formed glyphs', () => {
    let litCount = 0

    for (let code = FONT_CODE_POINT_RANGE.start; code <= FONT_CODE_POINT_RANGE.end; code += 1) {
      const glyph = getGlyph(code)
      expect(glyph).not.toBeNull()
      expect(glyph as NonNullable<typeof glyph>).toBeDefined()
      const defined = glyph as NonNullable<typeof glyph>

      expect(defined.bitmap).toHaveLength(GLYPH_HEIGHT)
      defined.bitmap.forEach(row => expect(row).toHaveLength(GLYPH_WIDTH))

      const lit = defined.bitmap.reduce(
        (sum, row) => sum + row.reduce((rowSum, pixel) => rowSum + (pixel ? 1 : 0), 0),
        0,
      )
      if (code !== 32) {
        expect(lit).toBeGreaterThan(0)
        litCount += 1
      }
    }

    expect(litCount).toBe(FONT_CODE_POINT_RANGE.end - FONT_CODE_POINT_RANGE.start)
  })

  it('returns null outside the embedded range', () => {
    expect(getGlyph(31)).toBeNull()
    expect(getGlyph(127)).toBeNull()
  })
})

describe('column alignment across pages', () => {
  it('starts every body cell at the same x coordinate on every page', () => {
    const data = Array.from({ length: 50 }, (_, index) => ({
      id: index.toString(),
      name: `item ${index}`,
      value: (index * 3).toString(),
    }))
    const layout = layoutTable(data, { pageHeight: 240 })
    const pages = renderTablePages(layout, (width, height) => createRecordingSurface(width, height))

    expect(layout.pages.length).toBeGreaterThan(1)
    expect(pages).toHaveLength(layout.pages.length)

    const expectedX = layout.columns.map((_, index) => {
      let x = layout.options.pageMargin
      for (let column = 0; column < index; column += 1) x += layout.columns[column].width

      return x + layout.options.cellPaddingX
    })

    pages.forEach(renderedPage => {
      const surface = renderedPage.surface as ReturnType<typeof createRecordingSurface>
      const textCalls = surface.calls.filter(call => call.type === 'text')

      // Every text call (header and body) starts at a known column x.
      textCalls.forEach(call => {
        expect(expectedX).toContain(call.x)
      })

      // The header band (above the first body row) contains one text origin
      // per column, all at distinct x coordinates.
      const headerBottomY = layout.options.pageMargin + layout.options.headerHeight
      const headerCalls = textCalls.filter(call => (call.y as number) < headerBottomY)
      const headerOrigins = Array.from(new Set(headerCalls.map(call => call.x))).sort((a, b) => a - b)

      expect(headerOrigins).toEqual([...expectedX].sort((a, b) => a - b))
    })
  })
})
