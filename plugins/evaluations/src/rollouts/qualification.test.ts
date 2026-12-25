import { expect, it } from 'vitest'
import {
  CANDIDATE,
  configuration,
  deployment,
  holdoutQualification,
  qualification,
  sha,
  START,
  verdictFor
} from './deployment-fixtures'
import type { Deployment } from './deployment-record'
import { qualificationProblems, type QualificationEvidence } from './qualification'

const search: Deployment = { ...deployment, origin: 'search' }
const codes = (
  record: Deployment,
  evidence: QualificationEvidence,
  change: Partial<QualificationEvidence> = {}
) =>
  qualificationProblems({ deployment: record, now: START, ...evidence, ...change }).map(
    ({ code }) => code
  )
const { verdict } = holdoutQualification

it('qualifies a direct change on validation and a searched one on an untouched holdout', () => {
  expect(codes(deployment, qualification)).toEqual([])
  expect(codes(search, holdoutQualification)).toEqual([])
})

it('refuses a search winner that only has validation results', () => {
  const validation = { ...verdict, basis: { ...verdict.basis, partition: 'validation' as const } }
  expect(codes(search, holdoutQualification, { verdict: validation })).toEqual(['holdout_required'])
})

it('refuses a candidate changed after qualification, in its definition or its handoff policy', () => {
  for (const changed of [configuration('e', 'd'), configuration('c', 'e')]) {
    const record = {
      ...search,
      candidate: { ...search.candidate, configuration: changed }
    }
    expect(codes(record, holdoutQualification)).toEqual([
      'candidate_changed',
      'candidate_not_shortlisted'
    ])
  }
})

it('refuses an exposed, reused or untracked holdout', () => {
  const [use] = holdoutQualification.holdoutUses
  const exposed = { ...use, exposedTo: [{ kind: 'agent' as const, id: 'proposer' }] }
  const rejectedEarlier = { ...use, verdictId: 'verdict-0', candidateDigest: sha('9') }
  const withUses = (holdoutUses: QualificationEvidence['holdoutUses']) =>
    codes(search, holdoutQualification, { holdoutUses })
  expect(withUses([exposed])).toEqual(['holdout_exposed'])
  expect(withUses([rejectedEarlier, use])).toEqual(['holdout_reused'])
  expect(withUses([])).toEqual(['holdout_use_unrecorded'])
  expect(withUses(null)).toEqual(['holdout_history_unknown'])
})

it('holds a shortlisted candidate to the holdout rules when its record says direct', () => {
  const validation = { ...verdict, basis: { ...verdict.basis, partition: 'validation' as const } }
  expect(codes(deployment, qualification, { verdict: validation })).toEqual([
    'holdout_required',
    'shortlist_missing',
    'holdout_use_unrecorded'
  ])
})

it('needs the shortlist that was frozen before the final check', () => {
  const { shortlist } = holdoutQualification
  expect(codes(search, holdoutQualification, { shortlist: null })).toEqual(['shortlist_missing'])
  expect(
    codes(search, holdoutQualification, {
      shortlist: { ...shortlist, frozenAt: verdict.startedAt }
    })
  ).toEqual(['shortlist_mismatch', 'shortlist_frozen_late'])
})

const base = verdictFor(CANDIDATE, { correct: 0.9, cost: 90 })
it.each([
  ['verdict_inconclusive', { outcome: 'inconclusive' }],
  ['evidence_simulated', { nature: 'simulated' }],
  ['provider_drift', { basis: { ...base.basis, providers: sha('9') } }],
  ['basis_unknown', { basis: { ...base.basis, environment: null } }],
  [
    'scoring_changed',
    { basis: { ...base.basis, scoring: { ...deployment.scoring, digest: sha('9') } } }
  ],
  [
    'verdict_other_cohort',
    { basis: { ...base.basis, cohort: { ...base.basis.cohort, risk: 'mixed' } } }
  ],
  ['partition_not_independent', { basis: { ...base.basis, partition: 'development' } }],
  ['verdict_other_parent', { baseline: { ...base.baseline, configurationDigest: sha('9') } }],
  ['constraint_unknown', { candidate: { ...base.candidate, constraints: [] } }],
  ['quality_not_shown', { effects: {} }],
  ['evaluator_is_author', { evaluator: { kind: 'agent', id: 'proposer' } }]
] satisfies [string, Partial<typeof base>][])('refuses %s', (code, change) => {
  expect(codes(deployment, qualification, { verdict: { ...base, ...change } })).toEqual([code])
})

it("judges quality by the deployment's margin, not by a looser one from the experiment", () => {
  const withDelta = (low: number, uncertainty = true) => ({
    ...base,
    effects: Object.fromEntries(
      Object.entries(base.effects).map(([id, effect]) => [
        id,
        {
          ...effect,
          delta: { ...effect.delta, uncertainty: uncertainty ? { low, high: 0.2 } : null }
        }
      ])
    )
  })
  const verdictCodes = (from: typeof base) => codes(deployment, qualification, { verdict: from })
  expect(verdictCodes(withDelta(-0.3))).toEqual([])
  expect(verdictCodes(withDelta(-0.31))).toEqual(['quality_not_shown'])
  expect(verdictCodes(withDelta(0, false))).toEqual(['quality_not_shown'])
})

it('refuses quality that was only measured, not shown to hold', () => {
  const effects = Object.fromEntries(
    Object.entries(base.effects).map(([id, effect]) => [id, { ...effect, noWorse: false }])
  )
  expect(codes(deployment, qualification, { verdict: { ...base, effects } })).toEqual([
    'quality_not_shown'
  ])
})

it('refuses missing evidence and a withdrawn dataset, and names the verdict it used', () => {
  expect(codes(deployment, qualification, { verdict: null })).toEqual(['verdict_missing'])
  expect(codes(deployment, qualification, { withdrawnDatasets: null })).toEqual([
    'dataset_status_unknown'
  ])
  expect(
    qualificationProblems({
      deployment,
      now: START,
      ...qualification,
      withdrawnDatasets: [sha('2')]
    })
  ).toEqual([{ code: 'dataset_withdrawn', subject: 'dataset', evidenceIds: ['verdict-1'] }])
})
