/**
 * Deterministic text measurement and line wrapping.
 *
 * Image output has to be identical for identical input, independent of host
 * fonts, so measurement is built on the same embedded bitmap model the
 * rasterizer draws with:
 *  - the bitmap font scale derives from the font size;
 *  - a narrow code point advances one 5x7 glyph cell, a "wide" code point
 *    (full-width CJK / emoji / wide punctuation) advances two cells;
 *  - each rendered glyph is followed by a fixed tracking gap;
 *  - line height is a fixed multiple of the font size.
 * Measured widths and final pixels therefore always agree exactly.
 */

import { GLYPH_HEIGHT, GLYPH_WIDTH } from './font.js'

export interface TextMeasurer {
  /** Advance width in pixels of a single code point, including tracking. */
  measureCodePoint: (codePoint: number) => number
  /** Width in pixels of an already normalized text fragment. */
  measureText: (text: string) => number
  lineHeight: number
  fontSize: number
  glyphScale: number
  narrowWidth: number
  wideWidth: number
  tracking: number
}

export interface MeasuredToken {
  text: string
  width: number
  /** Breakable whitespace token; never wraps to a new line on its own. */
  isWhitespace: boolean
}

export interface TextLine {
  text: string
  width: number
}

export interface WrapResult {
  lines: TextLine[]
  height: number
}

const DEFAULT_TRACKING = 1
const DEFAULT_LINE_HEIGHT_FACTOR = 1.4
const TAB_WIDTH = 4

/**
 * Wide / full-width ranges. The list stays small and is checked with a linear
 * scan while callers already iterate code points once, so it never adds more
 * than a linear factor.
 */
const WIDE_RANGES: Array<[number, number]> = [
  [0x1100, 0x115F], // Hangul Jamo
  [0x2329, 0x232A], // CJK angle brackets
  [0x2E80, 0x303E], // CJK radicals, Kangxi, symbols
  [0x3041, 0x33FF], // Hiragana, Katakana, CJK symbols
  [0x3400, 0x4DBF], // CJK Extension A
  [0x4E00, 0x9FFF], // CJK Unified Ideographs
  [0xA000, 0xA4CF], // Yi
  [0xAC00, 0xD7A3], // Hangul Syllables
  [0xF900, 0xFAFF], // CJK Compatibility Ideographs
  [0xFE10, 0xFE19], // Vertical punctuation
  [0xFE30, 0xFE6F], // CJK compatibility forms
  [0xFF01, 0xFF60], // Full-width ASCII variants
  [0xFFE0, 0xFFE6], // Full-width currency signs
  [0x1F300, 0x1FAFF], // Emoji and symbols
  [0x20000, 0x3FFFD], // CJK Extension B+
]

export function isWideCodePoint (codePoint: number): boolean {
  for (let index = 0; index < WIDE_RANGES.length; index += 1) {
    const range = WIDE_RANGES[index]

    if (codePoint >= range[0] && codePoint <= range[1]) return true
  }

  return false
}

/** ES5-safe code point to string conversion (manual surrogate pairs). */
export function codePointToString (codePoint: number): string {
  if (codePoint <= 0xFFFF) return String.fromCharCode(codePoint)

  const adjusted = codePoint - 0x10000

  return String.fromCharCode(
    0xD800 + (adjusted >> 10),
    0xDC00 + (adjusted & 0x3FF),
  )
}

/** Iterate Unicode code points without relying on ES2015 iterator helpers. */
export function forEachCodePoint (text: string, visit: (codePoint: number, index: number) => void): void {
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index)
    let codePoint = first

    if (first >= 0xD800 && first <= 0xDBFF && index + 1 < text.length) {
      const second = text.charCodeAt(index + 1)

      if (second >= 0xDC00 && second <= 0xDFFF) {
        codePoint = 0x10000 + ((first - 0xD800) << 10) + (second - 0xDC00)
        index += 1
      }
    }
    visit(codePoint, index)
  }
}

/** Integer scale applied to the embedded bitmap font for a given size. */
export function glyphScale (fontSize: number): number {
  return Math.max(1, Math.round(fontSize / GLYPH_HEIGHT))
}

export interface MeasurerOptions {
  fontSize: number
  tracking?: number
  lineHeightFactor?: number
}

export function createTextMeasurer (options: MeasurerOptions): TextMeasurer {
  const tracking = options.tracking ?? DEFAULT_TRACKING
  const fontSize = options.fontSize
  const lineHeight = Math.max(1, Math.round(fontSize * (options.lineHeightFactor ?? DEFAULT_LINE_HEIGHT_FACTOR)))
  const scale = glyphScale(fontSize)
  const narrowWidth = GLYPH_WIDTH * scale
  const wideWidth = narrowWidth * 2

  const measureCodePoint = (codePoint: number): number => {
    if (codePoint === 9) return narrowWidth * TAB_WIDTH + tracking

    return (isWideCodePoint(codePoint) ? wideWidth : narrowWidth) + tracking
  }

  const measureText = (text: string): number => {
    let width = 0

    forEachCodePoint(text, codePoint => {
      width += measureCodePoint(codePoint)
    })

    return width
  }

  return {
    fontSize,
    lineHeight,
    glyphScale: scale,
    narrowWidth,
    wideWidth,
    tracking,
    measureCodePoint,
    measureText,
  }
}

