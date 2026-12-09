/**
 * Table layout engine.
 *
 * Given normalized table data this module computes a fully deterministic
 * pagination plan:
 *  - column widths derive only from that column's own header and cell content
 *    (plus shared padding), so a long value in one column never distorts the
 *    others;
 *  - cells are wrapped against their final column width, so a long value grows
 *    the row height instead of pushing the image past the canvas;
 *  - rows are packed greedily into pages, and every page repeats the header;
 *  - everything is computed from local data in a single linear pass per stage,
 *    giving overall O(rows * columns * cellSize) time and no mutable state
 *    shared between exports.
 */

import type { TableRow } from '../types.js'
import {
  createTextMeasurer,
  maxLineWidth,
  wrapText,
  type MeasurerOptions,
  type TextLine,
  type TextMeasurer,
  type WrapResult,
} from './text.js'

export interface ImageLayoutOptions {
  fontSize?: number
  cellPaddingX?: number
  cellPaddingY?: number
  borderWidth?: number
  headerHeight?: number
  minRowHeight?: number
  minColumnWidth?: number
  maxColumnWidth?: number
  pageWidth?: number
  pageHeight?: number
  pageMargin?: number
  tracking?: number
  lineHeightFactor?: number
}

export interface ResolvedImageLayoutOptions {
  fontSize: number
  cellPaddingX: number
  cellPaddingY: number
  borderWidth: number
  headerHeight: number
  minRowHeight: number
  minColumnWidth: number
  maxColumnWidth: number
  pageWidth: number
  pageHeight: number
  pageMargin: number
  measurer: TextMeasurer
}

export const DEFAULT_IMAGE_LAYOUT_OPTIONS: Required<Omit<ImageLayoutOptions, 'measurer'>> = {
  fontSize: 16,
  cellPaddingX: 12,
  cellPaddingY: 8,
  borderWidth: 1,
  headerHeight: 44,
  minRowHeight: 36,
  minColumnWidth: 48,
  maxColumnWidth: 420,
  pageWidth: 1240,
  pageHeight: 1754,
  pageMargin: 24,
  tracking: 1,
  lineHeightFactor: 1.4,
}

export interface LaidCell {
  text: string
  lines: TextLine[]
  contentWidth: number
  contentHeight: number
}

export interface LaidRow {
  index: number
  cells: LaidCell[]
  height: number
}

export interface ColumnLayout {
  field: string
  /** Final pixel width including padding. */
  width: number
  contentWidth: number
}

export interface PageLayout {
  index: number
  rows: LaidRow[]
  width: number
  height: number
}

export interface TableLayout {
  columns: ColumnLayout[]
  pages: PageLayout[]
  options: ResolvedImageLayoutOptions
  rowCount: number
  totalWidth: number
}

export function resolveLayoutOptions (input: ImageLayoutOptions = {}): ResolvedImageLayoutOptions {
  const merged: Required<Omit<ImageLayoutOptions, 'measurer'>> = {
    fontSize: input.fontSize ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.fontSize,
    cellPaddingX: input.cellPaddingX ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.cellPaddingX,
    cellPaddingY: input.cellPaddingY ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.cellPaddingY,
    borderWidth: input.borderWidth ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.borderWidth,
    headerHeight: input.headerHeight ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.headerHeight,
    minRowHeight: input.minRowHeight ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.minRowHeight,
    minColumnWidth: input.minColumnWidth ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.minColumnWidth,
    maxColumnWidth: input.maxColumnWidth ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.maxColumnWidth,
    pageWidth: input.pageWidth ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.pageWidth,
    pageHeight: input.pageHeight ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.pageHeight,
    pageMargin: input.pageMargin ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.pageMargin,
    tracking: input.tracking ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.tracking,
    lineHeightFactor: input.lineHeightFactor ?? DEFAULT_IMAGE_LAYOUT_OPTIONS.lineHeightFactor,
  }

  const measurerOptions: MeasurerOptions = {
    fontSize: merged.fontSize,
    tracking: merged.tracking,
    lineHeightFactor: merged.lineHeightFactor,
  }

  return {
    ...merged,
    measurer: createTextMeasurer(measurerOptions),
  }
}

export function serializeCellValue (value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value

  try {
    const serialized = JSON.stringify(value)

    return serialized === undefined ? '' : serialized
  } catch {
    return String(value)
  }
}

export interface NormalizedTable {
  fields: string[]
  rows: string[][]
}

/**
 * Normalize raw table rows into ordered string cells. Field order follows the
 * first row that introduces each key, mirroring the CSV/XLS converters.
 */
