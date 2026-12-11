/**
 * A Bloom filter over lowercase a-z words: about 1 byte a word instead of the word, so a ~90k-word list fits
 * in a phone's page bundle. A false "yes" (~2%) only makes dictation leave a word alone.
 */
export type WordFilter = { bits: number; hashes: number; z85: string }

// Z85 adds 25% to the bit set instead of Base64's 33%, without a new WebView API.
const ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.-:+=^!/*?&<>()[]{}@%$#'

export function encodeWordFilterBytes(bytes: Uint8Array): string {
  let encoded = ''
  for (let start = 0; start < bytes.length; start += 4) {
    let value = 0
    for (let offset = 0; offset < 4; offset++) {
      value = value * 256 + (bytes[start + offset] ?? 0)
    }
    for (let place = 85 ** 4; place >= 1; place /= 85) {
      encoded += ALPHABET[Math.floor(value / place) % 85]
    }
  }
  return encoded
}

export function decodeWordFilterBytes(encoded: string, byteLength: number): Uint8Array {
  const digits = new Uint8Array(128)
  for (let digit = 0; digit < ALPHABET.length; digit++) {
    digits[ALPHABET.charCodeAt(digit)] = digit
  }
  const bytes = new Uint8Array(byteLength)
  let index = 0
  for (let start = 0; start < encoded.length; start += 5) {
    let value = 0
    for (let offset = 0; offset < 5; offset++) {
      value = value * 85 + digits[encoded.charCodeAt(start + offset)]
    }
    for (let shift = 24; shift >= 0 && index < byteLength; shift -= 8) {
      bytes[index++] = value >>> shift
    }
  }
  return bytes
}

// Double hashing over two FNV-1a variants; the generator and the reader must agree on this.
export function wordFilterSlots(word: string, bits: number, hashes: number): number[] {
  let first = 0x811c9dc5
  let second = 0x01000193
  for (let index = 0; index < word.length; index++) {
    const code = word.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x5bd1e995) ^ (second >>> 15)
  }
  const step = (second | 1) >>> 0
  const slots: number[] = []
  for (let index = 0; index < hashes; index++) {
    slots.push(((first >>> 0) + index * step) % bits)
  }
  return slots
}

/** Whether `word` may be in the filter: false is certain, true is right ~98% of the time. */
export function createWordFilterLookup(filter: WordFilter): (word: string) => boolean {
  const bytes = decodeWordFilterBytes(filter.z85, filter.bits / 8)
  return (word) =>
    wordFilterSlots(word, filter.bits, filter.hashes).every(
      (slot) => (bytes[slot >>> 3] & (1 << (slot & 7))) !== 0
    )
}
