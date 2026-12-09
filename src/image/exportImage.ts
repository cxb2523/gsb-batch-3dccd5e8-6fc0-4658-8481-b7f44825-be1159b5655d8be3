/**
 * Image export orchestration.
 *
 * The pipeline is deliberately stateless: every call derives its own layout,
 * surfaces and encoded bytes from its arguments. Repeated or overlapping
 * exports of the same batch therefore cannot overwrite each other's results or
 * inherit stale column widths / pagination, and every allocated surface is
 * released in a `finally` block whether the export resolves or rejects.
 */

import { isTableDataLike } from './guards.js'
import {
  layoutEmptyTable,
  layoutTable,
  normalizeTable,
} from './layout.js'
import type { ImageLayoutOptions, TableLayout } from './layout.js'
import {
  DEFAULT_THEME,
  releasePages,
  renderTablePages,
} from './renderer.js'
import type { RenderTheme, RenderedPage, SurfaceFactory } from './renderer.js'
import { createPNGSurface, type RasterSurface } from './surface.js'
import type { TableRow } from '../types.js'

export type { ImageLayoutOptions, TableLayout }
export type { RenderTheme, SurfaceFactory, RenderedPage }

export interface ExportImageOptions {
  data: object | string
  fields?: string[] | Record<string, string>
  fileName?: string
  layout?: ImageLayoutOptions
  theme?: Partial<RenderTheme>
  /** Override the raster backend (defaults to the built-in PNG surface). */
  surfaceFactory?: SurfaceFactory
  /** Receive each encoded page; invoked once per page in order. */
  onPage?: (page: ImagePageResult) => void
}

export interface ImagePageResult {
  pageIndex: number
  pageCount: number
  width: number
  height: number
  bytes: Uint8Array
  fileName: string
}

export interface ImageExportResult {
  pages: ImagePageResult[]
  layout: TableLayout
}

const pngSurfaceFactory: SurfaceFactory = (width, height, background) =>
  createPNGSurface(width, height, background) as RasterSurface

function resolveFields (
  fields: string[] | Record<string, string> | undefined,
): string[] | undefined {
  if (!fields) return undefined

  return Array.isArray(fields)
    ? fields.slice()
    : Object.keys(fields)
}

function projectRows (
  rows: TableRow[],
  fields: string[] | Record<string, string> | undefined,
): TableRow[] {
  if (!fields) return rows

  const mappings: Array<[string, string]> = Array.isArray(fields)
    ? fields.map(field => [field, field] as [string, string])
    : Object.keys(fields).map(source => [source, fields[source]] as [string, string])

  const targetNames: { [name: string]: true } = Object.create(null)

  for (let index = 0; index < mappings.length; index += 1) {
    const target = mappings[index][1]

    if (targetNames[target]) throw new Error('Field aliases must be unique')
    targetNames[target] = true
  }

  return rows.map(row => {
    const projected: TableRow = {}

    for (let index = 0; index < mappings.length; index += 1) {
      const [source, target] = mappings[index]

      projected[target] = Object.prototype.hasOwnProperty.call(row, source)
        ? row[source]
        : ''
    }

    return projected
  })
}

function parseData (data: object | string): TableRow[] {
  const parsed = typeof data === 'string' ? JSON.parse(data) : data

  if (!Array.isArray(parsed)) {
    throw new Error('Invalid export data. Please provide an array of objects')
  }

  if (!isTableDataLike(parsed)) {
    throw new Error('Invalid export data. Please provide an array of objects')
  }

  return parsed as TableRow[]
}

function buildLayout (
  rows: TableRow[],
  explicitFields: string[] | undefined,
  options: ImageLayoutOptions,
): TableLayout {
  if (!rows.length) {
    return layoutEmptyTable(explicitFields ?? [], options)
  }

  const normalized = normalizeTable(rows)

  if (!normalized.fields.length) {
    return layoutEmptyTable([], options)
  }

  return layoutTable(rows, options)
}

function pageFileName (baseName: string, pageIndex: number, pageCount: number): string {
  const suffix = pageCount > 1 ? `_${pageIndex + 1}` : ''

  return `${baseName}${suffix}.png`
}

/**
 * Export structured data to one or more PNG pages.
 *
 * The returned promise resolves with every page's encoded bytes; all temporary
 * surfaces are disposed before resolution (and on failure), so repeated calls
 * never accumulate image resources.
 */
export async function exportTableAsImages (
  options: ExportImageOptions,
): Promise<ImageExportResult> {
  const fileName = options.fileName ?? 'download'
  const theme: RenderTheme = { ...DEFAULT_THEME, ...(options.theme ?? {}) }
  const surfaceFactory = options.surfaceFactory ?? pngSurfaceFactory
  const rows = parseData(options.data)
  const projected = projectRows(rows, options.fields)
  const explicitFields = resolveFields(options.fields)
  const layout = buildLayout(projected, explicitFields, options.layout ?? {})

  let rendered: RenderedPage[] = []

  try {
    rendered = renderTablePages(layout, surfaceFactory, theme)
    const pageCount = rendered.length
    const pages: ImagePageResult[] = []

    for (let index = 0; index < rendered.length; index += 1) {
      const renderedPage = rendered[index]
      const surface = renderedPage.surface
      const encode = (surface as RasterSurface & { encode?: () => Uint8Array }).encode

      if (typeof encode !== 'function') {
        throw new Error('The configured image surface does not provide an encode() method')
      }

      const bytes = encode.call(surface)
      const result: ImagePageResult = {
        pageIndex: renderedPage.pageIndex,
        pageCount,
        width: renderedPage.width,
        height: renderedPage.height,
        bytes,
        fileName: pageFileName(fileName, renderedPage.pageIndex, pageCount),
      }

      pages.push(result)
      if (options.onPage) options.onPage(result)
    }

    return { pages, layout }
  } finally {
    releasePages(rendered)
  }
}

/** Synchronous layout helper, useful for previewing pagination without rasterizing. */
export function planImageExport (
  data: object | string,
  fields?: string[] | Record<string, string>,
  layoutOptions: ImageLayoutOptions = {},
): TableLayout {
  const rows = parseData(data)
  const projected = projectRows(rows, fields)
  const explicitFields = resolveFields(fields)

  return buildLayout(projected, explicitFields, layoutOptions)
}
