/**
 * Raster surfaces.
 *
 * A surface is the only drawing abstraction the table renderer talks to. The
 * default {@link createPNGSurface} renders into a plain RGBA byte buffer and
 * encodes a PNG entirely in TypeScript, so image export works in Node without
 * native modules while the browser entry can swap in a canvas-backed surface.
 * Surfaces own their pixel buffers and must always be released through
 * `dispose()`; every export creates its own surfaces, so concurrent exports can
 * never share or overwrite each other's state.
 */

import { FONT_CODE_POINT_RANGE, getGlyph, GLYPH_HEIGHT, GLYPH_WIDTH } from './font.js'
import { forEachCodePoint, glyphBoxSize, glyphScale, isWideCodePoint } from './text.js'
import { encodePNG } from './png.js'

export interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

export interface RasterSurface {
  readonly width: number
  readonly height: number
  fillRect: (x: number, y: number, width: number, height: number, color: string) => void
  drawText: (text: string, x: number, y: number, color: string, fontSize: number) => void
  toBytes: () => Uint8Array
  dispose: () => void
}

const HEX_SHORT_PATTERN = /^#([0-9a-fA-F]{3})$/
const HEX_LONG_PATTERN = /^#([0-9a-fA-F]{6})$/
const RGB_PATTERN = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/

export function parseColor (color: string): RGBA {
  const trimmed = color.trim()
  const shortMatch = HEX_SHORT_PATTERN.exec(trimmed)

  if (shortMatch) {
    const digits = shortMatch[1]

    return {
      r: parseInt(digits.charAt(0) + digits.charAt(0), 16),
      g: parseInt(digits.charAt(1) + digits.charAt(1), 16),
      b: parseInt(digits.charAt(2) + digits.charAt(2), 16),
      a: 255,
    }
  }

  const longMatch = HEX_LONG_PATTERN.exec(trimmed)

  if (longMatch) {
    const digits = longMatch[1]

    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: 255,
    }
  }

  const rgbMatch = RGB_PATTERN.exec(trimmed)

  if (rgbMatch) {
    const alpha = rgbMatch[4] === undefined ? 1 : parseFloat(rgbMatch[4])

    return {
      r: clampByte(parseInt(rgbMatch[1], 10)),
      g: clampByte(parseInt(rgbMatch[2], 10)),
      b: clampByte(parseInt(rgbMatch[3], 10)),
      a: clampByte(Math.round(alpha * 255)),
    }
  }

  return { r: 0, g: 0, b: 0, a: 255 }
}

function clampByte (value: number): number {
  if (value < 0) return 0
  if (value > 255) return 255

  return value
}

/**
 * Deterministic placeholder glyph for code points outside the embedded font:
 * a box carrying a stable pattern derived from the code point. Two exports of
 * the same special character always produce identical pixels.
 */
function drawPlaceholder (
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  boxWidth: number,
  boxHeight: number,
  color: RGBA,
  codePoint: number,
): void {
  const outline = 1
  const right = Math.min(x + boxWidth, width) - 1
  const bottom = Math.min(y + boxHeight, height) - 1
  const drawPixel = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= width || py >= height) return
    const offset = (py * width + px) * 4
    pixels[offset] = color.r
    pixels[offset + 1] = color.g
    pixels[offset + 2] = color.b
    pixels[offset + 3] = color.a
  }

  for (let py = y; py <= bottom; py += 1) {
    for (let px = x; px <= right; px += 1) {
      const onBorder = px - x < outline || right - px < outline
        || py - y < outline || bottom - py < outline
      const pattern = ((px + codePoint) ^ (py + codePoint)) % 5 === 0

      if (onBorder || pattern && px > x && py > y && px < right && py < bottom) {
        drawPixel(px, py)
      }
    }
  }
}

function drawBitmapGlyph (
  pixels: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  glyph: boolean[][],
  x: number,
  y: number,
  scaleX: number,
  scaleY: number,
  color: RGBA,
): void {
  for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
    for (let column = 0; column < GLYPH_WIDTH; column += 1) {
      if (!glyph[row][column]) continue

      for (let sy = 0; sy < scaleY; sy += 1) {
        for (let sx = 0; sx < scaleX; sx += 1) {
          const px = x + column * scaleX + sx
          const py = y + row * scaleY + sy

          if (px < 0 || py < 0 || px >= imageWidth || py >= imageHeight) continue
          const offset = (py * imageWidth + px) * 4
          pixels[offset] = color.r
          pixels[offset + 1] = color.g
          pixels[offset + 2] = color.b
          pixels[offset + 3] = color.a
        }
      }
    }
  }
}

