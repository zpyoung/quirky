import { describe, expect, it } from 'vitest'
import { decodeWordFilterBytes, encodeWordFilterBytes } from './dictation-word-filter'

const referenceBytes = Uint8Array.of(0x86, 0x4f, 0xd2, 0x6f, 0xb5, 0x59, 0xf7, 0x5b)

describe('dictation word-filter storage', () => {
  it('uses the Z85 HelloWorld reference vector', () => {
    expect(encodeWordFilterBytes(referenceBytes)).toBe('HelloWorld')
    expect(decodeWordFilterBytes('HelloWorld', referenceBytes.length)).toEqual(referenceBytes)
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 7])('preserves %i bytes without exposing pad bytes', (length) => {
    const original = referenceBytes.subarray(0, length)
    expect(decodeWordFilterBytes(encodeWordFilterBytes(original), length)).toEqual(original)
  })
})
