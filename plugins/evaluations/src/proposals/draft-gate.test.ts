import { describe, expect, it } from 'vitest'
import { diffArtifacts, type ArtifactChange } from '../evidence/artifact-changes'
import type { JsonValue } from '../evidence/canonical-digest'
import {
  CANDIDATE,
  CANDIDATE_ARTIFACT,
  digest,
  draft,
  gate,
  groupsOf,
  harmfulRuns,
  objective,
  objectiveDraft,
  OWNER,
  observation,
  PARENT,
  PARENT_ARTIFACT,
  PARENT_DIGEST,
  proposalFrom,
  repeated,
  signal,
  STORED_CANDIDATE,
  SUPPORT_POLICY,
  supportOf,
  ANALYST,
  COHORT
} from './proposal-fixtures'
import { findConfounders } from './confounders'
import { assessPatternSupport } from './pattern-support'
import { proposalSchema } from './proposal-record'

const refusal = (changes: Parameters<typeof gate>[0]): [string, string | null][] => {
  const result = gate(changes)
  expect(result.kind).toBe('refused')
  return result.kind === 'refused' ? result.reasons.map(({ code, subject }) => [code, subject]) : []
}
const { evidence } = observation('any')

it('makes one inactive proposal that cites only its own cohort, among unrelated costly runs', () => {
  const costly = repeated(20, 'costly', () => ({
    cohort: { ...COHORT, taskClass: 'documentation' },
    cost: { micros: 900_000, quality: 'reported' }
  }))
  const runs = [...harmfulRuns(), ...costly]
  const supported = groupsOf(runs)
    .map((group) => assessPatternSupport(group, findConfounders(group, 0.3), SUPPORT_POLICY))
    .filter(({ status }) => status === 'supported')
  expect(supported.map(({ cohort }) => cohort)).toEqual([COHORT])
  const proposal = proposalFrom({ support: supported[0] })
  expect(proposal).toMatchObject({
    status: 'draft',
    authorization: null,
    parent: PARENT,
    sources: [
      {
        state: 'current',
        inputRevision: PARENT_DIGEST,
        tasks: { present: 12, absent: 40, unknown: 0 },
        contraryRunIds: ['run-clean-0', 'run-clean-1']
      }
    ]
  })
  expect(proposal.sources[0]?.runIds).toHaveLength(12)
  expect(JSON.stringify(proposal)).not.toContain('costly')
  expect(proposal.hypothesis.falsifiers).not.toEqual([])
  expect(proposalSchema.parse(proposal)).toEqual(proposal)
})

describe('weak evidence leaves an observation', () => {
  it('when the pattern has no support', () => {
    const support = supportOf(harmfulRuns().slice(6))
    expect(gate({ support })).toEqual({ kind: 'observation', reasons: support.reasons })
  })

  it('when the runs used another or a mixed input revision', () => {
    const older = {
      ...PARENT.configuration,
      contextPolicy: { id: 'p', revision: 1, digest: digest('9') }
    }
    for (const affected of [100, 5]) {
      const support = supportOf(
        harmfulRuns().map((run, index) =>
          index < affected ? { ...run, inputRevision: older } : run
        )
      )
      expect(gate({ support })).toMatchObject({
        kind: 'observation',
        reasons: [{ code: 'evidence_from_other_revision' }]
      })
    }
  })
})

describe('unbounded or unfalsifiable drafts', () => {
  it.each([
    ['falsifier_missing', { ...draft(), hypothesis: { ...draft().hypothesis, falsifiers: [] } }],
    ['falsifier_missing', { ...draft(), hypothesis: { ...draft().hypothesis, falsifiers: [' '] } }],
    ['sample_missing', { ...draft(), minimumUnits: undefined }],
    ['spend_limit_missing', { ...draft(), spendLimitMicros: 0 }],
    ['change_unbounded', { ...draft(), change: undefined }],
    [
      'change_unbounded',
      { ...draft(), change: { kind: 'objective', objective: objective({ allowedChanges: [] }) } }
    ],
    ['draft_invalid', { ...draft(), proposer: { kind: 'user', id: 'someone-else' } }]
  ])('%s', (code, value) => {
    expect(refusal({ draft: value }).map(([found]) => found)).toEqual([code])
  })
})