/**
 * Normalize arbitrary cell content into renderable text:
 * tabs expand to spaces, isolated surrogates and other control characters
 * become a single space, CR is dropped so CRLF collapses into one LF.
 */
export function normalizeCellText (text: string): string {
  let output = ''

  forEachCodePoint(text, codePoint => {
    if (codePoint === 9) {
      output += '    '
    } else if (codePoint === 10) {
      output += '\n'
    } else if (codePoint === 13) {
      // dropped: CRLF must collapse to LF
    } else if (codePoint < 32 || codePoint === 0x7F || codePoint >= 0xFFF9 && codePoint <= 0xFFFB) {
      output += ' '
    } else if (codePoint >= 0xD800 && codePoint <= 0xDFFF) {
      // isolated surrogate
      output += ' '
    } else {
      output += codePointToString(codePoint)
    }
  })

  return output
}

function isWhitespaceCodePoint (codePoint: number): boolean {
  return codePoint === 32 || codePoint === 0xA0 || codePoint === 0x3000
}

/**
 * Split a single hard line into wrapping tokens. Each token is either a run of
 * breakable whitespace or a run of non-space characters; wide code points
 * additionally act as break opportunities so CJK text wraps character by
 * character without leaving a column.
 */
function tokenizeLine (line: string, measurer: TextMeasurer): MeasuredToken[] {
  const tokens: MeasuredToken[] = []
  let buffer = ''
  let inWhitespace = false

  const flush = () => {
    if (!buffer) return
    tokens.push({
      text: buffer,
      width: measurer.measureText(buffer),
      isWhitespace: inWhitespace,
    })
    buffer = ''
  }

  forEachCodePoint(line, codePoint => {
    const whitespace = isWhitespaceCodePoint(codePoint)
    const character = codePointToString(codePoint)

    if (whitespace !== inWhitespace && buffer) flush()
    inWhitespace = whitespace
    buffer += character

    // A wide character is a standalone breakable token.
    if (!whitespace && isWideCodePoint(codePoint)) {
      flush()
    }
  })
  flush()

  return tokens
}

function splitOversizedToken (token: MeasuredToken, maxWidth: number, measurer: TextMeasurer): MeasuredToken[] {
  const pieces: MeasuredToken[] = []
  let buffer = ''
  let width = 0

  const flush = () => {
    if (!buffer) return
    pieces.push({ text: buffer, width, isWhitespace: false })
    buffer = ''
    width = 0
  }

  forEachCodePoint(token.text, codePoint => {
    const character = codePointToString(codePoint)
    const characterWidth = measurer.measureCodePoint(codePoint)

    if (buffer && width + characterWidth > maxWidth) flush()
    buffer += character
    width += characterWidth
  })
  flush()

  return pieces
}

/**
 * Greedy word wrap. A single token wider than `maxWidth` is split at code
 * point boundaries, guaranteeing every output line fits and no content is ever
 * clipped. Runs of leading/trailing whitespace are trimmed per line.
 */
export function wrapText (
  text: string,
  maxWidth: number,
  measurer: TextMeasurer,
): WrapResult {
  const normalized = normalizeCellText(text)
  const hardLines = normalized.split('\n')
  const outputLines: TextLine[] = []

  for (let hardIndex = 0; hardIndex < hardLines.length; hardIndex += 1) {
    // Flatten oversized tokens first so the greedy loop never mutates the
    // collection it iterates.
    const rawTokens = tokenizeLine(hardLines[hardIndex], measurer)
    const tokens: MeasuredToken[] = []

    for (let rawIndex = 0; rawIndex < rawTokens.length; rawIndex += 1) {
      const rawToken = rawTokens[rawIndex]

      if (rawToken.isWhitespace || rawToken.width <= maxWidth) {
        tokens.push(rawToken)
      } else {
        const pieces = splitOversizedToken(rawToken, maxWidth, measurer)

        for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex += 1) {
          tokens.push(pieces[pieceIndex])
        }
      }
    }

    let lineText = ''
    let lineWidth = 0

    const appendToken = (token: MeasuredToken) => {
      lineText += token.text
      lineWidth += token.width
    }

    const breakLine = () => {
      const trimmed = lineText.replace(/^\s+|\s+$/g, '')

      outputLines.push({ text: trimmed, width: trimmed ? measurer.measureText(trimmed) : 0 })
      lineText = ''
      lineWidth = 0
    }

    for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
      const token = tokens[tokenIndex]

      if (token.isWhitespace && !lineText) continue

      if (lineWidth + token.width > maxWidth) {
        breakLine()
        if (token.isWhitespace) continue
      }
      appendToken(token)
    }
    breakLine()
  }

  return {
    lines: outputLines,
    height: outputLines.length * measurer.lineHeight,
  }
}

/** Width of the longest wrapped line; useful for column sizing. */
export function maxLineWidth (lines: TextLine[]): number {
  let width = 0

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].width > width) width = lines[index].width
  }

  return width
}

export function glyphBoxSize (fontSize: number): { width: number; height: number } {
  const scale = glyphScale(fontSize)

  return {
    width: GLYPH_WIDTH * scale,
    height: GLYPH_HEIGHT * scale,
  }
}