export function createPNGSurface (width: number, height: number, background = '#FFFFFF'): RasterSurface & { encode: () => Uint8Array } {
  if (width <= 0 || height <= 0) throw new Error('Surface dimensions must be positive')

  const pixels = new Uint8Array(width * height * 4)
  let disposed = false

  const fillRect: RasterSurface['fillRect'] = (x, y, rectWidth, rectHeight, color) => {
    if (disposed) throw new Error('Cannot draw on a disposed surface')
    const rgba = parseColor(color)
    const left = Math.max(0, x)
    const top = Math.max(0, y)
    const right = Math.min(width, x + rectWidth)
    const bottom = Math.min(height, y + rectHeight)

    for (let py = top; py < bottom; py += 1) {
      for (let px = left; px < right; px += 1) {
        blendPixel(pixels, width, px, py, rgba)
      }
    }
  }

  // Paint the background eagerly so no export can ever produce a blank image.
  fillRect(0, 0, width, height, background)

  const drawText: RasterSurface['drawText'] = (text, x, y, color, fontSize) => {
    if (disposed) throw new Error('Cannot draw on a disposed surface')
    const rgba = parseColor(color)
    const box = glyphBoxSize(fontSize)
    const scale = glyphScale(fontSize)
    let cursor = x

    forEachCodePoint(text, codePoint => {
      const wide = isWideCodePoint(codePoint)
      const glyph = getGlyph(codePoint)
      const advance = (wide ? box.width * 2 : box.width) + 1

      if (glyph) {
        drawBitmapGlyph(pixels, width, height, glyph.bitmap, cursor, y, scale, scale, rgba)
      } else if (codePoint !== 32) {
        drawPlaceholder(
          pixels,
          width,
          height,
          cursor,
          y,
          wide ? box.width * 2 : box.width,
          box.height,
          rgba,
          codePoint >= FONT_CODE_POINT_RANGE.start ? codePoint : FONT_CODE_POINT_RANGE.end + 1,
        )
      }
      cursor += advance
    })
  }

  return {
    width,
    height,
    fillRect,
    drawText,
    toBytes: () => {
      if (disposed) throw new Error('Cannot read a disposed surface')

      return pixels
    },
    encode: () => {
      if (disposed) throw new Error('Cannot encode a disposed surface')

      return encodePNG({ width, height, data: pixels })
    },
    dispose: () => {
      pixels.fill(0)
      disposed = true
    },
  }
}

function blendPixel (pixels: Uint8Array, width: number, x: number, y: number, color: RGBA): void {
  const offset = (y * width + x) * 4

  if (color.a === 255) {
    pixels[offset] = color.r
    pixels[offset + 1] = color.g
    pixels[offset + 2] = color.b
    pixels[offset + 3] = 255

    return
  }

  const sourceAlpha = color.a / 255
  const targetAlpha = pixels[offset + 3] / 255
  const outAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha)

  if (outAlpha === 0) return
  pixels[offset] = Math.round((color.r * sourceAlpha + pixels[offset] * targetAlpha * (1 - sourceAlpha)) / outAlpha)
  pixels[offset + 1] = Math.round((color.g * sourceAlpha + pixels[offset + 1] * targetAlpha * (1 - sourceAlpha)) / outAlpha)
  pixels[offset + 2] = Math.round((color.b * sourceAlpha + pixels[offset + 2] * targetAlpha * (1 - sourceAlpha)) / outAlpha)
  pixels[offset + 3] = Math.round(outAlpha * 255)
}

export interface RecordedDrawCall {
  type: 'rect' | 'text'
  x: number
  y: number
  width?: number
  height?: number
  color?: string
  text?: string
  fontSize?: number
}

export interface RecordingSurface extends RasterSurface {
  readonly calls: RecordedDrawCall[]
}

/**
 * Surface that records drawing commands instead of touching pixels. It keeps
 * layout tests independent of raster details while still honoring the
 * allocate/dispose lifecycle.
 */
export function createRecordingSurface (width: number, height: number): RecordingSurface {
  let disposed = false
  const calls: RecordedDrawCall[] = []
  const guard = () => {
    if (disposed) throw new Error('Cannot draw on a disposed surface')
  }

  return {
    width,
    height,
    get calls () {
      return calls
    },
    fillRect: (x, y, rectWidth, rectHeight, color) => {
      guard()
      calls.push({ type: 'rect', x, y, width: rectWidth, height: rectHeight, color })
    },
    drawText: (text, x, y, color, fontSize) => {
      guard()
      calls.push({ type: 'text', x, y, text, color, fontSize })
    },
    toBytes: () => {
      guard()

      return new Uint8Array(0)
    },
    dispose: () => {
      disposed = true
      calls.length = 0
    },
  }
}

/**
 * Canvas 2D-backed surface for browser environments. The canvas is created
 * locally per page and released on dispose, so nothing accumulates across
 * exports.
 */
export function createCanvasSurface (
  width: number,
  height: number,
  background = '#FFFFFF',
  documentInstance: Document = document,
): RasterSurface & { toPNGBlob: () => Promise<Blob>; toDataURL: () => string } {
  if (width <= 0 || height <= 0) throw new Error('Surface dimensions must be positive')

  const canvas = documentInstance.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')

  if (!context) throw new Error('2D canvas context is unavailable')

  let disposed = false
  const guard = () => {
    if (disposed) throw new Error('Cannot draw on a disposed surface')
  }

  context.fillStyle = background
  context.fillRect(0, 0, width, height)

  return {
    width,
    height,
    fillRect: (x, y, rectWidth, rectHeight, color) => {
      guard()
      context.fillStyle = color
      context.fillRect(x, y, rectWidth, rectHeight)
    },
    drawText: (text, x, y, color, fontSize) => {
      guard()
      context.fillStyle = color
      context.font = `${fontSize}px monospace`
      context.textBaseline = 'top'
      context.fillText(text, x, y)
    },
    toBytes: () => {
      guard()

      return new Uint8Array(context.getImageData(0, 0, width, height).data)
    },
    toPNGBlob: () => {
      guard()

      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Canvas PNG encoding failed'))), 'image/png')
      })
    },
    toDataURL: () => {
      guard()

      return canvas.toDataURL('image/png')
    },
    dispose: () => {
      context.clearRect(0, 0, width, height)
      canvas.width = 0
      canvas.height = 0
      disposed = true
    },
  }
}
