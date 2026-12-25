import { expect, it } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { scoreProblems, type DevelopmentScore } from './development-score'
import { digest, objectiveWith, scoreFor } from './search-scenario.fixture'

const candidate = digest('a')
const worker = { kind: 'agent' as const, id: 'session-1' }
const valid = scoreFor('attempt-1', candidate, { recall: 0.9, cost: 900 })
const problems = (changes: Partial<DevelopmentScore>) =>
  scoreProblems(
    objectiveWith(),
    { attemptId: 'attempt-1', candidateDigest: candidate, workers: [worker] },
    { ...valid, ...changes }
  )
const codes = (changes: Partial<DevelopmentScore>) => problems(changes).map(({ code }) => code)
const evidence = (changes: Partial<DevelopmentScore['evidence'][number]>) => ({
  evidence: [{ ...valid.evidence[0], ...changes }]
})
const recall = (changes: Partial<(typeof valid.result.measurements)[string]>) => ({
  result: {
    ...valid.result,
    measurements: {
      ...valid.result.measurements,
      recall: { ...valid.result.measurements.recall, ...changes }
    }
  }
})

it('refuses what a worker says about its own candidate', () => {
  expect(codes({})).toEqual([])
  expect(problems(evidence({ origin: 'worker-claim' }))).toEqual([
    decisionReason('evidence_not_independent', 'worker-claim', ['report-attempt-1'])
  ])
  expect(codes({ evaluator: worker })).toEqual(['evaluator_is_worker'])
  expect(codes({ evaluator: objectiveWith().author })).toEqual(['evaluator_is_proposer'])
})

it.each(['validation', 'holdout', 'live', null] as const)(
  'refuses evidence from the %s partition',
  (partition) => {
    expect(codes(evidence({ partition }))).toEqual(['evidence_not_development'])
  }
)

it('refuses results from other conditions', () => {
  expect(codes({ scoringDigest: digest('0') })).toEqual(['scoring_mismatch'])
  expect(codes({ developmentDigest: digest('0') })).toEqual(['development_cases_mismatch'])
  expect(codes({ environment: digest('0') })).toEqual(['environment_mismatch'])
  expect(codes({ baselineDigest: digest('0') })).toEqual(['baseline_mismatch'])
  expect(codes({ candidateDigest: digest('0') })).toEqual(['candidate_mismatch'])
})

it('refuses incomplete evidence and measurements that nothing listed supports', () => {
  expect(codes(evidence({ quality: 'partial' }))).toEqual(['evidence_incomplete'])
  expect(codes(recall({ evidence: [{ id: 'holdout-report', digest: null }] }))).toEqual([
    'measurement_evidence_unlisted'
  ])
  expect(codes(recall({ value: 1.2, uncertainty: null }))).toEqual(['value_out_of_range'])
  expect(codes(recall({ value: 0.9, uncertainty: { low: 0.95, high: 1 } }))).toEqual([
    'score_unreadable'
  ])
})
