import { expect, it } from 'vitest'
import { canonicalJson } from '../packages/plugin-sdk/canonical-json'
import { decideEffect } from '../packages/plugin-sdk/effect-receipts'
import { EFFECT_DECISION_FIXTURES } from '../packages/plugin-sdk/effect-receipts-fixtures'

it.each(EFFECT_DECISION_FIXTURES)('$name: $expected', ({ expected, ...question }) => {
  expect(decideEffect(question)).toBe(expected)
})

it('reads the same input whatever its key order, but not in another list order', () => {
  const input = canonicalJson({ goal: 'fix', to: [{ b: 2, a: 1 }, 'x'] })
  expect(canonicalJson({ to: [{ a: 1, b: 2 }, 'x'], goal: 'fix' })).toBe(input)
  expect(canonicalJson({ goal: 'fix', to: ['x', { a: 1, b: 2 }] })).not.toBe(input)
})
