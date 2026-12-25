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

it('calls a cost an estimate also when another charge is unknown', () => {
  const spend = { currency: 'USD', micros: '100000', quality: 'estimated' as const }
  const charged = reviews.map((review) => ({
    ...review,
    spend: review.taskId === 'clean-4' ? null : spend
  }))
  expect(comparePanels(cases, ['a', 'b'], 'c', charged, settled).added.perCatch).toMatchObject({
    state: 'provisional',
    isEstimated: true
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

it('splits the comparison by task class and risk, and calls no small group better', () => {
  const classes = ['bug-fix', 'feature', 'refactor'] as const
  const split = classes.flatMap((taskClass) =>
    cases.slice(0, 4).map((item) => ({
      ...item,
      taskClass,
      risk: 'high' as const,
      taskId: `${taskClass}-${item.taskId}`
    }))
  )
  const caughtOnlyIn = (wanted: string) =>
    classes.flatMap((taskClass) =>
      [
        ...reviewsOf('a', [0]),
        ...reviewsOf('b', [0]),
        ...reviewsOf('c', taskClass === wanted ? [0, 1] : [0])
      ]
        .filter(({ taskId }) => cases.slice(0, 4).some((item) => item.taskId === taskId))
        .map((review) => ({ ...review, taskId: `${taskClass}-${review.taskId}` }))
    )
  const { groups } = comparePanels(split, ['a', 'b'], 'c', caughtOnlyIn('feature'), settled)
  expect(groups).toHaveLength(3)
  for (const group of groups) {
    expect(group).toMatchObject({
      risk: 'high',
      counts: { families: 2, defects: 2, controls: 2 },
      onlyAdded: { count: group.taskClass === 'feature' ? 1 : 0, of: 2 },
      doubts: ['small-sample']
    })
  }
})

it('averages what a round of the added reviewer costs by issue family, and never guesses a charge', () => {
  const many = Array.from({ length: 9 }, (_, index) => ({
    ...cases[0],
    taskId: `task-${index}`,
    family: `family-${index}`
  }))
  const round = (armId: string, taskId: string, micros: string | null): ScoredReview => ({
    ...reviews[0],
    armId,
    taskId,
    findings: [],
    spend: micros === null ? null : { currency: 'USD', micros }
  })
  const compared = (chargeOf: (index: number) => string | null) =>
    comparePanels(
      many,
      ['a'],
      'c',
      many.flatMap(({ taskId }, index) => [
        round('a', taskId, '900000'),
        round('c', taskId, chargeOf(index))
      ]),
      settled
    ).added.perRound
  const known = compared((index) => String(100_000 + index * 10_000))
  expect(known.cost).toMatchObject({ currency: 'USD', estimate: 140_000, units: 9, exactUnits: 9 })
  expect(known.cost?.low).toBeGreaterThan(100_000)
  expect(known.cost?.high).toBeLessThan(180_000)
  expect(known.timeMs).toMatchObject({ estimate: 60_000, low: 60_000, high: 60_000 })

  const one = compared((index) => (index === 0 ? null : '100000'))
  expect(one.cost).toMatchObject({ exactUnits: 8, low: null, high: null })
  expect(compared(() => null).cost).toBeNull()

  // More cases of one issue are no new evidence.
  const repeated = many.map((item) => ({ ...item, family: 'family-0' }))
  const same = comparePanels(
    repeated,
    ['a'],
    'c',
    many.flatMap(({ taskId }) => [round('a', taskId, '1'), round('c', taskId, '5')]),
    settled
  )
  expect(same.added.perRound.cost).toMatchObject({ estimate: 5, units: 1, low: null, high: null })
})
