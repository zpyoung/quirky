import { expect, it } from 'vitest'
import { canonicalEffectInput, decideEffect } from '../packages/plugin-sdk/effect-receipts'
import { EFFECT_DECISION_FIXTURES } from '../packages/plugin-sdk/effect-receipts-fixtures'

it.each(EFFECT_DECISION_FIXTURES)('$name: $expected', ({ expected, ...question }) => {
  expect(decideEffect(question)).toBe(expected)
})

it('reads the same input whatever its key order, but not in another list order', () => {
  const input = canonicalEffectInput({ goal: 'fix', to: [{ b: 2, a: 1 }, 'x'] })
  expect(canonicalEffectInput({ to: [{ a: 1, b: 2 }, 'x'], goal: 'fix' })).toBe(input)
  expect(canonicalEffectInput({ goal: 'fix', to: ['x', { a: 1, b: 2 }] })).not.toBe(input)
})

it('reads a key left undefined as left out, and refuses what JSON would change', () => {
  const sent = canonicalEffectInput({ goal: 'fix', to: { agent: 'a' } })
  expect(
    canonicalEffectInput({ goal: 'fix', skill: undefined, to: { agent: 'a', model: undefined } })
  ).toBe(sent)
  expect(canonicalEffectInput({ goal: 'fix', to: null })).not.toBe(sent)
  expect(() => canonicalEffectInput({ at: new Date(0) })).toThrow(
    'canonical_json_unsupported_value'
  )
  expect(() => canonicalEffectInput({ cost: Number.NaN })).toThrow(
    'canonical_json_unsupported_value'
  )
})
