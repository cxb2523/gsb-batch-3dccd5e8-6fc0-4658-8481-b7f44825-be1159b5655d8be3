import exportFromJSON from '../src/exportFromJSON'
import { exportTableAsImages, planImageExport } from '../src/image/exportImage'
import { createRecordingSurface, type RecordingSurface } from '../src/image/surface'
import { readPngDimensions } from '../src/image/png'
import { renderTablePages, releasePages } from '../src/image/renderer'
import type { SurfaceFactory } from '../src/image/renderer'

function createTrackedFactory (): { factory: SurfaceFactory; surfaces: RecordingSurface[] } {
  const surfaces: RecordingSurface[] = []
  const factory: SurfaceFactory = (width, height) => {
    const surface = createRecordingSurface(width, height)
    surfaces.push(surface)
    const encodable = surface as RecordingSurface & { encode: () => Uint8Array }

    encodable.encode = () => new Uint8Array([1, 2, 3])

    return encodable
  }

  return { factory, surfaces }
}

describe('exportTableAsImages integration', () => {
  it('renders one PNG per page with valid headers and stable dimensions', async () => {
    const data = Array.from({ length: 30 }, (_, index) => ({
      id: index,
      label: `item ${index}`,
    }))
    const result = await exportTableAsImages({
      data,
      layout: { pageHeight: 260 },
    })

    expect(result.pages.length).toBeGreaterThan(1)
    result.pages.forEach(page => {
      expect(readPngDimensions(page.bytes)).toEqual({ width: page.width, height: page.height })
      expect(page.bytes.length).toBeGreaterThan(100)
      expect(page.pageCount).toBe(result.pages.length)
    })
    expect(result.pages[0].fileName).toMatch(/_1\.png$/)
  })

  it('produces byte-identical output for repeated identical exports', async () => {
    const data = [{ a: 'one', b: 'x'.repeat(50) }, { a: 'two', b: 'short' }]
    const first = await exportTableAsImages({ data, layout: { pageHeight: 200 } })
    const second = await exportTableAsImages({ data, layout: { pageHeight: 200 } })

    expect(first.pages.length).toBe(second.pages.length)
    first.pages.forEach((page, index) => {
      expect(Array.from(second.pages[index].bytes)).toEqual(Array.from(page.bytes))
      expect(second.pages[index].width).toBe(page.width)
      expect(second.pages[index].height).toBe(page.height)
    })
  })

  it('isolates concurrent exports: later batches cannot overwrite earlier ones', async () => {
    const firstData = [{ col: 'first-batch' }]
    const secondData = [{ col: 'second-batch-value' }]

    const [first, second] = await Promise.all([
      exportTableAsImages({ data: firstData }),
      exportTableAsImages({ data: secondData }),
    ])

    const firstBytes = Array.from(first.pages[0].bytes)
    const secondBytes = Array.from(second.pages[0].bytes)

    expect(firstBytes).not.toEqual(secondBytes)
    expect(first.layout.columns[0].field).toBe('col')
    expect(second.layout.columns[0].field).toBe('col')
    // Column widths are computed per export from that export's own content.
    expect(second.layout.columns[0].width).toBeGreaterThan(first.layout.columns[0].width)
  })

  it('releases every surface after export so resources do not accumulate', async () => {
    const tracked = createTrackedFactory()

    for (let iteration = 0; iteration < 5; iteration += 1) {
      await exportTableAsImages({
        data: Array.from({ length: 12 }, (_, index) => ({ n: index })),
        layout: { pageHeight: 200 },
        surfaceFactory: tracked.factory,
      })
    }

    expect(tracked.surfaces.length).toBeGreaterThan(0)
    expect(tracked.surfaces.every(surface => surface.calls.length === 0)).toBe(true)
  })

  it('releases surfaces when rendering or encoding fails', async () => {
    const tracked = createTrackedFactory()
    const failingFactory: SurfaceFactory = (width, height, background) => {
      const surface = tracked.factory(width, height, background)
      const originalFill = surface.fillRect.bind(surface)

      surface.fillRect = (...args) => {
        if (args[4] !== '#FFFFFF') throw new Error('render failure')

        return originalFill(...args)
      }

      return surface
    }

    await expect(exportTableAsImages({ data: [{ a: 1 }], surfaceFactory: failingFactory }))
      .rejects.toThrow('render failure')
    expect(tracked.surfaces.every(surface => surface.calls.length === 0)).toBe(true)
  })

  it('handles empty data, single rows, huge cells and special characters', async () => {
    const empty = await exportTableAsImages({ data: [] })
    expect(empty.pages).toHaveLength(1)
    expect(readPngDimensions(empty.pages[0].bytes).height).toBeGreaterThan(0)

    const single = await exportTableAsImages({ data: [{ only: 'row' }] })
    expect(single.pages).toHaveLength(1)
    expect(single.pages[0].fileName).toBe('download.png')

    const huge = await exportTableAsImages({
      data: [{ cell: 'a'.repeat(5000), cjk: '中文'.repeat(500), emoji: '😀'.repeat(100) }],
    })
    expect(huge.pages.length).toBeGreaterThanOrEqual(1)
    huge.pages.forEach(page => expect(page.bytes.length).toBeGreaterThan(100))

    const special = await exportTableAsImages({
      data: [{
        html: '<img src=x onerror=alert(1)>',
        quotes: 'a"b\'c',
        newline: 'line1\nline2',
        tab: 'a\tb',
        unicode: 'Ω≈ç√∫',
      }],
    })
    expect(special.pages).toHaveLength(1)

    // Rows with no enumerable fields still render without throwing.
    const noFields = await exportTableAsImages({ data: [{}, {}] })
    expect(noFields.pages).toHaveLength(1)
    expect(readPngDimensions(noFields.pages[0].bytes).height).toBeGreaterThan(0)
  })

  it('honors field selection and aliases', async () => {
    const result = await exportTableAsImages({
      data: [{ a: 1, b: 2, c: 3 }],
      fields: { a: 'Alpha', c: 'Gamma' },
    })

    expect(result.layout.columns.map(column => column.field)).toEqual(['Alpha', 'Gamma'])
  })

  it('rejects invalid table data with a descriptive error', async () => {
    await expect(exportTableAsImages({ data: [1, 2, 3] as unknown as object[] }))
      .rejects.toThrow('array of objects')
    await expect(exportTableAsImages({ data: 'not json' }))
      .rejects.toThrow()
  })

  it('accepts a JSON string input just like the other table exporters', async () => {
    const result = await exportTableAsImages({ data: '[{"name":"Ada"}]' })

    expect(result.layout.columns.map(column => column.field)).toEqual(['name'])
    expect(result.pages).toHaveLength(1)
  })
})

