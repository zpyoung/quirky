import { describe, expect, it } from 'vitest'
import type {
  WorkflowRunState,
  WorkflowRunSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'
import {
  issueBannerModel,
  orderedHolds,
  selectIssueBannerRuns
} from './issue-workflow-banner-model'

function run(overrides: Partial<WorkflowRunSummary> & { state: WorkflowRunState }) {
  const base: WorkflowRunSummary = {
    id: 'run-1',
    workflowUid: 'wf-1',
    workflowName: 'Hot bugs',
    workflowRev: 3,
    issueId: 'QRK-219',
    issueTitle: 'Folder rename',
    origin: 'automatic',
    claiming: true,
    state: overrides.state,
    holds: [],
    stateReason: null,
    cursorStepId: null,
    stepIndex: 1,
    stepCount: 6,
    queuePosition: null,
    offer: null,
    needsAttention: null,
    failure: null,
    resource: null,
    guard: null,
    createdAt: 1,
    updatedAt: 1
  }
  return { ...base, ...overrides }
}

const OFFER = {
  id: 'offer-1',
  kind: 'start-work' as const,
  workflowRev: 3,
  plan: null,
  status: 'open' as const,
  createdAt: 1,
  replaces: null
}

describe('issueBannerModel', () => {
  it('offers Approve and Dismiss for a pending offer and nothing to approve without one', () => {
    expect(issueBannerModel(run({ state: 'pending', offer: OFFER }))).toMatchObject({
      kind: 'pending',
      actions: ['approve', 'dismiss']
    })
    expect(issueBannerModel(run({ state: 'pending' })).actions).toEqual(['dismiss'])
  })

  it('treats a pending approval wait as its own state', () => {
    const model = issueBannerModel(run({ state: 'pending', offer: { ...OFFER, kind: 'wait' } }))
    expect(model.kind).toBe('pending-wait')
  })

  it('offers Release now for a branch hold and Run against base once the branch is abandoned', () => {
    const held = run({
      state: 'held',
      holds: [{ reason: 'branch', detail: 'zpyoung/composer-ime' }],
      guard: { branch: 'zpyoung/composer-ime', status: 'open' }
    })
    expect(issueBannerModel(held)).toMatchObject({
      kind: 'held-branch',
      actions: ['release', 'dismiss']
    })
    const abandoned = { ...held, guard: { branch: 'zpyoung/composer-ime', status: 'abandoned' } }
    expect(issueBannerModel(abandoned)).toMatchObject({
      kind: 'abandoned',
      tone: 'destructive',
      actions: ['release-against-base', 'dismiss']
    })
  })

  it('offers only Dismiss when a pause alone holds the run', () => {
    const model = issueBannerModel(
      run({ state: 'held', holds: [{ reason: 'paused', detail: null }] })
    )
    expect(model).toMatchObject({ kind: 'held-paused', actions: ['dismiss'] })
  })

  it('maps queued, active, starting and waiting runs to a link or a removal', () => {
    expect(issueBannerModel(run({ state: 'queued', queuePosition: 1 }))).toMatchObject({
      kind: 'queued',
      actions: ['remove']
    })
    expect(issueBannerModel(run({ state: 'active' }))).toMatchObject({
      kind: 'active',
      actions: ['open-run']
    })
    expect(issueBannerModel(run({ state: 'launching' })).kind).toBe('starting')
    expect(issueBannerModel(run({ state: 'waiting' })).kind).toBe('waiting')
  })

  it('shows Needs attention for an active or launching run that carries the flag', () => {
    const model = issueBannerModel(run({ state: 'active', needsAttention: 'stuck-pipeline' }))
    expect(model).toMatchObject({ kind: 'needs-attention', tone: 'warning' })
    expect(
      issueBannerModel(run({ state: 'launching', needsAttention: 'launch-uncertain' })).kind
    ).toBe('needs-attention')
  })

  it('offers Retry and Edit workflow for a failed run and nothing for a dropped one', () => {
    expect(issueBannerModel(run({ state: 'failed' }))).toMatchObject({
      kind: 'failed',
      actions: ['retry', 'edit-workflow']
    })
    expect(issueBannerModel(run({ state: 'dropped' }))).toMatchObject({
      kind: 'dropped',
      actions: []
    })
  })
})

describe('orderedHolds', () => {
  it('lists branch first, then chain depth, then the pauses', () => {
    const ordered = orderedHolds([
      { reason: 'workflow-paused', detail: null },
      { reason: 'paused', detail: null },
      { reason: 'chain-depth', detail: null },
      { reason: 'branch', detail: 'x' }
    ])
    expect(ordered.map((hold) => hold.reason)).toEqual([
      'branch',
      'chain-depth',
      'paused',
      'workflow-paused'
    ])
  })
})

describe('selectIssueBannerRuns', () => {
  it('puts the claiming in-flight run first and the rest under also runs', () => {
    const claiming = run({ id: 'a', state: 'active' })
    const also = run({ id: 'b', state: 'waiting', claiming: false })
    const selected = selectIssueBannerRuns([also, claiming])
    expect(selected.primary?.id).toBe('a')
    expect(selected.alsoRuns.map((entry) => entry.id)).toEqual(['b'])
  })

  it('falls back to the newest claiming run when it failed or was dropped', () => {
    const old = run({ id: 'old', state: 'failed', updatedAt: 1 })
    const latest = run({ id: 'new', state: 'dropped', updatedAt: 5 })
    expect(selectIssueBannerRuns([old, latest]).primary?.id).toBe('new')
  })

  it('shows nothing for a finished run', () => {
    expect(selectIssueBannerRuns([run({ state: 'done' })]).primary).toBeNull()
  })
})
