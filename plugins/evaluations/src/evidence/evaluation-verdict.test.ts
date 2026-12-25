import { compareCandidates } from '@quirky/plugin-sdk/objective-comparison'
import { expect, it } from 'vitest'
import {
  toComparisonCandidate,
  toMeasuredEffect,
  type EvaluationVerdict
} from './evaluation-verdict'
import {
  cohortKey,
  comparisonBasis,
  configurationDigest,
  isVisibleToProposers,
  toSdkMetric,
  type EvaluationMetric
} from './evidence-records'

import { boundedDeltaInterval } from './mean-interval'
import type { UnitRange } from './unit-range'

const digest = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: digest(character) })
const recall: EvaluationMetric = {
  id: 'recall',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
const arm = (character: string, value: number) => ({
  configurationDigest: digest(character),
  constraints: [{ id: 'permissions', status: 'passed' as const, reason: null }],
  measurements: {
    recall: { value, unit: 'share', uncertainty: null, samples: 40, reason: null, evidence: [] }
  }
})
const verdict: EvaluationVerdict = {
  version: 1,
  id: 'verdict-1',
  experimentId: 'experiment-1',
  planDigest: digest('1'),
  shortlistDigest: null,
  basis: {
    cohort: { projectKey: 'project', taskClass: 'concurrency', risk: 'high' },
    dataset: revision('dataset', '2'),
    partition: 'validation',
    scoring: revision('scoring', '3'),
    environment: digest('4'),
    providers: digest('5'),
    resourceLimits: digest('6')
  },
  nature: 'measured',
  origin: 'launched',
  outcome: 'eligible',
  candidate: arm('a', 0.9),
  baseline: arm('b', 0.8),
  effects: {},
  coverage: { units: 40, plannedPairs: 40, completePairs: 40, omittedPairs: 0 },
  reasons: [],
  evidenceIds: ['report-1'],
  evaluator: { kind: 'plugin', id: 'evaluator' },
  startedAt: 1,
  decidedAt: 2
}
const compare = (row: EvaluationVerdict) =>
  compareCandidates(
    {
      version: 1,
      id: 'frontier',
      revision: '1',
      basis: comparisonBasis(verdict.basis),
      constraints: ['permissions'],
      metrics: [toSdkMetric(recall)],
      uncertainty: 'supported-only'
    },
    [toComparisonCandidate(row, 'candidate', null), toComparisonCandidate(row, 'baseline', null)]
  ).rows.map(({ standing }) => standing)

it('compares both arms through the SDK, and only on an equal and recorded basis', () => {
  expect(compare(verdict)).toEqual(['frontier', 'dominated'])
  const drifted = { ...verdict, basis: { ...verdict.basis, providers: digest('7') } }
  const unrecorded = { ...verdict, basis: { ...verdict.basis, environment: null } }
  expect(compare(drifted)).toEqual(['not-comparable', 'not-comparable'])
  expect(compare(unrecorded)).toEqual(['not-comparable', 'not-comparable'])
})

it('identifies a configuration by content and by its context policy', () => {
  const pinned = { definition: revision('bug-fix', 'a'), contextPolicy: null }
  const renamed = { ...pinned, definition: { ...pinned.definition, id: 'copy', revision: 9 } }
  expect(configurationDigest(renamed)).toBe(configurationDigest(pinned))
  expect(configurationDigest({ ...pinned, contextPolicy: revision('fresh', 'b') })).not.toBe(
    configurationDigest(pinned)
  )
})

it('keeps unknown cohorts and unrecorded partitions out', () => {
  expect(cohortKey({ projectKey: 'project', taskClass: null, risk: 'high' })).toBeNull()
  expect(
    (['development', 'live', 'validation', 'holdout', null] as const).filter((partition) =>
      isVisibleToProposers({ partition })
    )
  ).toEqual(['development', 'live'])
})

it('claims an effect only when the whole interval supports it', () => {
  const effect = (tolerance: number, units: UnitRange[]) => {
    const { relation, noWorse } = toMeasuredEffect(
      { ...recall, tolerance },
      boundedDeltaInterval(units, 1, 0.025),
      []
    )
    return [relation, noWorse]
  }
  const units = (count: number, value: number): UnitRange[] =>
    Array.from({ length: count }, () => ({ low: value, high: value }))
  expect(effect(0.05, units(20, 1))).toEqual(['better', true])
  expect(effect(0.05, units(20, -1))).toEqual(['worse', false])
  expect(effect(0.05, units(20, 0))).toEqual(['uncertain', false])
  expect(effect(0.05, units(100, 0))).toEqual(['equal', true])
  expect(effect(0.05, [{ low: null, high: null }])).toEqual(['unknown', false])
})
