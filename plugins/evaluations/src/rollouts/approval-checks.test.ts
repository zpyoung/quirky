import { describe, expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import { approvalProblems, type Approval } from './approval-checks'
import { approve, deployment, PRIOR, selection, sha, START } from './deployment-fixtures'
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
