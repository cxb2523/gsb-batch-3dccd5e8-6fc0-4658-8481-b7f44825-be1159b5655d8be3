import {
  layoutTable,
  layoutEmptyTable,
  normalizeTable,
  serializeCellValue,
  DEFAULT_IMAGE_LAYOUT_OPTIONS,
  type ImageLayoutOptions,
} from '../src/image/layout'
import { planImageExport } from '../src/image/exportImage'

const compact: ImageLayoutOptions = {
  pageWidth: 480,
  pageHeight: 320,
  minColumnWidth: 40,
  maxColumnWidth: 200,
}

describe('table normalization', () => {
  it('serializes non-string cells deterministically', () => {
    expect(serializeCellValue(null)).toBe('')
    expect(serializeCellValue(undefined)).toBe('')
    expect(serializeCellValue(123)).toBe('123')
    expect(serializeCellValue([1, 2])).toBe('[1,2]')
    expect(serializeCellValue({ a: 1 })).toBe('{"a":1}')
  })

  it('orders fields by first appearance and fills missing cells', () => {
    const normalized = normalizeTable([
      { a: 1, b: 2 },
      { b: 3, c: 4 },
    ])

    expect(normalized.fields).toEqual(['a', 'b', 'c'])
    expect(normalized.rows).toEqual([
      ['1', '2', ''],
      ['', '3', '4'],
    ])
  })
})

describe('adaptive column widths', () => {
  it('sizes each column from its own content and keeps shared geometry identical', () => {
    const layout = layoutTable([
      { id: '1', name: 'x', huge: 'z'.repeat(200) },
      { id: '22', name: 'yy', huge: 'z'.repeat(200) },
    ], compact)

    const widths = layout.columns.map(column => column.width)

    expect(widths[0]).toBeLessThan(widths[2])
    expect(widths[1]).toBeLessThan(widths[2])

    // Rerun must yield exactly the same column widths.
    const rerun = layoutTable([
      { id: '1', name: 'x', huge: 'z'.repeat(200) },
      { id: '22', name: 'yy', huge: 'z'.repeat(200) },
    ], compact)

    expect(rerun.columns.map(column => column.width)).toEqual(widths)
  })

  it('never exceeds the configured page width', () => {
    const layout = layoutTable(
      Array.from({ length: 8 }, (_, index) => ({
        short: 'v',
        [`long_${index}`]: 'w'.repeat(300),
      })),
      compact,
    )

    const total = layout.columns.reduce((sum, column) => sum + column.width, layout.options.borderWidth)

    expect(total).toBeLessThanOrEqual(compact.pageWidth as number)
    layout.columns.forEach(column => {
      expect(column.width).toBeGreaterThanOrEqual(compact.minColumnWidth as number)
      expect(column.width).toBeLessThanOrEqual(compact.maxColumnWidth as number)
    })
  })

  it('wraps long cells instead of expanding the table past the canvas', () => {
    const layout = layoutTable([
      { note: 'word '.repeat(100) },
    ], compact)

    const column = layout.columns[0]
    const cell = layout.pages[0].rows[0].cells[0]

    expect(column.width).toBeLessThanOrEqual(compact.maxColumnWidth as number)
    expect(cell.lines.length).toBeGreaterThan(1)
    expect(cell.lines.every(line => line.width <= column.contentWidth)).toBe(true)
  })
})

