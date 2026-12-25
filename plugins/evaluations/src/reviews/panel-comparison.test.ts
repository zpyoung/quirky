import { expect, it } from 'vitest'
import { comparePanels } from './panel-comparison'
import type { Judged, ScoredCase, ScoredReview } from './review-scoring'

const pairs = Array.from({ length: 5 }, (_, index) => index)
const cases = pairs.flatMap((index): (ScoredCase & { family: string })[] => [
  {
    taskId: `defect-${index}`,
    family: `family-${index}`,
    label: 'defect',
    defects: [{ id: `d${index}`, severity: 'high', known: true }]
  },
  { taskId: `clean-${index}`, family: `family-${index}`, label: 'clean-control', defects: [] }
])

function reviewsOf(armId: string, caught: readonly number[], alarmed: readonly number[] = []) {
  const found = (verdict: Judged['verdict'], target: string): Judged[] => [
    { verdict, target, severity: 'high' }
  ]
  return pairs.flatMap((index): ScoredReview[] => {
    const review = {
      armId,
      repeat: 1,
      outcome: 'completed' as const,
      reason: null,
      ran: true,
      durationMs: 60_000,
      spend: { currency: 'USD', micros: '100000' },
      tokens: null
    }
    return [
      {
        ...review,
        taskId: `defect-${index}`,
        findings: caught.includes(index) ? found('defect', `d${index}`) : []
      },
      {
        ...review,
        taskId: `clean-${index}`,
        findings: alarmed.includes(index) ? found('false-alarm', `alarm-${index}`) : []
      }
    ]
  })
}
const settled = { ended: true, undecided: 0 }
const reviews = [
  ...reviewsOf('a', [0, 1]),
  ...reviewsOf('b', [1, 2]),
  ...reviewsOf('c', [2, 3], [0])
]

it('describes what a third reviewer adds to two, over the same rounds', () => {
  expect(comparePanels(cases, ['a', 'b'], 'c', reviews, settled)).toMatchObject({
    counts: { families: 5, defects: 5, controls: 5 },
    smaller: { size: 2, recall: { count: 3, of: 5 }, cleanFalsePositives: { count: 0, of: 5 } },
    larger: { size: 3, recall: { count: 4, of: 5 }, cleanFalsePositives: { count: 1, of: 5 } },
    added: {
      pairs: { count: 10, of: 10 },
      addedFalseAlarms: 1,
      onlyAdded: { count: 1, of: 5, interval: { low: 4, high: 62 } },
      perCatch: { state: 'final', amounts: [{ currency: 'USD', micros: '1000000' }] }
    },
    doubts: []
  })
})

it('leaves a round out for everyone when one reviewer didn’t finish it, and says so', () => {
  const stalled = reviews.map((review) =>
    review.armId === 'b' && review.taskId === 'defect-3'
      ? { ...review, outcome: 'incomplete' as const, reason: 'timed_out', findings: [] }
      : review
  )
  const compared = comparePanels(cases, ['a', 'b'], 'c', stalled, settled)
  expect(compared).toMatchObject({
    counts: { defects: 4 },
    larger: { recall: { count: 3, of: 4 } },
    added: { onlyAdded: { count: 0, of: 4 }, perCatch: { state: 'no-success' } }
  })
  expect(compared.doubts).toEqual(['small-sample', 'incomplete-rounds'])
})
