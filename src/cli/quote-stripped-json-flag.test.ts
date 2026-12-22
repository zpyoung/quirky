import { describe, expect, it } from 'vitest'

import { describeQuoteStrippedJsonFlag, looksQuoteStripped } from './quote-stripped-json-flag'

describe('quote-stripped JSON flag detection', () => {
  it('leaves valid JSON alone', () => {
    expect(looksQuoteStripped('["a","b"]')).toBe(false)
    expect(looksQuoteStripped('{"a":"b"}')).toBe(false)
    expect(looksQuoteStripped('[1,2]')).toBe(false)
    expect(looksQuoteStripped('[]')).toBe(false)
    expect(looksQuoteStripped('{}')).toBe(false)
  })

  it('does not claim mangling for values quoting would not rescue', () => {
    expect(looksQuoteStripped('not json at all')).toBe(false)
    expect(looksQuoteStripped('[a b, c]')).toBe(false)
    expect(looksQuoteStripped('[a,,b]')).toBe(false)
  })

  it('requires a key:value pair per entry before calling an object stripped', () => {
    // Quoting these cannot produce a valid object, so they are ordinary invalid JSON.
    expect(looksQuoteStripped('{a,b}')).toBe(false)
    expect(looksQuoteStripped('{a:b,c}')).toBe(false)
    expect(looksQuoteStripped('{:b}')).toBe(false)
    expect(looksQuoteStripped('{a:}')).toBe(false)
    expect(looksQuoteStripped('{a:b}')).toBe(true)
    expect(looksQuoteStripped('{a:b,c:d}')).toBe(true)
  })

  it('explains the likely cause without echoing the value', () => {
    const message = describeQuoteStrippedJsonFlag('payload', '{secret:hunter2}')
    expect(message).toContain('--payload is not valid JSON')
    expect(message).toContain("--payload '<json>'")
    // A payload can carry secrets, and this reaches --json output.
    expect(message).not.toContain('hunter2')
    expect(message).not.toContain('secret')
    expect(describeQuoteStrippedJsonFlag('options', '["a","b"]')).toBeNull()
  })
})
