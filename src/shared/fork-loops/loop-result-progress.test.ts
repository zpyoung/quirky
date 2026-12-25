import { expect, it } from 'vitest'
import type { LoopComparedResult } from './loop-checkpoint'
import { isBeatenResult, resultProgress } from './loop-result-progress'

function result(
  checkpoint: number,
  overrides: Partial<LoopComparedResult> = {}
): LoopComparedResult {
  return {
    checkpoint,
    replaces: [],
    standing: 'frontier',
    selectable: true,
    reasons: [],
    dominatedBy: [],
    tiedWith: [],
    uncertainAgainst: [],
    measures: {},
    spendingIsKnown: true,
    ...overrides
  }
}

const beatenBy = (checkpoint: number): Partial<LoopComparedResult> => ({
  standing: 'dominated',
  dominatedBy: [{ checkpoint, better: ['metric'] }]
})

it('ignores what came later', () => {
  const results = [result(1, beatenBy(3)), result(2, beatenBy(3)), result(3)]
  expect(resultProgress(results, 2)).toBe('unknown')
  expect(resultProgress(results, 3)).toBe('progress')
  expect(isBeatenResult(results, 2, 3)).toBe(true)
  expect(isBeatenResult(results, 3, 2)).toBe(false)
})

it('is no gain to beat only a result that was already beaten', () => {
  const results = [result(1, beatenBy(2)), result(2), result(3)]
  results[0]?.dominatedBy.push({ checkpoint: 3, better: ['time'] })
  expect(resultProgress(results, 3)).toBe('unknown')
})

it('ranks none of the results that beat each other in a circle below another', () => {
  const results = [1, 2, 3].map((seq) =>
    result(seq, {
      reasons: [{ code: 'tolerance_cycle', subject: null }],
      dominatedBy: [{ checkpoint: (seq % 3) + 1, better: ['metric'] }]
    })
  )
  expect(resultProgress(results, 3)).toBe('unknown')
  expect(isBeatenResult(results, 3, 1)).toBe(false)
})

it('takes the first result that keeps every limit as a gain', () => {
  const broken = { standing: 'infeasible', selectable: false } as const
  const results = [result(1, broken), result(2, broken), result(3), result(4, broken)]
  expect([1, 2, 3, 4].map((seq) => resultProgress(results, seq))).toEqual([
    'unknown',
    'unknown',
    'progress',
    'regression'
  ])
})

it.each(['inconclusive', 'withdrawn', 'not-comparable', 'unreadable'] as const)(
  'says nothing about a result that is %s',
  (standing) => {
    const results = [result(1), result(2, { ...beatenBy(1), standing })]
    expect(resultProgress(results, 2)).toBe('unknown')
    expect(resultProgress(results, 9)).toBe('unknown')
  }
)
