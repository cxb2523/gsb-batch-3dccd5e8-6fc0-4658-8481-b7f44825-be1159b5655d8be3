<h1 align="center">Export From JSON</h1>

<div align="center">

Export to plain text, css, html, json, csv, tsv, xls, xml files and paginated png images from JSON.

[![Known Vulnerabilities](https://snyk.io/test/github/zheeeng/export-from-json/badge.svg)](https://snyk.io/test/github/zheeeng/export-from-json)
[![Maintainability](https://api.codeclimate.com/v1/badges/2fbc35f65ba61bc190e1/maintainability)](https://codeclimate.com/github/zheeeng/export-from-json/maintainability)
[![language](https://img.shields.io/badge/%3C%2F%3E-TypeScript-blue.svg)](http://typescriptlang.org/)
[![license](https://img.shields.io/github/license/mashape/apistatus.svg)](https://github.com/zheeeng/export-from-json/blob/main/LICENSE)
[![Build Status](https://travis-ci.org/zheeeng/export-from-json.svg?branch=main)](https://travis-ci.org/zheeeng/export-from-json)
[![npm version](https://img.shields.io/npm/v/export-from-json.svg)](https://www.npmjs.com/package/export-from-json)
[![npm bundle size (minified + gzip)](https://img.shields.io/bundlephobia/minzip/export-from-json.svg)](https://unpkg.com/export-from-json/dist/umd/index.min.js)
[![NPM](https://nodei.co/npm/export-from-json.png?downloads=true&downloadRank=true&stars=true)](https://nodei.co/npm/export-from-json/)

</div>

## Installation

```sh
yarn add export-from-json
```

or

```sh
npm i --save export-from-json
```

or

```sh
pnpm i --save export-from-json
```

## Usage

`exportFromJSON` supports CommonJS, EcmaScript Module, UMD importing.

`exportFromJSON` receives the option as the [Types Chapter](#types) demonstrated, and it uses a [front-end downloader](https://github.com/zheeeng/export-from-json/blob/main/src/processors.ts) as the default processor. In browser environment, there is a **content size limitation** on the default processor, consider using the [server side solution](#in-nodejs-server).

### In module system

```javascript
import exportFromJSON from 'export-from-json'

const data = [{ foo: 'foo'}, { bar: 'bar' }]
const fileName = 'download'
const exportType =  exportFromJSON.types.csv

exportFromJSON({ data, fileName, exportType })
```

### In browser

Check the [codepen example](https://codepen.io/zheeeng/pen/PQxBKr)

```javascript
<script src="https://unpkg.com/export-from-json/dist/umd/index.min.js"></script>
<script>
    const data = [{ foo: 'foo'}, { bar: 'bar' }]
    const fileName = 'download'
    const exportType = 'csv'

    window.exportFromJSON({ data, fileName, exportType })
</script>
```

### In Node.js server

`exportFromJSON` returns what the option `processor` returns, we can use it on server side for providing a converting/downloading service:

```javascript
const http = require('http')
const exportFromJSON = require('export-from-json')

http.createServer(function (request, response){
    // exportFromJSON actually supports passing JSON as the data option. It's very common that reading it from http request directly.
    const data = '[{"foo":"foo"},{"bar":"bar"}]'
    const fileName = 'download'
    const exportType = 'txt'

    const result = exportFromJSON({
        data,
        fileName,
        exportType,
        processor (content, type, fileName) {
            switch (type) {
                case 'txt':
                    response.setHeader('Content-Type', 'text/plain')
                    break
                case 'css':
                    response.setHeader('Content-Type', 'text/css')
                    break
                case 'html':
                    response.setHeader('Content-Type', 'text/html')
                    break
                case 'json':
                    response.setHeader('Content-Type', 'text/plain')
                    break
                case 'csv':
                    response.setHeader('Content-Type', 'text/csv')
                    break
                case 'tsv':
                    response.setHeader('Content-Type', 'text/tab-separated-values')
                    break
                case 'xls':
                    response.setHeader('Content-Type', 'application/vnd.ms-excel')
                    break
            }
            response.setHeader('Content-disposition', 'attachment;filename=' + fileName)
            return content
        }
    })

    response.write(result)
    response.end()
}).listen(8080, '127.0.0.1')
```

## Types

**Note:** `JSON` refers to a parsable JSON string or a serializable JavaScript object.
For `json`, `csv`, `tsv`, `xls`, and `xml` exports, string input is parsed as JSON. For `txt`, `css`, and `html`
exports, string input is exported as-is.

For `csv`, `tsv`, and `xls` exports, parsed input must be an array of plain objects (each row must be a non-null,
non-array object). Primitives, `null` values, arrays, and class instances in row positions are rejected.

TSV exports always use a tab delimiter, the `.tsv` extension, and the `text/tab-separated-values` media type.
For compatibility with common spreadsheet tools, fields containing tabs are encoded with the same double-quote
extension used by the CSV encoder. Strict IANA TSV consumers may reject embedded tabs even when quoted.

The legacy `xls` export contains an HTML table that spreadsheet applications can open; it is not a binary BIFF
workbook or an XLSX archive. Consumers that require a native workbook format should convert the exported table
with a dedicated spreadsheet library.

XML exports do not include a `DOCTYPE`. When a source field name must be normalized into a valid XML element
name, the original key is preserved in an escaped `name` attribute. Circular references are rejected with the
path at which the cycle was found.

| Option name | Required | Type | Description
| ----------- | -------- | ---- | ----
| data        | true     | `Array<JSON>`, `JSON` or `string` | If the exportType is 'json', data can be any JSON value. If the exportType is 'csv', 'tsv', or 'xls', data can only be an array of parsable JSON. If the exportType is 'txt', 'css', or 'html', the data must be a string type.
| fileName    | false    | string | filename without extension, default to `'download'`
| extension    | false    | string | filename extension, by default it takes the exportType
| fileNameFormatter    | false    | `(name: string) => string` | Filename formatter. By default, every run of whitespace is replaced with `_`.
| fields      | false    | `string[]` or field name mapper type `Record<string, string>` | Select and optionally rename fields. Declaration order determines output column order; every selected column is retained even when all values are missing. Output field names must be unique.
| exportType  | false    | Enum ExportType | 'txt'(default), 'css', 'html', 'json', 'csv', 'tsv', 'xls', 'xml', 'png'
| processor   | false    | `(content: string, type: ExportType, fileName: string) => any` | default to a front-end downloader
| withBOM     | false    | boolean | Add BOM(byte order mark) metadata to CSV or TSV files. BOM is expected by `Excel` when reading UTF-8 files. It defaults to `false`.
| beforeTableEncode     | false    | `(entries: TableEntries) => TableEntries` | Alter columns before encoding CSV, TSV, or XLS data. Field names must be unique and every string-value column must retain the original row count.
| delimiter   | false    | `',' \| ';'` | Specify the CSV delimiter. It defaults to `,` and does not override TSV's fixed tab delimiter.
| escapeFormulae   | false    | boolean | Prefix formula-like CSV or TSV cell values with a single quote to reduce spreadsheet formula injection risk. Field names are not modified. It defaults to `false`.
| imageLayout   | false    | `ImageLayoutOptions` | Column, font and pagination tuning for `png` exports (page size, margins, paddings, min/max column width, font size). |
| imageTheme   | false    | `Partial<RenderTheme>` | Colors for `png` exports (background, border, header, body text). |
| imageProcessor   | false    | `(page: ImagePageResult, pageCount: number) => any` | Receives each rendered PNG page. Defaults to triggering browser downloads; in Node use this callback to collect the encoded bytes. |

### PNG image export

`png` export renders the table into one or more PNG images. The engine is fully
self-contained (an embedded bitmap font and a dependency-free PNG encoder), so
it runs both in the browser and in Node without native modules.

* **Adaptive, aligned columns.** Each column width is derived only from that
  column's own header and cell content. Long values wrap onto multiple lines
  instead of stretching the image past the canvas, and short columns stay
  compact. When the natural table is wider than the page, columns shrink
  proportionally down to their minimum width.
* **Automatic pagination.** Rows are packed greedily into pages by row height
  and page height, and every page repeats the full header. A row taller than
  the available area gets its own page, so no row is ever clipped or dropped.
* **Deterministic output.** Identical input always produces the same page
  count, pixel dimensions and byte content. Column widths depend only on
  column content and pagination only on row and page heights.
* **Isolated, leak-free runs.** Every export allocates its own surfaces and
  releases them in a `finally` block, so overlapping exports never overwrite
  each other and image resources do not accumulate across calls.
* **Edge cases.** Empty data renders a header-only image, single-row tables
  render one page, and oversized cells, newlines, tabs, emoji and CJK text all
  produce defined, non-blank output rather than errors.

In the browser, omit `imageProcessor` to download one file per page
(`report.png`, `report_1.png`, `report_2.png`, …). In Node, collect the pages
through the callback or call `exportTableAsImages` directly:

```javascript
// Node: collect encoded pages
const { exportTableAsImages } = require('export-from-json')

const result = await exportTableAsImages({
  data,                                  // array of plain objects, or a JSON string
  fields: ['name', 'author'],           // optional field selection / aliases
  fileName: 'books',
  layout: { pageWidth: 1240, pageHeight: 1754, maxColumnWidth: 420 },
})

result.pages.forEach(page => {
  // page.bytes is a Uint8Array PNG; page.width/page.height are its pixels
  require('fs').writeFileSync(page.fileName, page.bytes)
})
```

`planImageExport(data, fields, layoutOptions)` returns the pagination plan
synchronously (column widths and per-page row ranges) without rasterizing,
which is useful for previews. Use `imageLayout` and `imageTheme` on the main
`exportFromJSON` call when exporting through that entry point:

```javascript
await exportFromJSON({
  data,
  exportType: 'png',
  fileName: 'books',
  imageLayout: { pageHeight: 1200 },
  imageProcessor: (page, pageCount) => handle(page.bytes),
})
```

### Tips

* TypeScript consumers can import `ExportType`, `IOption`, `TableRow`, `TableEntry`, and `TableEntries`
  directly from the package. PNG consumers can additionally import `ImageLayoutOptions`,
  `RenderTheme`, `ImagePageResult`, `TableLayout`, `exportTableAsImages`, and `planImageExport`.

* CSV and TSV exports render rows directly by default to reduce intermediate memory. Supplying
  `beforeTableEncode` uses the column-oriented transform path because the callback operates on complete columns.

* You can reference these exported types through a mounted static field `types`, e.g.

```js
exportFromJSON({ data: jsonData, fileName: 'data', exportType: exportFromJSON.types.csv })
```

* You can transform the data before exporting by `beforeTableEncode`, e.g.

```js
exportFromJSON({
    data: jsonData,
    fileName: 'data',
    exportType: exportFromJSON.types.csv,
    beforeTableEncode: rows => rows.sort((p, c) => p.fieldName.localeCompare(c.fieldName)),
})
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development, verification, and release instructions.
