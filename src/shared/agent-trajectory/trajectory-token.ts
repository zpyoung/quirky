import { sha256 } from '../sha256'

/** The trajectory contract's identifier: no spaces or slashes, so text and paths don't fit. */
export const TRAJECTORY_TOKEN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const DIGEST_BYTES = 16
const encoder = new TextEncoder()

/** The same parts always give the same token. It never contains any of them. */
export function fingerprintToken(kind: string, ...parts: readonly string[]): string {
  const digest = sha256(encoder.encode(JSON.stringify([kind, ...parts])))
  const hex = Array.from(digest.subarray(0, DIGEST_BYTES), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  return `${kind}-${hex}`
}

/** Null when the text can't travel as an identifier: a path, a sentence or something too long. */
export function plainToken(value: string): string | null {
  return TRAJECTORY_TOKEN.test(value) ? value : null
}

export function scopeToken(kind: string, value: string): string {
  return plainToken(value) ?? fingerprintToken(kind, value)
}
