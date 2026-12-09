/**
 * Minimal dependency-free PNG encoder.
 *
 * Only truecolor RGBA images are needed; DEFLATE is emitted as a sequence of
 * stored (uncompressed) blocks, which is universally accepted by PNG decoders
 * and keeps the implementation deterministic. Each scanline is prefixed with
 * filter type 0 (None), as required by the PNG spec.
 */

const CRC_TABLE: number[] = (function buildCrcTable () {
  const table: number[] = new Array(256)

  for (let n = 0; n < 256; n += 1) {
    let crc = n

    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? 0xEDB88320 ^ (crc >>> 1) : crc >>> 1
    }
    table[n] = crc >>> 0
  }

  return table
})()

export function crc32 (bytes: Uint8Array): number {
  let crc = 0xFFFFFFFF

  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]) & 0xFF] ^ (crc >>> 8)
  }

  return (crc ^ 0xFFFFFFFF) >>> 0
}

function writeUint32 (target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xFF
  target[offset + 1] = (value >>> 16) & 0xFF
  target[offset + 2] = (value >>> 8) & 0xFF
  target[offset + 3] = value & 0xFF
}

function writeUint16LE (target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xFF
  target[offset + 1] = (value >>> 8) & 0xFF
}

function createChunk (type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array(4)

  for (let index = 0; index < 4; index += 1) {
    typeBytes[index] = type.charCodeAt(index)
  }

  const chunk = new Uint8Array(12 + data.length)
  writeUint32(chunk, 0, data.length)
  chunk.set(typeBytes, 4)
  chunk.set(data, 8)

  const checksumInput = new Uint8Array(4 + data.length)
  checksumInput.set(typeBytes, 0)
  checksumInput.set(data, 4)
  writeUint32(chunk, 8 + data.length, crc32(checksumInput))

  return chunk
}

/**
 * Wrap raw bytes in stored DEFLATE blocks.
 *
 * A zlib stream must contain at most 65535 bytes between the header and the
 * checksum, so each stored block carries no more than 65530 payload bytes
 * (its 5-byte LEN/NLEN/header prefix included). Empty input still emits one
 * empty final block, which keeps the stream valid for blank tables.
 */
export function deflateStored (input: Uint8Array): Uint8Array {
  const maxPayloadSize = 65530
  const blockCount = Math.max(1, Math.ceil(input.length / maxPayloadSize))
  const output = new Uint8Array(input.length + blockCount * 5)
  let inputOffset = 0
  let outputOffset = 0

  for (let block = 0; block < blockCount; block += 1) {
    const isLast = block === blockCount - 1
    const blockSize = Math.min(maxPayloadSize, input.length - inputOffset)

    // Stored block layout: BFINAL/BTYPE byte, then little-endian LEN, NLEN.
    output[outputOffset] = isLast ? 1 : 0
    writeUint16LE(output, outputOffset + 1, blockSize)
    writeUint16LE(output, outputOffset + 3, blockSize ^ 0xFFFF)
    outputOffset += 5

    output.set(input.subarray(inputOffset, inputOffset + blockSize), outputOffset)
    inputOffset += blockSize
    outputOffset += blockSize
  }

  return output
}

/** Adler-32 checksum required by the zlib wrapper. */
export function adler32 (bytes: Uint8Array): number {
  let a = 1
  let b = 0
  const modulus = 65521

  for (let index = 0; index < bytes.length; index += 1) {
    a = (a + bytes[index]) % modulus
    b = (b + a) % modulus
  }

  return ((b << 16) | a) >>> 0
}

/**
 * Produce a zlib-wrapped DEFLATE stream (CMF/FLG header + stored blocks +
 * Adler-32 trailer), which is the exact container PNG IDAT chunks require.
 */
export function zlibDeflateStored (input: Uint8Array): Uint8Array {
  const deflated = deflateStored(input)
  const output = new Uint8Array(deflated.length + 6)

  // CMF = 0x78 (deflate, 32K window), FLG = 0x01 (no preset dictionary;
  // (CMF*256 + FLG) is a multiple of 31 as required).
  output[0] = 0x78
  output[1] = 0x01
  output.set(deflated, 2)
  writeUint32(output, 2 + deflated.length, adler32(input))

  return output
}

const PNG_SIGNATURE: number[] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

export interface EncodePngOptions {
  width: number
  height: number
  /** Row-major RGBA bytes, length must equal width * height * 4. */
  data: Uint8Array
}

export function encodePNG (options: EncodePngOptions): Uint8Array {
  const { width, height, data } = options

  if (width <= 0 || height <= 0) throw new Error('PNG dimensions must be positive')
  if (data.length !== width * height * 4) {
    throw new Error('PNG pixel buffer does not match the declared dimensions')
  }

  const ihdr = new Uint8Array(13)
  writeUint32(ihdr, 0, width)
  writeUint32(ihdr, 4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0 // compression method
  ihdr[11] = 0 // filter method
  ihdr[12] = 0 // interlace method

  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)

  for (let row = 0; row < height; row += 1) {
    const rawOffset = row * (stride + 1)
    raw[rawOffset] = 0 // filter: none
    raw.set(data.subarray(row * stride, (row + 1) * stride), rawOffset + 1)
  }

  const idat = zlibDeflateStored(raw)
  const signature = new Uint8Array(PNG_SIGNATURE)
  const ihdrChunk = createChunk('IHDR', ihdr)
  const idatChunk = createChunk('IDAT', idat)
  const iendChunk = createChunk('IEND', new Uint8Array(0))

  const png = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  )
  let offset = 0
  png.set(signature, offset)
  offset += signature.length
  png.set(ihdrChunk, offset)
  offset += ihdrChunk.length
  png.set(idatChunk, offset)
  offset += idatChunk.length
  png.set(iendChunk, offset)

  return png
}

export function readPngDimensions (png: Uint8Array): { width: number; height: number } {
  const signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

  for (let index = 0; index < signature.length; index += 1) {
    if (png[index] !== signature[index]) throw new Error('Invalid PNG signature')
  }

  const width = readUint32(png, 16)
  const height = readUint32(png, 20)

  return { width, height }
}

function readUint32 (bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24)
    | (bytes[offset + 1] << 16)
    | (bytes[offset + 2] << 8)
    | bytes[offset + 3]) >>> 0
}
