/**
 * Table renderer.
 *
 * Paints a {@link TableLayout} page by page onto {@link RasterSurface}
 * instances. Each page receives its own surface (so concurrent exports and
 * pages never share pixel buffers) and always starts with the full table
 * header. All coordinates come from the layout engine, which keeps every
 * column aligned across pages.
 */

import type { PageLayout, TableLayout } from './layout.js'
import type { RasterSurface } from './surface.js'
import { wrapText } from './text.js'

export interface RenderTheme {
  background: string
  border: string
  headerBackground: string
  headerText: string
  bodyText: string
  altRowBackground: string | null
}

export const DEFAULT_THEME: RenderTheme = {
  background: '#FFFFFF',
  border: '#D0D7DE',
  headerBackground: '#F6F8FA',
  headerText: '#1F2328',
  bodyText: '#1F2328',
  altRowBackground: null,
}

export type SurfaceFactory = (width: number, height: number, background: string) => RasterSurface

export interface RenderedPage {
  pageIndex: number
  width: number
  height: number
  surface: RasterSurface
}

function drawTable (
  surface: RasterSurface,
  layout: TableLayout,
  page: PageLayout,
  theme: RenderTheme,
): void {
  const options = layout.options
  const originX = options.pageMargin
  const originY = options.pageMargin
  const tableWidth = page.width - options.pageMargin * 2
  const border = options.borderWidth

  // Outer border.
  surface.fillRect(originX, originY, tableWidth, page.height - options.pageMargin * 2, theme.border)

  // Header band.
  surface.fillRect(
    originX + border,
    originY + border,
    tableWidth - border * 2,
    options.headerHeight - border,
    theme.headerBackground,
  )

  // Column separators + header labels.
  let columnX = originX
  const headerTop = originY + border

  for (let columnIndex = 0; columnIndex < layout.columns.length; columnIndex += 1) {
    const column = layout.columns[columnIndex]

    if (columnIndex > 0) {
      surface.fillRect(columnX, originY, border, page.height - options.pageMargin * 2, theme.border)
    }

    const innerWidth = Math.max(1, column.width - options.cellPaddingX * 2 - border)
    const headerLines = wrapText(column.field, innerWidth, options.measurer).lines
    const headerBlockHeight = headerLines.length * options.measurer.lineHeight
    const textX = columnX + options.cellPaddingX
    const textY = headerTop + Math.max(
      options.cellPaddingY,
      Math.round((options.headerHeight - headerBlockHeight) / 2),
    )

    for (let lineIndex = 0; lineIndex < headerLines.length; lineIndex += 1) {
      surface.drawText(
        headerLines[lineIndex].text,
        textX,
        textY + lineIndex * options.measurer.lineHeight,
        theme.headerText,
        options.fontSize,
      )
    }
    columnX += column.width
  }

  // Body rows.
  let rowY = originY + options.headerHeight

  for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex += 1) {
    const row = page.rows[rowIndex]

    if (theme.altRowBackground && rowIndex % 2 === 1) {
      surface.fillRect(
        originX + border,
        rowY + border,
        tableWidth - border * 2,
        row.height - border,
        theme.altRowBackground,
      )
    }

    // Horizontal separator above each row.
    surface.fillRect(originX, rowY, tableWidth, border, theme.border)

    let cellX = originX

    for (let columnIndex = 0; columnIndex < row.cells.length; columnIndex += 1) {
      const cell = row.cells[columnIndex]
      const textX = cellX + options.cellPaddingX
      const firstLineY = rowY + options.cellPaddingY

      for (let lineIndex = 0; lineIndex < cell.lines.length; lineIndex += 1) {
        surface.drawText(
          cell.lines[lineIndex].text,
          textX,
          firstLineY + lineIndex * options.measurer.lineHeight,
          theme.bodyText,
          options.fontSize,
        )
      }
      cellX += layout.columns[columnIndex].width
    }
    rowY += row.height
  }
}

/**
 * Render every page of the layout with the given surface factory. The caller
 * owns the returned surfaces and must dispose them (see {@link releasePages}).
 */
export function renderTablePages (
  layout: TableLayout,
  createSurface: SurfaceFactory,
  theme: RenderTheme = DEFAULT_THEME,
): RenderedPage[] {
  const rendered: RenderedPage[] = []

  try {
    for (let pageIndex = 0; pageIndex < layout.pages.length; pageIndex += 1) {
      const page = layout.pages[pageIndex]
      const surface = createSurface(page.width, page.height, theme.background)

      drawTable(surface, layout, page, theme)
      rendered.push({ pageIndex, width: page.width, height: page.height, surface })
    }
  } catch (error) {
    releasePages(rendered)
    throw error
  }

  return rendered
}

/** Release every surface and drop the references. */
export function releasePages (pages: RenderedPage[]): void {
  for (let index = 0; index < pages.length; index += 1) {
    pages[index].surface.dispose()
  }
  pages.length = 0
}
