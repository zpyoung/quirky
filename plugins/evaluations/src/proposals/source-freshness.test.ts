import { expect, it } from 'vitest'
import {
  COHORT,
  digest,
  draft,
  harmfulRuns,
  observation,
  PARENT,
  proposalFrom,
  snapshotOf,
  supportOf
} from './proposal-fixtures'
import type { AnalysisSnapshot, RunObservation } from './run-observation'
import { reconcileSources } from './source-freshness'

const proposal = proposalFrom()
const judge = (snapshot: AnalysisSnapshot, subject = proposal) => {
  const { proposal: result, reasons } = reconcileSources(subject, snapshot)
  return {
    states: result.sources.map(({ state }) => state),
    codes: reasons.map(({ code }) => code),
    result
  }
}
const withFirst = (changes: Partial<RunObservation>): AnalysisSnapshot =>
  snapshotOf(harmfulRuns().map((run, index) => (index === 0 ? { ...run, ...changes } : run)))

it('leaves the proposal alone on the same snapshot and when unrelated runs arrive', () => {
  expect(judge(snapshotOf(harmfulRuns())).result).toBe(proposal)
  expect(judge(snapshotOf([...harmfulRuns(), observation('later')])).result).toBe(proposal)
})

it('marks a source stale when a run is gone, sealed or was pinned to something else', () => {
  const { evidence } = observation('missed-0')
  const configuration = {
    ...PARENT.configuration,
    definition: { id: 'feature', revision: 2, digest: digest('8') }
  }
  const cases: [AnalysisSnapshot, string][] = [
    [snapshotOf(harmfulRuns().slice(1)), 'run_removed'],
    [withFirst({ evidence: { ...evidence, partition: 'holdout' } }), 'run_removed'],
    [withFirst({ model: 'model-a-2' }), 'model_changed'],
    [withFirst({ outcome: { status: 'succeeded', observedAt: 1_200 } }), 'measurement_changed'],
    [withFirst({ inputRevision: configuration }), 'input_revision_changed']
  ]
  for (const [snapshot, code] of cases) {
    expect(judge(snapshot)).toMatchObject({ states: ['stale'], codes: [code, 'evidence_stale'] })
  }
})

it('marks a source stale once the cohort has moved to a new model', () => {
  const newer = observation('newer', { startedAt: 2_000, model: 'model-c' })
  const stillUsed = observation('still-used', { startedAt: 2_100 })
  expect(judge(snapshotOf([...harmfulRuns(), newer])).codes).toEqual([
    'model_replaced',
    'evidence_stale'
  ])
  expect(judge(snapshotOf([...harmfulRuns(), newer, stillUsed])).states).toEqual(['current'])
})

it('lets a source count again after a truncated read, and never by itself', () => {
  const truncated = snapshotOf(harmfulRuns().slice(1), {
    sources: [{ id: 'runs', coverage: 'partial' }]
  })
  const hidden = judge(truncated)
  expect(hidden).toMatchObject({ states: ['stale'], codes: ['run_not_found', 'evidence_stale'] })
  expect(judge(truncated, hidden.result).result).toBe(hidden.result)
  expect(judge(snapshotOf(harmfulRuns()), hidden.result).states).toEqual(['current'])
})

it('notices a new model in a cohort of mixed risk', () => {
  const runs = harmfulRuns().map((run, index) =>
    index % 2 === 0 ? { ...run, cohort: { ...COHORT, risk: 'low' } } : run
  )
  const support = supportOf(runs, { groupBy: [] })
  const mixed = proposalFrom({ support, draft: draft({ cohort: support.cohort }) })
  expect(mixed.cohort.risk).toBe('mixed')
  const newer = observation('newer', { startedAt: 2_000, model: 'model-c' })
  expect(judge(snapshotOf([...runs, newer]), mixed).codes).toContain('model_replaced')
})