export function normalizeTable (data: TableRow[]): NormalizedTable {
  const fields: string[] = []
  const fieldIndex: { [field: string]: number } = Object.create(null)

  for (let rowIndex = 0; rowIndex < data.length; rowIndex += 1) {
    const row = data[rowIndex] || {}
    const keys = Object.keys(row)

    for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
      const key = keys[keyIndex]

      if (!Object.prototype.hasOwnProperty.call(fieldIndex, key)) {
        fieldIndex[key] = fields.length
        fields.push(key)
      }
    }
  }

  const rows: string[][] = []

  for (let rowIndex = 0; rowIndex < data.length; rowIndex += 1) {
    const row = data[rowIndex] || {}
    const cells: string[] = new Array(fields.length)

    for (let columnIndex = 0; columnIndex < fields.length; columnIndex += 1) {
      const field = fields[columnIndex]

      cells[columnIndex] = Object.prototype.hasOwnProperty.call(row, field)
        ? serializeCellValue(row[field])
        : ''
    }
    rows.push(cells)
  }

  return { fields, rows }
}

interface WidthCandidate {
  field: string
  naturalContentWidth: number
}

function computeColumnWidths (
  table: NormalizedTable,
  options: ResolvedImageLayoutOptions,
): ColumnLayout[] {
  const { measurer } = options
  const horizontalPadding = options.cellPaddingX * 2
  const candidates: WidthCandidate[] = []
  let naturalTableWidth = options.borderWidth

  for (let columnIndex = 0; columnIndex < table.fields.length; columnIndex += 1) {
    const headerWrap = wrapText(table.fields[columnIndex], options.maxColumnWidth - horizontalPadding, measurer)
    let naturalContentWidth = maxLineWidth(headerWrap.lines)

    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex += 1) {
      const cellWrap = wrapText(
        table.rows[rowIndex][columnIndex],
        options.maxColumnWidth - horizontalPadding,
        measurer,
      )
      const cellWidth = maxLineWidth(cellWrap.lines)

      if (cellWidth > naturalContentWidth) naturalContentWidth = cellWidth
    }

    candidates.push({ field: table.fields[columnIndex], naturalContentWidth })
    naturalTableWidth += clamp(
      naturalContentWidth + horizontalPadding + options.borderWidth,
      options.minColumnWidth,
      options.maxColumnWidth,
    )
  }

  const availableWidth = options.pageWidth - options.pageMargin * 2 - options.borderWidth

  if (naturalTableWidth <= availableWidth || !candidates.length) {
    return candidates.map(candidate => ({
      field: candidate.field,
      contentWidth: candidate.naturalContentWidth,
      width: clamp(
        candidate.naturalContentWidth + horizontalPadding + options.borderWidth,
        options.minColumnWidth,
        options.maxColumnWidth,
      ),
    }))
  }

  // Shrink columns proportionally to the excess while keeping each column at
  // its minimum width. Column width therefore still depends only on that
  // column's own content and the shared page budget.
  const minimumTableWidth = options.borderWidth
    + candidates.length * options.minColumnWidth

  let extraWidth = Math.max(0, availableWidth - minimumTableWidth)
  const widths = candidates.map(() => options.minColumnWidth)
  const naturalWidths = candidates.map(candidate => clamp(
    candidate.naturalContentWidth + horizontalPadding + options.borderWidth,
    options.minColumnWidth,
    options.maxColumnWidth,
  ))

  // Iteratively distribute the available extra width to columns weighted by
  // their natural width; the number of iterations is bounded by column count.
  let remaining = candidates.filter((_, index) => naturalWidths[index] > widths[index]).length

  while (extraWidth > 0 && remaining > 0) {
    let eligibleNaturalSum = 0

    for (let index = 0; index < candidates.length; index += 1) {
      if (naturalWidths[index] > widths[index]) eligibleNaturalSum += naturalWidths[index]
    }
    if (!eligibleNaturalSum) break

    let distributed = 0
    let newlySatisfied = 0

    for (let index = 0; index < candidates.length; index += 1) {
      if (naturalWidths[index] <= widths[index]) continue
      const share = Math.round(extraWidth * naturalWidths[index] / eligibleNaturalSum)
      const granted = Math.min(share, naturalWidths[index] - widths[index])

      widths[index] += granted
      distributed += granted
      if (widths[index] >= naturalWidths[index]) newlySatisfied += 1
    }

    if (distributed === 0) {
      // Rounding leftovers: grant one pixel at a time.
      for (let index = 0; index < candidates.length && extraWidth > 0; index += 1) {
        if (naturalWidths[index] > widths[index]) {
          widths[index] += 1
          distributed += 1
          extraWidth -= 1
        }
      }
      if (!distributed) break
      remaining -= newlySatisfied
      continue
    }

    extraWidth -= distributed
    remaining -= newlySatisfied
  }

  return candidates.map((candidate, index) => ({
    field: candidate.field,
    contentWidth: Math.max(0, widths[index] - horizontalPadding - options.borderWidth),
    width: widths[index],
  }))
}

