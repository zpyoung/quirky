import { describe, expect, it } from 'vitest'
import {
  COHORT,
  failed,
  harmfulRuns,
  observation,
  repeated,
  signal,
  snapshotOf,
  supportOf,
  TASK_SUCCESS
} from './proposal-fixtures'
import type { PatternSupport } from './pattern-support'
import type { RunObservation } from './run-observation'

const renamed = (run: RunObservation): RunObservation => ({
  ...run,
  observationId: `${run.observationId}-b`,
  runId: `${run.runId}-b`,
  taskId: `${run.taskId}-b`
})
const present = { signals: [signal('present')] }
const codes = ({ reasons }: PatternSupport): string[] => reasons.map(({ code }) => code)
const benignRetry = [
  ...repeated(60, 'retried', (index) => ({
    ...present,
    ...(index < 6 ? { outcome: failed } : {})
  })),
  ...repeated(40, 'direct', (index) => (index < 4 ? { outcome: failed } : {}))
]

it('supports the rare harmful pattern and not the common benign one', () => {
  const harmful = supportOf(harmfulRuns())
  expect(harmful).toMatchObject({
    status: 'supported',
    tasks: { present: 12, absent: 40 },
    outcomes: { present: { failed: 12 }, absent: { failed: 2 } },
    effect: { relation: 'worse' }
  })
  expect(harmful.contraryRunIds).toEqual(['run-clean-0', 'run-clean-1'])
  const benign = supportOf(benignRetry)
  expect(benign).toMatchObject({ status: 'observation', tasks: { present: 60, absent: 40 } })
  expect(benign.contraryRunIds).toHaveLength(58)
  expect(codes(benign)).toEqual(['effect_uncertain'])
})

it('finds waste in runs that all succeeded, and cites runs by their cost', () => {
  const waste = [
    ...repeated(12, 'wasteful', (index) => ({
      ...present,
      cost: { micros: index === 0 ? 900 : 9_000 + index, quality: 'reported' }
    })),
    ...repeated(12, 'lean', (index) => ({ cost: { micros: 1_000 + index, quality: 'reported' } }))
  ]
  const metric = {
    ...TASK_SUCCESS,
    id: 'cost',
    unit: 'usd-micros',
    direction: 'minimize' as const,
    category: 'cost' as const,
    tolerance: 100,
    range: { min: 0, max: 10_000 }
  }
  const support = supportOf(waste, {}, { metric })
  expect(support.status).toBe('supported')
  expect(support.supportingRunIds).toHaveLength(11)
  expect(support.contraryRunIds).toEqual(['run-wasteful-0'])
  // without a ceiling one unseen runaway task could outweigh all of it
  const uncapped = { ...metric, range: null }
  expect(codes(supportOf(waste, {}, { metric: uncapped }))).toEqual(['effect_uncertain'])
  const unpriced = waste.map((run, index) =>
    index === 3 ? { ...run, cost: { micros: null, quality: 'unavailable' as const } } : run
  )
  expect(codes(supportOf(unpriced, {}, { metric }))).toEqual(['effect_uncertain'])
  expect(codes(supportOf(waste, {}, { metric: { ...metric, unit: 'ms' } }))).toEqual([
    'metric_not_observed'
  ])
})

describe('thin or biased evidence stays an observation', () => {
  it.each<[string, RunObservation[], string]>([
    ['too few tasks with the pattern', harmfulRuns().slice(6), 'too_few_tasks'],
    ['no tasks without it', harmfulRuns().slice(0, 12), 'too_few_tasks'],
    [
      'many tasks of one issue family',
      harmfulRuns().map((run, index) => (index < 12 ? { ...run, familyId: 'family' } : run)),
      'too_few_tasks'
    ],
    [
      'most outcomes still open',
      harmfulRuns().map((run, index) =>
        index % 3 === 0
          ? run
          : { ...run, outcome: { status: 'pending' as const, observedAt: null } }
      ),
      'coverage_below_minimum'
    ],
    [
      'an unrecorded risk',
      harmfulRuns().map((run) => ({ ...run, cohort: { ...COHORT, risk: null } })),
      'cohort_unknown'
    ]
  ])('%s', (_name, runs, code) => {
    const support = supportOf(runs, { groupBy: [] })
    expect(support.status).toBe('observation')
    expect(codes(support)).toContain(code)
  })

  it('a feed that was cut short, or no feed at all', () => {
    for (const sources of [[{ id: 'runs', coverage: 'partial' as const }], []]) {
      const support = supportOf(harmfulRuns(), { snapshot: snapshotOf(harmfulRuns(), { sources }) })
      expect(codes(support)).toEqual(['sources_incomplete'])
    }
  })

  it('tasks whose exposure is unknown count against the claim on both sides', () => {
    const unknown = repeated(12, 'unread', () => ({ signals: [] }))
    const support = supportOf([...harmfulRuns(), ...unknown], {}, { minimumCoverage: 0 })
    expect(support.status).toBe('observation')
    expect(codes(support)).toEqual(['effect_uncertain'])
  })
})

