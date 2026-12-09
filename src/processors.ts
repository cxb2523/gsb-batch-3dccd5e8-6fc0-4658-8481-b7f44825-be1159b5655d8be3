import type { ExportType } from './types.js'
import type { ImagePageResult } from './image/exportImage.js'

const mimeTypes: { [Type in ExportType]: string } = {
  txt: 'text/plain',
  css: 'text/css',
  html: 'text/html',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xls: 'application/vnd.ms-excel',
  xml: 'application/xml',
  png: 'image/png',
}

export function generateDataURI (content: string, type: ExportType, byBlob: boolean): string {
  const blobType = `${mimeTypes[type]};charset=utf-8`

  if (byBlob) return URL.createObjectURL(new Blob([content], { type: blobType }))

  return `data:${blobType},` + encodeURIComponent(content)
}

export function downloadFile (content: string, type: ExportType, fileName: string = 'download', byBlob = true): void {
  const dataURI = generateDataURI(content, type, byBlob)

  const anchor = document.createElement('a')
  anchor.href = dataURI

  anchor.download = fileName
  anchor.setAttribute('style', 'visibility:hidden')

  document.body.appendChild(anchor)
  anchor.dispatchEvent(
    new MouseEvent('click', {
      bubbles: false,
      cancelable: false,
      view: window,
    }),
  )
  document.body.removeChild(anchor)

  if (byBlob) setTimeout(() => URL.revokeObjectURL(dataURI), 0)
}

/**
 * Browser downloader for paginated PNG exports. Each page gets its own object
 * URL which is always revoked (including on failure), so repeated exports do
 * not leak blob resources.
 */
export function downloadImagePages (pages: ImagePageResult[]): void {
  const objectURLs: string[] = []

  try {
    pages.forEach(page => {
      const objectURL = URL.createObjectURL(new Blob([page.bytes as BlobPart], { type: 'image/png' }))
      objectURLs.push(objectURL)

      const anchor = document.createElement('a')
      anchor.href = objectURL
      anchor.download = page.fileName
      anchor.setAttribute('style', 'visibility:hidden')
      document.body.appendChild(anchor)
      anchor.dispatchEvent(
        new MouseEvent('click', {
          bubbles: false,
          cancelable: false,
          view: window,
        }),
      )
      document.body.removeChild(anchor)
    })
  } finally {
    setTimeout(() => {
      objectURLs.forEach(url => URL.revokeObjectURL(url))
    }, 0)
  }
}