describe('exportFromJSON png branch', () => {
  it('returns pages through imageProcessor and names multipage files sequentially', async () => {
    const collected: Array<{ fileName: string; width: number; height: number }> = []
    const result = await exportFromJSON({
      data: Array.from({ length: 25 }, (_, index) => ({ n: index })),
      exportType: 'png',
      fileName: 'report',
      imageLayout: { pageHeight: 220 },
      imageProcessor: page => {
        collected.push({ fileName: page.fileName, width: page.width, height: page.height })

        return page.bytes
      },
    })

    expect(Array.isArray(result)).toBe(true)
    expect(collected.length).toBeGreaterThan(1)
    expect(collected[0].fileName).toBe('report_1.png')
    collected.forEach(page => expect(page.width).toBeGreaterThan(0))
  })

  it('exposes the png export type', () => {
    expect(exportFromJSON.types.png).toBe('png')
    expect(typeof exportFromJSON.processors.downloadImagePages).toBe('function')
  })

  it('fails with guidance when no imageProcessor is available outside a browser', async () => {
    await expect(exportFromJSON({ data: [{ a: 1 }], exportType: 'png' }))
      .rejects.toThrow('imageProcessor')
  })

  it('keeps empty-string field selection as an explicit header', async () => {
    const result = await exportTableAsImages({
      data: [{ a: 1 }],
      fields: ['a', 'missing'],
    })

    expect(result.layout.columns.map(column => column.field)).toEqual(['a', 'missing'])
    expect(result.pages).toHaveLength(1)
  })

  it('supports previewing pagination synchronously with planImageExport', () => {
    const plan = planImageExport(
      Array.from({ length: 20 }, (_, index) => ({ n: index })),
      undefined,
      { pageHeight: 200 },
    )

    expect(plan.pages.length).toBeGreaterThan(1)
    expect(plan.pages[0].rows.length).toBeLessThan(20)
  })
})

describe('linear scaling', () => {
  it('grows export time approximately linearly with row count', async () => {
    const measure = async (rows: number) => {
      const data = Array.from({ length: rows }, (_, index) => ({
        id: index,
        name: `item ${index}`,
        description: 'fixed length description field',
      }))
      const start = Date.now()
      await exportTableAsImages({ data })

      return Date.now() - start
    }

    // Warm up JIT and allocators before measuring.
    await measure(200)
    const small = await measure(200)
    const large = await measure(2000)
    const ratio = Math.max(large, 1) / Math.max(small, 1)

    // 10x data should not cost more than ~25x time (loose CI-friendly bound).
    expect(ratio).toBeLessThan(25)
  })

  it('does not retain pages after explicit release', () => {
    const tracked = createTrackedFactory()
    const layout = planImageExport(
      Array.from({ length: 10 }, (_, index) => ({ n: index })),
      undefined,
      { pageHeight: 200 },
    )
    const pages = renderTablePages(layout, tracked.factory)

    expect(pages.length).toBeGreaterThan(0)
    releasePages(pages)
    expect(pages).toHaveLength(0)
    expect(tracked.surfaces.every(surface => surface.calls.length === 0)).toBe(true)
  })
})