it('asks for more evidence when more patterns or groups were tried', () => {
  const runs = [
    ...repeated(10, 'missed', (index) => ({
      ...present,
      ...(index < 7 ? { outcome: failed } : {})
    })),
    ...repeated(40, 'clean')
  ]
  expect(supportOf(runs, {}, { patternsExamined: 1 }).status).toBe('supported')
  expect(codes(supportOf(runs, {}, { patternsExamined: 1_000 }))).toEqual(['effect_uncertain'])
})

it('lists a likely confounder, and stops when one explains the whole split', () => {
  const withModel = (share: number): RunObservation[] =>
    harmfulRuns().map((run, index) => ({
      ...run,
      model: index < 12 * share ? 'model-b' : 'model-a',
      toolVersion: null
    }))
  const partly = supportOf(withModel(0.5))
  expect(partly.status).toBe('supported')
  expect(partly.confounders).toContainEqual({
    dimension: 'model',
    kind: 'imbalanced',
    value: 'model-b',
    presentShare: 0.5,
    absentShare: 0,
    explainsSplit: false
  })
  expect(partly.confounders).toContainEqual(
    expect.objectContaining({ dimension: 'toolVersion', kind: 'unmeasured' })
  )
  const wholly = supportOf(withModel(1))
  expect(wholly.status).toBe('observation')
  expect(wholly.reasons[0]).toMatchObject({ code: 'confounder_explains_split', subject: 'model' })
})

it('counts all tasks without a recorded family as one unit, and says so', () => {
  const runs = harmfulRuns().map((run) => ({ ...run, familyId: null }))
  const support = supportOf([...runs, observation('extra')])
  expect(support.status).toBe('observation')
  expect(support.reasons).toMatchObject([
    { code: 'too_few_tasks', subject: 'present' },
    { code: 'too_few_tasks', subject: 'absent' },
    { code: 'effect_uncertain' },
    { code: 'unrecorded_families_count_as_one', subject: '52' }
  ])
  const partly = supportOf([...harmfulRuns(), ...runs.slice(0, 3).map(renamed)])
  expect(codes(partly)).toEqual(['harm_supported', 'unrecorded_families_count_as_one'])
  expect(partly.effect?.delta.samples).toBe(13)
})

it('takes an impossible amount as unknown, not as proof', () => {
  const metric = {
    ...TASK_SUCCESS,
    id: 'cost',
    unit: 'usd-micros',
    direction: 'minimize' as const,
    category: 'cost' as const,
    range: { min: 0, max: 1_000 }
  }
  const runs = [
    ...repeated(20, 'odd', (index) => ({
      ...present,
      cost: { micros: index === 0 ? 1_000_000 : 0, quality: 'reported' }
    })),
    ...repeated(20, 'plain', () => ({ cost: { micros: 0, quality: 'reported' } }))
  ]
  expect(codes(supportOf(runs, {}, { metric }))).toEqual(['effect_uncertain'])
})

it('does not rule out a confounder that is recorded on one side only', () => {
  const runs = harmfulRuns().map((run, index) => (index < 12 ? { ...run, model: null } : run))
  expect(supportOf(runs).reasons[0]).toMatchObject({
    code: 'confounder_explains_split',
    subject: 'model'
  })
})
