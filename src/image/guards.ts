import type { TableRow } from '../types.js'

/**
 * Structural validation mirroring the CSV/XLS table check: every row must be a
 * plain, non-null, non-array object. Kept local to the image pipeline so the
 * public converter surface stays untouched.
 */
export function isTableDataLike (data: unknown[]): data is TableRow[] {
  return data.every(row => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return false
    const prototype = Object.getPrototypeOf(row)

    if (prototype === null) return true

    const constructor = Object.prototype.hasOwnProperty.call(prototype, 'constructor')
      ? prototype.constructor
      : null

    return typeof constructor === 'function'
      && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object)
  })
}