describe('pagination', () => {
  it('splits rows across pages and repeats every column on each page', () => {
    const data = Array.from({ length: 60 }, (_, index) => ({
      id: index.toString(),
      name: `name ${index}`,
    }))
    const layout = layoutTable(data, { ...compact, pageHeight: 240 })

    expect(layout.pages.length).toBeGreaterThan(1)
    const totalRows = layout.pages.reduce((sum, page) => sum + page.rows.length, 0)
    expect(totalRows).toBe(60)

    const fieldSignature = layout.columns.map(column => column.field).join('|')

    layout.pages.forEach(page => {
      expect(page.width).toBe(layout.pages[0].width)
      page.rows.forEach(row => {
        expect(row.cells.length).toBe(layout.columns.length)
      })
      // Every page is bounded by the requested page height (header included).
      expect(page.height).toBeLessThanOrEqual(240)
    })
    expect(fieldSignature).toBe('id|name')
  })

  it('keeps a single oversized row on its own page instead of dropping it', () => {
    const layout = layoutTable([
      { id: '1', note: 'a'.repeat(400) },
      { id: '2', note: 'short' },
    ], { ...compact, pageHeight: 160 })

    const totalRows = layout.pages.reduce((sum, page) => sum + page.rows.length, 0)
    expect(totalRows).toBe(2)
    expect(layout.pages.some(page => page.rows[0]?.index === 0)).toBe(true)
    expect(layout.pages.some(page => page.rows[0]?.index === 1)).toBe(true)
  })

  it('paginates deterministically given the same row heights', () => {
    const data = Array.from({ length: 40 }, (_, index) => ({ id: index.toString() }))
    const first = layoutTable(data, compact)
    const second = layoutTable(data, compact)

    expect(second.pages.map(page => page.rows.map(row => row.index))).toEqual(
      first.pages.map(page => page.rows.map(row => row.index)),
    )
    expect(second.pages.map(page => page.height)).toEqual(
      first.pages.map(page => page.height),
    )
  })
})

describe('edge cases', () => {
  it('lays out an empty table as a single header-only page', () => {
    const layout = layoutEmptyTable(['name', 'value'], compact)

    expect(layout.pages).toHaveLength(1)
    expect(layout.pages[0].rows).toHaveLength(0)
    expect(layout.columns.map(column => column.field)).toEqual(['name', 'value'])
    expect(layout.pages[0].height).toBeGreaterThan(0)
  })

  it('supports a table with no fields at all', () => {
    const layout = layoutTable([{}], compact)

    expect(layout.pages).toHaveLength(1)
    expect(layout.pages[0].rows).toHaveLength(1)
    expect(layout.columns[0].width).toBeGreaterThan(0)
  })

  it('handles single-row data and special characters without throwing', () => {
    expect(() => planImageExport([
      {
        html: '<script>alert("x")</script>',
        emoji: '😀🎉',
        cjk: '中文内容',
        newline: 'a\nb\nc',
        tab: 'a\tb',
      },
    ], undefined, compact)).not.toThrow()
  })

  it('defaults remain stable', () => {
    expect(DEFAULT_IMAGE_LAYOUT_OPTIONS.pageWidth).toBe(1240)
    expect(DEFAULT_IMAGE_LAYOUT_OPTIONS.pageHeight).toBe(1754)
  })

  it('keeps a column width independent of other columns content', () => {
    const baseline = layoutTable([
      { a: 'same', b: 'same' },
    ], compact)
    const widenedElsewhere = layoutTable([
      { a: 'same', b: 'z'.repeat(300) },
    ], compact)

    const columnA = (layout: typeof baseline) => layout.columns.find(column => column.field === 'a') as { width: number }

    // Column 'a' content is unchanged, so its width must not move even though
    // column 'b' grew dramatically and triggered table-wide shrinking.
    expect(columnA(widenedElsewhere).width).toBe(columnA(baseline).width)
  })

  it('changes pagination only when row heights or page heights change', () => {
    const data = Array.from({ length: 30 }, (_, index) => ({ id: index.toString() }))
    const reference = layoutTable(data, compact)
    const sameHeightDifferentValues = layoutTable(
      data.map(row => ({ id: row.id, extra: 'v'.repeat(4) })),
      compact,
    )

    // Adding a short second column does not change any page's row grouping.
    expect(sameHeightDifferentValues.pages.map(page => page.rows.map(row => row.index))).toEqual(
      reference.pages.map(page => page.rows.map(row => row.index)),
    )

    const shorterPage = layoutTable(data, { ...compact, pageHeight: (compact.pageHeight as number) / 2 })
    expect(shorterPage.pages.length).toBeGreaterThan(reference.pages.length)
  })
})
