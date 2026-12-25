import { expect, it } from 'vitest'
import type { MeanInterval } from '../evidence/mean-interval'
import { judgePromotion, type Promotion, type PromotionEvidence } from './behavior-criteria'

const between = (low: number, high: number): MeanInterval => ({
  estimate: (low + high) / 2,
  low,
  high,
  units: 12,
  exactUnits: 12,
  method: 'chernoff'
})
const all = (value: number | null) => ({ value, measured: { count: 12, of: 12 } })
const CRITERIA = {
  minFamilies: 5,
  maxIncompletePercent: 20,
  minRecallGain: 10,
  maxCleanFalsePositiveRise: 5,
  maxAddedMinutes: 2,
  maxAddedCostPercent: 50,
  maxWrongClaims: 10
}
const PASSING: PromotionEvidence = {
  doubts: [],
  families: 5,
  erasedCases: 0,
  earlierComparisons: 0,
  incompletePercent: 20,
  recall: between(0.11, 0.4),
  cleanFalsePositives: between(-0.2, 0.04),
  addedMs: all(120_000),
  addedCostPercent: all(50),
  wrongClaims: { count: 1, of: 10 }
}
const judge = (
  evidence: Partial<PromotionEvidence>,
  { cost = CRITERIA.maxAddedCostPercent }: { cost?: number | null } = {}
) =>
  judgePromotion(
    { cohort: 'agents', promotion: { ...CRITERIA, maxAddedCostPercent: cost } },
    { runner: 'sessions', purpose: 'shortlist' },
    { ...PASSING, ...evidence }
  )
const shown = ({ outcome, reasons }: Promotion) => [outcome, ...reasons]

it('meets every criterion at its limit', () => {
  const { outcome, criteria } = judge({})
  expect(outcome).toBe('met')
  expect(criteria.map(({ id, result }) => [id, result])).toEqual([
    ['recall', 'met'],
    ['clean-false-positives', 'met'],
    ['time', 'met'],
    ['cost', 'met'],
    ['wrong-claims', 'met']
  ])
})

it.each<[string, Partial<PromotionEvidence>, string[]]>([
  ['finds fewer defects', { recall: between(-0.4, -0.01) }, ['regressed']],
  ['raises more false alarms', { cleanFalsePositives: between(0.06, 0.4) }, ['regressed']],
  ['takes longer', { addedMs: all(120_001) }, ['regressed']],
  ['costs more', { addedCostPercent: all(50.1) }, ['regressed']],
  ['states more that is wrong', { wrongClaims: { count: 2, of: 19 } }, ['regressed']],
  ['may gain too little', { recall: between(0.05, 0.4) }, ['inconclusive', 'uncertain']],
  ['may lose', { recall: between(-0.1, 0.4) }, ['inconclusive', 'uncertain']],
  [
    'may raise more false alarms',
    { cleanFalsePositives: between(-0.2, 0.06) },
    ['inconclusive', 'uncertain']
  ],
  ['reported no time', { addedMs: all(null) }, ['inconclusive', 'not-measured']],
  [
    'left out the time of one round',
    { addedMs: { value: 1000, measured: { count: 11, of: 12 } } },
    ['inconclusive', 'not-measured']
  ],
  ['reported no cost', { addedCostPercent: all(null) }, ['inconclusive', 'not-measured']],
  ['made no claim', { wrongClaims: { count: 0, of: 0 } }, ['inconclusive', 'not-measured']],
  ['finished too few reviews', { incompletePercent: 20.1 }, ['inconclusive', 'incomplete-reviews']],
  ['was tried on too few families', { families: 4 }, ['inconclusive', 'few-families']],
  ['lost a case', { erasedCases: 1 }, ['inconclusive', 'erased-cases']],
  ['was compared before', { earlierComparisons: 1 }, ['inconclusive', 'earlier-comparison']],
  [
    'was stopped, whatever it lost',
    { doubts: ['small-sample', 'incomplete-rounds', 'not-ended'], recall: between(-0.4, -0.1) },
    ['inconclusive', 'small-sample', 'not-ended']
  ]
])('doesn’t meet the criteria when the second reviewer %s', (_name, evidence, expected) => {
  expect(shown(judge(evidence))).toEqual(expected)
})

it('leaves cost out only when the plan does', () => {
  const { outcome, criteria } = judge({ addedCostPercent: all(null) }, { cost: null })
  expect(outcome).toBe('met')
  expect(criteria.map(({ id }) => id)).not.toContain('cost')
})

it.each([
  ['scripted', 'recorded', 'shortlist', ['scripted']],
  ['people', 'recorded', 'shortlist', ['people']],
  ['agents', 'recorded', 'shortlist', ['recorded']],
  ['agents', 'sessions', 'search', ['development']],
  ['scripted', 'recorded', 'search', ['scripted', 'development']]
] as const)(
  'judges no %s reviews that were %s for %s, however good',
  (cohort, runner, purpose, reasons) => {
    const judged = judgePromotion({ cohort, promotion: CRITERIA }, { runner, purpose }, PASSING)
    expect(shown(judged)).toEqual(['not-judged', ...reasons])
    expect(judged.criteria).toHaveLength(5)
  }
)