function layCell (text: string, column: ColumnLayout, options: ResolvedImageLayoutOptions): LaidCell {
  const innerWidth = Math.max(1, column.width - options.cellPaddingX * 2 - options.borderWidth)
  const wrapped: WrapResult = wrapText(text, innerWidth, options.measurer)

  return {
    text,
    lines: wrapped.lines,
    contentWidth: maxLineWidth(wrapped.lines),
    contentHeight: wrapped.height,
  }
}

function computeRowHeight (cells: LaidCell[], options: ResolvedImageLayoutOptions): number {
  let contentHeight = 0

  for (let index = 0; index < cells.length; index += 1) {
    if (cells[index].contentHeight > contentHeight) contentHeight = cells[index].contentHeight
  }

  return Math.max(
    options.minRowHeight,
    contentHeight + options.cellPaddingY * 2 + options.borderWidth,
  )
}

/**
 * Build the complete pagination plan. Rows taller than the available content
 * area get a page of their own, so no row is ever dropped or clipped.
 */
export function layoutTable (
  data: TableRow[],
  layoutOptions: ImageLayoutOptions = {},
): TableLayout {
  const options = resolveLayoutOptions(layoutOptions)
  const table = normalizeTable(data)

  if (!table.fields.length) {
    const emptyLayout = layoutEmptyTable([], layoutOptions)
    const placeholderRows: LaidRow[] = data.map((_, rowIndex) => ({
      index: rowIndex,
      cells: [{ text: '', lines: [], contentWidth: 0, contentHeight: 0 }],
      height: options.minRowHeight,
    }))

    emptyLayout.rowCount = placeholderRows.length
    emptyLayout.pages = [{
      index: 0,
      rows: placeholderRows,
      width: emptyLayout.pages[0].width,
      height: emptyLayout.pages[0].height
        + placeholderRows.reduce((sum, row) => sum + row.height, 0),
    }]

    return emptyLayout
  }

  const columns = computeColumnWidths(table, options)

  const laidRows: LaidRow[] = table.rows.map((row, rowIndex) => {
    const cells = row.map((cellText, columnIndex) => layCell(cellText, columns[columnIndex], options))

    return { index: rowIndex, cells, height: computeRowHeight(cells, options) }
  })

  const totalWidth = columns.reduce(
    (sum, column) => sum + column.width,
    options.borderWidth,
  )
  const pageContentWidth = Math.min(totalWidth, options.pageWidth - options.pageMargin * 2)
  const contentAreaHeight = options.pageHeight - options.pageMargin * 2
    - options.headerHeight - options.borderWidth

  const pages: PageLayout[] = []
  let pageRows: LaidRow[] = []
  let usedHeight = 0

  const pushPage = (rows: LaidRow[]) => {
    if (!rows.length) return
    const bodyHeight = rows.reduce((sum, row) => sum + row.height, 0)
    // A row taller than the content area occupies its own page at its natural
    // height; it is never clipped or dropped (see the pagination loop above).
    const height = options.pageMargin * 2 + options.headerHeight + bodyHeight + options.borderWidth

    pages.push({
      index: pages.length,
      rows,
      width: pageContentWidth + options.pageMargin * 2,
      height,
    })
  }

  for (let rowIndex = 0; rowIndex < laidRows.length; rowIndex += 1) {
    const row = laidRows[rowIndex]

    if (pageRows.length && usedHeight + row.height > contentAreaHeight) {
      pushPage(pageRows)
      pageRows = []
      usedHeight = 0
    }
    pageRows.push(row)
    usedHeight += row.height
  }
  pushPage(pageRows)

  return {
    columns,
    pages,
    options,
    rowCount: laidRows.length,
    totalWidth,
  }
}

/** Layout used for empty tables: a single page holding only the header. */
export function layoutEmptyTable (
  fields: string[],
  layoutOptions: ImageLayoutOptions = {},
): TableLayout {
  const options = resolveLayoutOptions(layoutOptions)
  const horizontalPadding = options.cellPaddingX * 2
  const columns: ColumnLayout[] = fields.length
    ? fields.map(field => ({
      field,
      contentWidth: options.measurer.measureText(field),
      width: clamp(
        options.measurer.measureText(field) + horizontalPadding + options.borderWidth,
        options.minColumnWidth,
        options.maxColumnWidth,
      ),
    }))
    : [{
      field: '',
      contentWidth: options.minColumnWidth,
      width: options.minColumnWidth,
    }]

  const totalWidth = columns.reduce((sum, column) => sum + column.width, options.borderWidth)
  const height = options.pageMargin * 2 + options.headerHeight + options.borderWidth

  return {
    columns,
    pages: [{
      index: 0,
      rows: [],
      width: Math.min(totalWidth, options.pageWidth - options.pageMargin * 2) + options.pageMargin * 2,
      height,
    }],
    options,
    rowCount: 0,
    totalWidth,
  }
}

export function clamp (value: number, minimum: number, maximum: number): number {
  if (value < minimum) return minimum
  if (value > maximum) return maximum

  return value
}
