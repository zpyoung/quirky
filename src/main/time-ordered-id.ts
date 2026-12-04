import { randomBytes } from 'node:crypto'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** `prefix` plus a time-ordered ULID body, so ids sort by creation time. */
export function createTimeOrderedId(prefix: string, nowMs: number = Date.now()): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `${prefix}${time}${random}`
}
