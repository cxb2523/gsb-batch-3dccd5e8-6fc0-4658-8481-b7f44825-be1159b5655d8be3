import { assert, isArray, normalizeFileName } from './utils.js'
import { downloadFile, downloadImagePages } from './processors.js'
import { _prepareData, _createJSONData, createCSVData, createXLSData, createXMLData, _createFieldsMapper } from './converters.js'
import { exportTableAsImages, type ImageLayoutOptions, type ImagePageResult, type RenderTheme } from './image/exportImage.js'
import { exportTypes, ExportType, TableEntries, TableRow } from './types.js'
export interface IOption<R = void> {
  data: object | string
  fileName?: string
  extension?: string
  fileNameFormatter?: (name: string) => string
  fields?: string[] | Record<string, string>
  exportType?: ExportType
  replacer?: ((key: string, value: any) => any) | Array<number | string> | null
  space?: string | number
  processor?: (content: string, type: ExportType, fileName: string) => R
  withBOM?: boolean
  beforeTableEncode?: (
    tableRow: TableEntries,
  ) => TableEntries
  delimiter?: ',' | ';'
  escapeFormulae?: boolean
  /** Column/pagination tuning for `png` exports. */
  imageLayout?: ImageLayoutOptions
  /** Color theme for `png` exports. */
  imageTheme?: Partial<RenderTheme>
  /**
   * Handles each rendered PNG page. Defaults to triggering browser downloads.
   * In Node return or collect the page bytes from this callback.
   */
  imageProcessor?: (page: ImagePageResult, pageCount: number) => R
}

function isTableData (data: unknown): data is TableRow[] {
  return isArray(data) && data.every(row => {
    if (row === null || typeof row !== 'object' || isArray(row)) return false
    const prototype = Object.getPrototypeOf(row)

    if (prototype === null) return true

    const constructor = Object.prototype.hasOwnProperty.call(prototype, 'constructor')
      ? prototype.constructor
      : null

    return typeof constructor === 'function'
      && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object)
  })
}

function exportFromJSON<R = void> ({
  data,
  fileName = 'download',
  extension,
  fileNameFormatter = name => name.replace(/\s+/g, '_'),
  fields,
  exportType = 'txt',
  replacer = null,
  space = 4,
  processor = downloadFile as never,
  withBOM = false,
  beforeTableEncode,
  delimiter = ',',
  escapeFormulae = false,
  imageLayout,
  imageTheme,
  imageProcessor,
}: IOption<R>): R | Promise<R | undefined> {
  const MESSAGE_IS_ARRAY_FAIL = 'Invalid export data. Please provide an array of objects'
  const MESSAGE_UNKNOWN_EXPORT_TYPE = `Can't export unknown data type ${exportType}.`
  if (typeof data === 'string' && (exportType === 'txt' || exportType === 'css' || exportType === 'html')) {
    return processor(data, exportType, normalizeFileName(fileName, extension ?? exportType, fileNameFormatter))
  }

  if (exportType === 'png') {
    const handlePage = imageProcessor as ((page: ImagePageResult, pageCount: number) => R) | undefined
    const collected: R[] = []

    return exportTableAsImages({
      data,
      fields,
      fileName: normalizeFileName(fileName, extension ?? 'png', fileNameFormatter).replace(/\.png$/, ''),
      layout: imageLayout,
      theme: imageTheme,
      onPage: page => {
        if (handlePage) collected.push(handlePage(page, page.pageCount))
      },
    }).then(result => {
      if (!handlePage) {
        if (typeof document === 'undefined') {
          throw new Error(
            'PNG export requires an imageProcessor outside the browser; pass an imageProcessor callback to receive the encoded pages.',
          )
        }
        downloadImagePages(result.pages)

        return undefined
      }

      return collected.length > 1 ? (collected as unknown as R) : collected[0]
    })
  }

  const fieldsMapper = _createFieldsMapper(fields)
  const preparedData = _prepareData(data)

  // Validate table structure before field mapping to prevent errors.
  if ((exportType === 'csv' || exportType === 'tsv' || exportType === 'xls') && fields) {
    assert(isTableData(preparedData), MESSAGE_IS_ARRAY_FAIL)
  }

  const safeData = fields
    ? fieldsMapper(preparedData as Record<string, unknown> | Array<Record<string, unknown>>)
    : preparedData

  switch (exportType) {
    case 'txt':
    case 'css':
    case 'html': {
      const JSONData = _createJSONData(safeData, replacer, space)

      return processor(JSONData, exportType, normalizeFileName(fileName, extension ?? exportType, fileNameFormatter))
    }
    case 'json': {
      const JSONData = _createJSONData(safeData, replacer, space)

      return processor(JSONData, exportType, normalizeFileName(fileName, extension ?? 'json', fileNameFormatter))
    }
    case 'csv':
    case 'tsv': {
      assert(isTableData(safeData), MESSAGE_IS_ARRAY_FAIL)
      const BOM = '\ufeff'
      const tableDelimiter = exportType === 'tsv' ? '\t' : delimiter
      const tableData = createCSVData(safeData, {
        beforeTableEncode,
        delimiter: tableDelimiter,
        escapeFormulae,
      })
      const content = withBOM ? BOM + tableData : tableData

      return processor(content, exportType, normalizeFileName(fileName, extension ?? exportType, fileNameFormatter))
    }
    case 'xls': {
      assert(isTableData(safeData), MESSAGE_IS_ARRAY_FAIL)
      const content = createXLSData(safeData, { beforeTableEncode })

      return processor(content, exportType, normalizeFileName(fileName, extension ?? 'xls', fileNameFormatter))
    }
    case 'xml': {
      const content = createXMLData(safeData)

      return processor(content, exportType, normalizeFileName(fileName, extension ?? 'xml', fileNameFormatter))
    }
    default:
      throw new Error(MESSAGE_UNKNOWN_EXPORT_TYPE)
  }
}

exportFromJSON.types = exportTypes

exportFromJSON.processors = { downloadFile, downloadImagePages }

export default exportFromJSON
