import { crc32, deflateStored, zlibDeflateStored, adler32, encodePNG, readPngDimensions } from '../src/image/png'
import { createPNGSurface, createRecordingSurface, parseColor } from '../src/image/surface'
import { inflateSync } from 'node:zlib'

describe('PNG encoding', () => {
  it('emits a valid PNG signature and IHDR dimensions', () => {
    const png = encodePNG({
      width: 7,
      height: 5,
      data: new Uint8Array(7 * 5 * 4).fill(255),
    })

    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    expect(readPngDimensions(png)).toEqual({ width: 7, height: 5 })
    // IEND chunk must terminate the file.
    expect(Array.from(png.subarray(png.length - 8, png.length - 4))).toEqual(
      Array.from(new TextEncoder().encode('IEND')),
    )
  })

  it('round-trips dimensions for large images across multiple DEFLATE blocks', () => {
    const width = 300
    const height = 300
    const data = new Uint8Array(width * height * 4)
    data.fill(128)
    const png = encodePNG({ width, height, data })
    const deflated = deflateStored(new Uint8Array(70000))

    // 70000 bytes splits into 65530 + 4470 payload across two stored blocks.
    expect(deflated.length).toBe(70000 + 10)
    expect(deflated[0]).toBe(0) // first block not final
    expect(deflated[65535]).toBe(1) // second block is final
    expect(readPngDimensions(png)).toEqual({ width, height })
  })

  it('emits a zlib stream that standard decoders can inflate', () => {
    const payload = new Uint8Array(70000)
    for (let index = 0; index < payload.length; index += 1) payload[index] = index % 256
    const wrapped = zlibDeflateStored(payload)
    const inflated = inflateSync(wrapped)

    expect(Array.from(inflated)).toEqual(Array.from(payload))

    // Real PNG IDAT data must inflate back to the exact scanline bytes.
    const png = encodePNG({ width: 12, height: 8, data: new Uint8Array(12 * 8 * 4).fill(200) })
    let offset = 8
    const idatChunks: Uint8Array[] = []

    while (offset < png.length) {
      const length = (png[offset] << 24 | png[offset + 1] << 16 | png[offset + 2] << 8 | png[offset + 3]) >>> 0
      const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7])

      if (type === 'IDAT') idatChunks.push(png.subarray(offset + 8, offset + 8 + length))
      offset += 12 + length
    }

    const totalIdat = idatChunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const combined = new Uint8Array(totalIdat)
    let combinedOffset = 0
    idatChunks.forEach(chunk => {
      combined.set(chunk, combinedOffset)
      combinedOffset += chunk.length
    })

    const scanlines = inflateSync(combined)
    expect(scanlines.length).toBe((12 * 4 + 1) * 8)
    expect(adler32(new TextEncoder().encode('Wikipedia'))).toBe(0x11E60398)
  })

  it('is deterministic: identical pixels encode to identical bytes', () => {
    const data = new Uint8Array(16 * 9 * 4)
    for (let index = 0; index < data.length; index += 1) data[index] = index % 251

    const first = encodePNG({ width: 16, height: 9, data })
    const second = encodePNG({ width: 16, height: 9, data: new Uint8Array(data) })

    expect(Array.from(second)).toEqual(Array.from(first))
  })

  it('computes the standard CRC32 check vector', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xCBF43926)
  })

  it('rejects mismatched pixel buffers', () => {
    expect(() => encodePNG({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow()
  })
})

describe('raster surface', () => {
  it('fills the background so an untouched surface is not blank', () => {
    const surface = createPNGSurface(4, 4, '#FFFFFF')
    const bytes = surface.toBytes()

    expect(bytes.length).toBe(4 * 4 * 4)
    expect(bytes[0]).toBe(255)
    expect(bytes[3]).toBe(255)
    surface.dispose()
  })

  it('parses hex and rgb colors', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 255 })
    expect(parseColor('#102030')).toEqual({ r: 16, g: 32, b: 48, a: 255 })
    expect(parseColor('rgba(1, 2, 3, 0.5)').a).toBe(128)
    expect(parseColor('not-a-color')).toEqual({ r: 0, g: 0, b: 0, a: 255 })
  })

  it('paints text pixels and releases its buffer on dispose', () => {
    const surface = createPNGSurface(120, 40)
    surface.drawText('hello', 2, 2, '#000000', 14)
    const before = surface.toBytes()
    let darkPixels = 0

    for (let index = 0; index < before.length; index += 4) {
      if (before[index] === 0) darkPixels += 1
    }
    expect(darkPixels).toBeGreaterThan(0)
    surface.dispose()
    expect(() => surface.toBytes()).toThrow('disposed')
  })

  it('recording surface tracks lifecycle and clears calls after dispose', () => {
    const surface = createRecordingSurface(10, 10)
    surface.fillRect(0, 0, 10, 10, '#fff')
    surface.drawText('x', 1, 1, '#000', 14)
    expect(surface.calls).toHaveLength(2)
    surface.dispose()
    expect(surface.calls).toHaveLength(0)
    expect(() => surface.fillRect(0, 0, 1, 1, '#000')).toThrow('disposed')
  })
})
