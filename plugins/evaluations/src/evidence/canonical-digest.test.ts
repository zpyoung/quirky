import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { expect, it } from 'vitest'
import { canonicalDigest } from './canonical-digest'

it('ignores key order at every level and keeps list order', () => {
  const value = { b: [1, { d: 4, c: 3 }], a: null }
  const reordered = { a: null, b: [1, { c: 3, d: 4 }] }
  expect(canonicalDigest('plan', reordered)).toBe(canonicalDigest('plan', value))
  expect(canonicalDigest('plan', { ...value, b: [{ c: 3, d: 4 }, 1] })).not.toBe(
    canonicalDigest('plan', value)
  )
  expect(canonicalDigest('shortlist', value)).not.toBe(canonicalDigest('plan', value))
})

it('refuses values JSON would silently drop or change', () => {
  const sparse = [1, 2]
  delete sparse[0]
  for (const value of [
    undefined,
    { a: undefined },
    Number.NaN,
    1n,
    new Date(0),
    new Map(),
    sparse
  ]) {
    expect(() => canonicalJson(value)).toThrow('canonical_json_unsupported_value')
  }
})
