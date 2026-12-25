import { expect, it } from 'vitest'
import { AS_OF, observation, repeated, snapshotOf, WINDOW } from './proposal-fixtures'
import {
  snapshotDigest,
  usableObservations,
  windowSnapshot,
  type AnalysisSnapshot,
  type RunObservation
} from './run-observation'

const { evidence } = observation('any')
const usableIds = (snapshot: AnalysisSnapshot): string[] =>
  usableObservations(snapshot, WINDOW).usable.map(({ observationId }) => observationId)
const reasonFor = (changes: Partial<RunObservation>): string[] =>
  usableObservations(snapshotOf([observation('one', changes)]), WINDOW).excluded.map(
    ({ reason }) => reason
  )

it('keeps out runs a proposer may not see or that prove nothing', () => {
  for (const partition of ['validation', 'holdout', null] as const) {
    expect(reasonFor({ evidence: { ...evidence, partition } })).toEqual(['sealed_evidence'])
  }
  expect(reasonFor({ evidence: { ...evidence, origin: 'worker-claim' } })).toEqual(['worker_claim'])
  expect(reasonFor({ evidence: { ...evidence, nature: 'simulated' } })).toEqual([
    'simulated_evidence'
  ])
  expect(reasonFor({ evidence: { ...evidence, partition: 'development' } })).toEqual([])
})

it('uses a fixed window and nothing learned after the snapshot', () => {
  expect(reasonFor({ startedAt: WINDOW.to })).toEqual(['outside_window'])
  expect(reasonFor({ startedAt: WINDOW.from })).toEqual([])
  expect(reasonFor({ outcome: { status: 'failed', observedAt: AS_OF + 1 } })).toEqual([
    'after_snapshot'
  ])
})

it('counts a repeated record once and trusts neither of two that disagree', () => {
  const run = observation('one')
  expect(usableIds(snapshotOf([run, run]))).toEqual(['observation-one'])
  const contradiction = { ...run, outcome: { status: 'failed' as const, observedAt: 1_200 } }
  expect(usableIds(snapshotOf([run, contradiction]))).toEqual([])
  const secondReading = { ...contradiction, observationId: 'observation-two' }
  expect(usableIds(snapshotOf([run, secondReading, observation('three')]))).toEqual([
    'observation-three'
  ])
})

it('gives the same digest whatever the order, read time or sealed runs', () => {
  const runs = repeated(3, 'run')
  const before = snapshotDigest(snapshotOf(runs))
  const sealed = observation('sealed', { evidence: { ...evidence, partition: 'holdout' } })
  expect(snapshotDigest(snapshotOf([sealed, ...runs.toReversed()], { asOf: AS_OF + 5 }))).toBe(
    before
  )
  expect(snapshotDigest(snapshotOf(runs.slice(1)))).not.toBe(before)
  expect(
    snapshotDigest(snapshotOf(runs, { sources: [{ id: 'runs', coverage: 'partial' }] }))
  ).not.toBe(before)
})

it('changes the digest when a run that was still open settles', () => {
  const late = observation('late', { outcome: { status: 'failed', observedAt: AS_OF + 1 } })
  const digestAt = (asOf: number): string => snapshotDigest(snapshotOf([late], { asOf }))
  expect(digestAt(AS_OF)).not.toBe(digestAt(AS_OF + 1))
  expect(digestAt(AS_OF)).not.toBe(snapshotDigest(snapshotOf([])))
})

it('narrows a snapshot to its window without changing what counts there', () => {
  const again = observation('again', { taskId: 'task-one', attempt: 2, startedAt: 6_000 })
  // it claims the ID of a run in the window, so neither can be trusted
  const impostor = observation('three', { taskId: 'task-other', startedAt: 7_000 })
  const runs = [observation('one'), again, observation('two'), observation('three'), impostor]
  const narrowed = windowSnapshot(
    snapshotOf([...runs, observation('later', { startedAt: 8_000 })]),
    WINDOW
  )
  expect(narrowed.observations).toEqual(runs)
  expect(usableIds(narrowed).sort()).toEqual([
    'observation-again',
    'observation-one',
    'observation-two'
  ])
})
