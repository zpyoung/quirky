import { describe, expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import { approvalProblems, assessExposure, type Approval } from './approval-checks'
import {
  approve,
  CANDIDATE,
  COHORT,
  deployment,
  GRACE,
  PRIOR,
  PROVIDERS,
  selection,
  sha,
  START
} from './deployment-fixtures'
import type { Deployment, SelectionState } from './deployment-record'

const evaluator: Actor = { kind: 'plugin', id: 'evaluator' }
const codes = (
  approvals: Approval[],
  change: {
    deployment?: Deployment
    selection?: SelectionState
    phase?: Approval['phase']
    notBefore?: number
  } = {}
) =>
  approvalProblems({
    deployment,
    phase: 'limited',
    evaluators: [evaluator],
    selection,
    notBefore: null,
    now: START,
    ...change,
    approvals
  }).map(({ code }) => code)
const review = approve('limited', 'review')
const owner = approve('limited', 'owner')

describe('approvals', () => {
  it('accepts an independent review with an owner approval, and a duplicate changes nothing', () => {
    expect(codes([review, owner])).toEqual([])
    expect(codes([review, owner, { ...owner, id: 'again' }])).toEqual([])
  })

  it('counts one person twice as one approval', () => {
    expect(codes([review, { ...review, id: 'again' }])).toEqual(['owner_approval_missing'])
    expect(codes([review, { ...owner, actor: review.actor }])).toEqual(['review_not_independent'])
  })

  it.each([
    ['approval_expired', { expiresAt: START }],
    ['approval_from_future', { grantedAt: START + 1 }],
    ['approval_other_subject', { subjectDigest: sha('9') }],
    ['approver_is_author', { actor: { kind: 'user', id: 'author' } }],
    ['approver_is_evaluator', { actor: evaluator }],
    ['owner_is_not_a_user', { actor: { kind: 'agent', id: 'assistant' } }]
  ] satisfies [string, Partial<Approval>][])('refuses an owner approval: %s', (code, change) => {
    expect(codes([review, { ...owner, ...change }])).toEqual(['owner_approval_missing', code])
  })

  it('does not reuse an approval for another phase or from before the evidence', () => {
    expect(codes([review, owner], { phase: 'promotion' })).toEqual([
      'review_approval_missing',
      'owner_approval_missing'
    ])
    expect(
      codes([approve('promotion', 'review'), approve('promotion', 'owner')], {
        phase: 'promotion',
        notBefore: START
      })
    ).toContain('approval_before_evidence')
  })

  it('keeps blocking after any rejection, whoever approves later', () => {
    const rejected = approve('shadow', 'owner', { id: 'no', decision: 'rejected', expiresAt: 1 })
    expect(codes([rejected, review, owner])).toEqual(['approval_rejected'])
  })

  it('refuses a changed parent, an occupied cohort and an added capability', () => {
    const edited = { ...selection, active: { ...PRIOR, contextPolicy: null } }
    expect(codes([review, owner], { selection: edited })).toEqual(['parent_changed'])
    const occupied = { ...selection, trialDeploymentId: 'deployment-2' }
    expect(codes([review, owner], { selection: occupied })).toEqual(['cohort_occupied'])
    const wider = {
      ...deployment,
      candidate: { ...deployment.candidate, capabilities: ['read', 'network'] }
    }
    expect(
      codes([approve('limited', 'review', {}, wider), approve('limited', 'owner', {}, wider)], {
        deployment: wider
      })
    ).toEqual(['capability_added'])
  })
})

describe('live exposure gate', () => {
  const live: Parameters<typeof assessExposure>[0] = {
    killSwitch: false,
    projectOptedOut: false,
    deployment,
    phase: 'limited',
    approvals: [review, owner],
    evaluators: [evaluator],
    evidenceAt: START - GRACE,
    promotedAt: null,
    selection: { ...selection, trialDeploymentId: deployment.id },
    providers: PROVIDERS,
    cohort: COHORT,
    now: START
  }
  const reasons = (change: Partial<typeof live>) => {
    const decision = assessExposure({ ...live, ...change })
    return decision.allowed ? 'allowed' : decision.reasons.map(({ code }) => code)
  }
  const unreachable = {
    deployment: null,
    approvals: null,
    evaluators: null,
    evidenceAt: null,
    selection: null
  }

  it('allows only the approved, selected candidate in its own cohort', () => {
    expect(reasons({})).toBe('allowed')
    expect(reasons({ cohort: { ...COHORT, risk: 'low' } })).toEqual(['cohort_mismatch'])
    expect(reasons({ cohort: null })).toEqual(['cohort_unknown'])
    expect(reasons({ selection })).toEqual(['candidate_not_selected'])
    expect(reasons({ approvals: [review] })).toEqual(['owner_approval_missing'])
    expect(reasons({ now: owner.expiresAt })).toContain('approval_expired')
    expect(reasons({ evidenceAt: START })).toContain('approval_before_evidence')
    expect(reasons({ providers: sha('9') })).toEqual(['provider_drift'])
    expect(reasons({ providers: null })).toEqual(['provider_unknown'])
  })

  it('judges a promotion by the approvals that were valid when it was recorded', () => {
    const grants = [approve('promotion', 'review'), approve('promotion', 'owner')]
    const promotion = {
      phase: 'promoted' as const,
      approvals: grants,
      selection: { ...selection, active: CANDIDATE },
      promotedAt: START,
      now: owner.expiresAt
    }
    const renewed = grants.map((entry) => ({ ...entry, grantedAt: START + 1 }))
    expect(reasons(promotion)).toBe('allowed')
    expect(reasons({ ...promotion, promotedAt: owner.expiresAt })).toContain('approval_expired')
    expect(reasons({ ...promotion, approvals: renewed })).toContain('approval_from_future')
    expect(reasons({ ...promotion, approvals: [review, owner] })).toContain(
      'owner_approval_missing'
    )
    expect(reasons({ ...promotion, promotedAt: null })).toEqual(['record_unreadable'])
    expect(reasons({ ...promotion, providers: sha('9') })).toEqual(['provider_drift'])
    expect(reasons({ ...promotion, killSwitch: true })).toEqual(['kill_switch'])
    expect(reasons({ ...promotion, selection })).toEqual(['candidate_not_selected'])
  })

  it('switches off at once while nothing else can be read', () => {
    expect(reasons({ ...unreachable, killSwitch: true })).toEqual(['kill_switch'])
    expect(reasons({ killSwitch: null })).toEqual(['kill_switch_unknown'])
    expect(reasons({ projectOptedOut: true })).toEqual(['project_opted_out'])
    expect(reasons({ projectOptedOut: null })).toEqual(['project_opt_out_unknown'])
  })

  it('falls back to observing in shadow, after a rollback and with unreadable records', () => {
    expect(assessExposure({ ...live, ...unreachable })).toMatchObject({
      allowed: false,
      fallback: 'observe'
    })
    expect(reasons({ phase: 'shadow' })).toEqual(['deployment_not_live'])
    expect(reasons({ phase: 'rolling-back' })).toEqual(['deployment_not_live'])
  })
})
