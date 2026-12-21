import { describe, expect, it } from 'vitest'
import { computeLocalCliBuildId } from './build-id'

const a = { id: 'src/a.ts', digest: 'a'.repeat(64) }
const b = { id: 'src/b.ts', digest: 'b'.repeat(64) }

describe('computeLocalCliBuildId', () => {
  it('is deterministic and ignores overlay order', () => {
    expect(computeLocalCliBuildId([a, b], '1.0.0')).toBe(computeLocalCliBuildId([b, a], '1.0.0'))
    expect(computeLocalCliBuildId([a, b], '1.0.0')).toMatch(/^[a-f0-9]{64}$/)
  })

  it('changes with an overlay digest or the installed version', () => {
    const base = computeLocalCliBuildId([a, b], '1.0.0')
    expect(computeLocalCliBuildId([a, { ...b, digest: 'c'.repeat(64) }], '1.0.0')).not.toBe(base)
    expect(computeLocalCliBuildId([a, b], '1.0.1')).not.toBe(base)
  })
})