describe('direct changes', () => {
  const withCandidate = (changes: Partial<typeof CANDIDATE>, edits?: ArtifactChange[]) =>
    draft({
      change: {
        kind: 'direct',
        changeKind: 'reviewer',
        candidate: { ...CANDIDATE, ...changes },
        changes: edits ?? diffArtifacts(PARENT_ARTIFACT, CANDIDATE_ARTIFACT)
      }
    })

  it('refuses a capability the parent lacks', () => {
    const capabilities = ['read-files', 'network']
    expect(refusal({ draft: withCandidate({ capabilities }) })).toEqual([
      ['capability_requested', 'network']
    ])
  })

  it('refuses a declared diff that is not the real one, and an empty one', () => {
    expect(refusal({ draft: withCandidate({}, []) })).toEqual([['diff_mismatch', CANDIDATE.id]])
    expect(refusal({ candidate: null })).toEqual([['candidate_artifact_missing', CANDIDATE.id]])
    expect(
      refusal({
        draft: withCandidate({}, []),
        candidate: { ...STORED_CANDIDATE, artifact: PARENT_ARTIFACT }
      })
    ).toEqual([['empty_change', CANDIDATE.id]])
  })

  it('refuses to touch a protected part, however it is declared', () => {
    const weaker: JsonValue = {
      stages: [{ id: 'review', prompt: 'Review the change.', gate: { kind: 'none' } }]
    }
    expect(
      refusal({
        candidate: { ...STORED_CANDIDATE, artifact: weaker },
        draft: withCandidate({}, diffArtifacts(PARENT_ARTIFACT, weaker))
      })
    ).toEqual([['protected_path_changed', '/stages/id=review/gate/kind']])
  })

  it('refuses a context policy smuggled in with another change', () => {
    const configuration = {
      ...CANDIDATE.configuration,
      contextPolicy: { id: 'policy', revision: 1, digest: digest('9') }
    }
    expect(refusal({ draft: withCandidate({ configuration }) })).toEqual([
      ['change_kind_mismatch', CANDIDATE.id]
    ])
  })

  it('refuses a draft made for an expired parent', () => {
    const current = {
      ...PARENT,
      configuration: {
        ...PARENT.configuration,
        definition: { id: 'feature', revision: 2, digest: digest('8') }
      }
    }
    expect(refusal({ parent: { current, artifact: PARENT_ARTIFACT } })).toEqual([
      ['parent_changed', PARENT.id],
      ['parent_mismatch', CANDIDATE.id]
    ])
  })
})

it('refuses sealed or claimed evidence, another cohort and a proposer as reviewer', () => {
  const cited = [
    { ...evidence, id: 'holdout-case', partition: 'holdout' as const },
    { ...evidence, id: 'unrecorded', partition: null },
    { ...evidence, id: 'claim', origin: 'worker-claim' as const }
  ]
  const cohort = { ...COHORT, risk: 'low' }
  expect(
    refusal({
      evidence: cited,
      draft: draft({
        evidenceIds: ['holdout-case', 'unrecorded', 'claim', 'invented'],
        cohort,
        reviewer: ANALYST
      })
    })
  ).toEqual([
    ['reviewer_is_proposer', ANALYST.id],
    ['cohort_mismatch', null],
    ['sealed_evidence', 'holdout-case'],
    ['sealed_evidence', 'unrecorded'],
    ['worker_claim', 'claim'],
    ['evidence_unknown', 'invented']
  ])
})

describe('objectives', () => {
  it('accepts a goal for the same failure without saying how to reach it', () => {
    const result = proposalFrom({ draft: objectiveDraft(), candidate: null })
    expect(result.links.objectiveDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(result.sources[0]?.runIds).toHaveLength(12)
  })

  it('refuses one that drifts from its proposal or drops a protection', () => {
    expect(
      refusal({
        draft: objectiveDraft({
          proposalId: 'proposal-2',
          baseline: { ...PARENT, capabilities: ['read-files', 'network'] },
          protectedPaths: [],
          limits: { ...objective().limits, costMicros: 1_001, deadlineAt: 1 }
        })
      })
    ).toEqual([
      ['objective_mismatch', 'proposalId'],
      ['objective_exceeds_spend_limit', null],
      ['protected_path_dropped', '/stages/*/gate'],
      ['deadline_passed', null],
      ['capability_requested', 'network']
    ])
    const speed = objective().metrics.map((metric) => ({ ...metric, id: 'speed' }))
    expect(refusal({ draft: objectiveDraft({ targetMetricId: 'speed', metrics: speed }) })).toEqual(
      [['objective_mismatch', 'targetMetricId']]
    )
  })
})

it('turns a product code idea into an issue draft with nothing to try', () => {
  const change = { kind: 'product-code' as const, issueDraft: { title: 'Fence', body: 'Details' } }
  expect(proposalFrom({ draft: draft({ change }) }).trialIdentity).toBeNull()
})

it('records what the analysis found, so counterexamples and confounders can not be left out', () => {
  const runs = harmfulRuns().map((run, index) => ({
    ...run,
    component: index < 6 ? 'relay' : 'ui'
  }))
  const { confounders, sources } = proposalFrom({ support: supportOf(runs) })
  expect(confounders.map(({ dimension }) => dimension)).toEqual(['component', 'component'])
  expect(sources[0]?.contraryRunIds).toHaveLength(2)
  const seen = harmfulRuns().map((run) => ({ ...run, signals: [signal('present')] }))
  expect(gate({ support: supportOf(seen) }).kind).toBe('observation')
})

describe('what the host knows wins over what a draft says', () => {
  it('finds a capability that the draft does not mention', () => {
    const candidate = { ...STORED_CANDIDATE, capabilities: ['read-files', 'network'] }
    expect(refusal({ candidate })).toEqual([['capability_requested', 'network']])
  })

  it('refuses a digest that belongs to another artifact', () => {
    const candidate = { ...STORED_CANDIDATE, definitionDigest: digest('7') }
    expect(refusal({ candidate })).toEqual([['candidate_digest_mismatch', CANDIDATE.id]])
  })

  it('refuses an objective in the name of someone else', () => {
    expect(refusal({ draft: objectiveDraft({ author: OWNER }) })).toEqual([
      ['objective_mismatch', 'author']
    ])
  })
})

it('refuses an objective that may change everything', () => {
  const allowedChanges = [{ kind: 'stage' as const, path: '/*' }]
  expect(refusal({ draft: objectiveDraft({ allowedChanges }) })).toEqual([
    ['change_unbounded', '/*']
  ])
})
