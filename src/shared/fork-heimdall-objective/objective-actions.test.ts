import { describe, expect, it } from 'vitest'
import { OBJECTIVE_ABSENT_REMOTE_REF_STATE } from './contract-types'
import { ObjectiveActionResultSchema } from './objective-action-results'
import { objectiveActionNaturalKey } from './objective-action-natural-key'
import { ObjectiveActionSchema } from './objective-actions'

describe('objective action recovery contracts', () => {
  it('derives report and check natural keys entirely from persisted actions', () => {
    const report = ObjectiveActionSchema.parse({
      kind: 'ingest-report',
      capability: 'implement',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-1',
      revisionId: 'revision-1',
      dispatchId: 'dispatch-1',
      taskKey: 'core',
      orchestrationTaskId: 'task-1',
      reportPath: '/outside/report.json',
      filesModified: ['src/core.ts'],
      dispatchedContentIdentity: 'content-before-worker'
    })
    expect(objectiveActionNaturalKey(report)).toEqual({
      kind: 'implementer-report',
      revisionId: 'revision-1',
      taskKey: 'core',
      dispatchId: 'dispatch-1'
    })

    const check = ObjectiveActionSchema.parse({
      kind: 'run-check',
      capability: 'check',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'criterion-1:content-current',
      criterionId: 'criterion-1',
      command: 'pnpm check'
    })
    expect(objectiveActionNaturalKey(check)).toEqual({
      kind: 'check-attempt',
      criterionId: 'criterion-1',
      contentIdentity: 'content-current'
    })

    const gate = ObjectiveActionSchema.parse({
      kind: 'run-gate',
      capability: 'check',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'objective-gate:full-suite:content-current',
      gateName: 'full-suite',
      command: 'pnpm test',
      timeoutSeconds: 1_800
    })
    expect(objectiveActionNaturalKey(gate)).toEqual({
      kind: 'gate-attempt',
      gateName: 'full-suite',
      contentIdentity: 'content-current'
    })
  })

  it('requires replay-safe on store ingestion and forbids it on checks', () => {
    const ingestion = {
      kind: 'ingest-plan',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan',
      dispatchId: 'dispatch-plan',
      revisionNumber: 1,
      reportPath: '/outside/plan.json'
    }
    expect(ObjectiveActionSchema.safeParse(ingestion).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...ingestion, recovery: 'replay-safe' }).success).toBe(
      true
    )

    const check = {
      kind: 'run-check',
      capability: 'check',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'criterion-1:content-current',
      criterionId: 'criterion-1',
      command: 'pnpm check'
    }
    expect(ObjectiveActionSchema.safeParse(check).success).toBe(true)
    expect(ObjectiveActionSchema.safeParse({ ...check, recovery: 'replay-safe' }).success).toBe(
      false
    )
  })

  it('rejects a run-gate action with an out-of-pattern name or an out-of-range timeout', () => {
    const gate = {
      kind: 'run-gate',
      capability: 'check',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'objective-gate:full-suite:content-current',
      gateName: 'full-suite',
      command: 'pnpm test',
      timeoutSeconds: 1_800
    }
    expect(ObjectiveActionSchema.safeParse(gate).success).toBe(true)
    expect(ObjectiveActionSchema.safeParse({ ...gate, gateName: 'Full_Suite' }).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...gate, timeoutSeconds: 9 }).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...gate, timeoutSeconds: 14_401 }).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...gate, recovery: 'replay-safe' }).success).toBe(
      false
    )
  })
})

describe('objective repair plumbing action contracts', () => {
  it('parses an unshaped dispatch-planner and ingest-plan action exactly as before', () => {
    const dispatch = ObjectiveActionSchema.parse({
      kind: 'dispatch-planner',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan:1',
      revisionNumber: 1,
      reason: 'initial'
    })
    expect(dispatch).toMatchObject({ kind: 'dispatch-planner', revisionNumber: 1 })

    const ingest = ObjectiveActionSchema.parse({
      kind: 'ingest-plan',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan',
      recovery: 'replay-safe',
      dispatchId: 'dispatch-plan',
      revisionNumber: 1,
      reportPath: '/outside/plan.json'
    })
    expect(ingest).toMatchObject({ kind: 'ingest-plan', revisionNumber: 1 })
  })

  it('requires repairOrdinal and repairRevisionId on a repair-shaped dispatch-planner action', () => {
    const base = {
      kind: 'dispatch-planner',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan:2',
      revisionNumber: 2,
      reason: 'replan-after-block',
      plannerMode: 'repair'
    }
    expect(ObjectiveActionSchema.safeParse(base).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...base, repairOrdinal: 1 }).success).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({ ...base, repairRevisionId: 'revision-1' }).success
    ).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({
        ...base,
        repairOrdinal: 1,
        repairRevisionId: 'revision-1'
      }).success
    ).toBe(true)
  })

  it('accepts approvalRequired on dispatch-planner and activate-plan without changing other fields', () => {
    const escalatedDispatch = ObjectiveActionSchema.parse({
      kind: 'dispatch-planner',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan:1',
      revisionNumber: 1,
      reason: 'initial',
      approvalRequired: true
    })
    expect(escalatedDispatch).toMatchObject({ approvalRequired: true })

    const escalatedActivate = ObjectiveActionSchema.parse({
      kind: 'activate-plan',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'revision-1:digest-1',
      recovery: 'replay-safe',
      revisionId: 'revision-1',
      digest: 'digest-1',
      approvalRequired: true
    })
    expect(escalatedActivate).toMatchObject({ approvalRequired: true })
  })

  it('requires targetRevisionId only on a repair-shaped ingest-plan action', () => {
    const base = {
      kind: 'ingest-plan',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan',
      recovery: 'replay-safe',
      dispatchId: 'dispatch-plan',
      revisionNumber: 2,
      reportPath: '/outside/plan.json',
      plannerMode: 'repair'
    }
    expect(ObjectiveActionSchema.safeParse(base).success).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({ ...base, targetRevisionId: 'revision-1' }).success
    ).toBe(true)
  })

  it('rejects repairOrdinal or repairRevisionId on a dispatch-planner action unless shape is repair', () => {
    const full = {
      kind: 'dispatch-planner',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan:1',
      revisionNumber: 1,
      reason: 'initial'
    }
    expect(ObjectiveActionSchema.safeParse(full).success).toBe(true)
    expect(ObjectiveActionSchema.safeParse({ ...full, repairOrdinal: 1 }).success).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({ ...full, repairRevisionId: 'revision-1' }).success
    ).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({
        ...full,
        plannerMode: 'full',
        repairOrdinal: 1,
        repairRevisionId: 'revision-1'
      }).success
    ).toBe(false)
  })

  it('rejects targetRevisionId on an ingest-plan action unless shape is repair', () => {
    const full = {
      kind: 'ingest-plan',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan',
      recovery: 'replay-safe',
      dispatchId: 'dispatch-plan',
      revisionNumber: 1,
      reportPath: '/outside/plan.json'
    }
    expect(ObjectiveActionSchema.safeParse(full).success).toBe(true)
    expect(
      ObjectiveActionSchema.safeParse({ ...full, targetRevisionId: 'revision-1' }).success
    ).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({
        ...full,
        plannerMode: 'full',
        targetRevisionId: 'revision-1'
      }).success
    ).toBe(false)
  })

  it('parses apply-plan-patch and derives its patchId natural key', () => {
    const raw = {
      kind: 'apply-plan-patch',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan-patch:patch-1',
      recovery: 'replay-safe',
      revisionId: 'revision-1',
      patchId: 'patch-1',
      digest: 'patch-digest-1'
    } as const
    const action = ObjectiveActionSchema.parse(raw)
    expect(objectiveActionNaturalKey(action)).toEqual({ kind: 'plan-patch', patchId: 'patch-1' })

    const escalated = ObjectiveActionSchema.parse({ ...raw, approvalRequired: true })
    expect(escalated).toMatchObject({ approvalRequired: true })
  })
})

describe('plan review action contracts', () => {
  it('parses a dispatch-plan-review action for a revision or a patch target and derives no natural key', () => {
    const revisionDispatch = ObjectiveActionSchema.parse({
      kind: 'dispatch-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'revision-1:1',
      target: { kind: 'revision', revisionId: 'revision-1' },
      round: 1
    })
    expect(objectiveActionNaturalKey(revisionDispatch)).toBeNull()

    const patchDispatch = ObjectiveActionSchema.parse({
      kind: 'dispatch-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'patch-1:2',
      target: { kind: 'patch', patchId: 'patch-1' },
      round: 2
    })
    expect(patchDispatch).toMatchObject({ target: { kind: 'patch', patchId: 'patch-1' }, round: 2 })
  })

  it('rejects a dispatch-plan-review action with an out-of-range round or an unknown target kind', () => {
    const base = {
      kind: 'dispatch-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'revision-1:1',
      target: { kind: 'revision', revisionId: 'revision-1' },
      round: 1
    }
    expect(ObjectiveActionSchema.safeParse(base).success).toBe(true)
    expect(ObjectiveActionSchema.safeParse({ ...base, round: 3 }).success).toBe(false)
    expect(
      ObjectiveActionSchema.safeParse({ ...base, target: { kind: 'objective' } }).success
    ).toBe(false)
  })

  it('parses ingest-plan-review and derives its dispatchId natural key', () => {
    const action = ObjectiveActionSchema.parse({
      kind: 'ingest-plan-review',
      capability: 'review',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: 'content-current',
      evidenceKey: 'plan-review-dispatch-1',
      dispatchId: 'plan-review-dispatch-1',
      reportPath: '/outside/plan-review.json',
      target: { kind: 'patch', patchId: 'patch-1' }
    })
    expect(objectiveActionNaturalKey(action)).toEqual({
      kind: 'plan-review',
      dispatchId: 'plan-review-dispatch-1'
    })
  })

  it('requires replay-safe on ingest-plan-review', () => {
    const ingestion = {
      kind: 'ingest-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan-review-dispatch-1',
      dispatchId: 'plan-review-dispatch-1',
      reportPath: '/outside/plan-review.json',
      target: { kind: 'revision', revisionId: 'revision-1' }
    }
    expect(ObjectiveActionSchema.safeParse(ingestion).success).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...ingestion, recovery: 'replay-safe' }).success).toBe(
      true
    )
  })
})

describe('objective landing rung action contracts', () => {
  it('pins local replay while external rungs remain probe-only by omission', () => {
    const commit = ObjectiveActionSchema.parse({
      kind: 'commit-local-branch',
      capability: 'land',
      visibility: 'local',
      recovery: 'replay-safe',
      contentIdentity: 'content-before',
      evidenceKey: 'committed-local-branch:content-before',
      rung: 'committed-local-branch',
      revisionId: 'revision-1',
      branch: 'feature/objective',
      headSha: 'head-before',
      worktreeContentDigest: 'worktree-digest',
      fromContentIdentity: 'content-before',
      attemptTrailer: 'committed-local-branch:content-before'
    })
    expect(objectiveActionNaturalKey(commit)).toEqual({
      kind: 'commit-local-branch',
      revisionId: 'revision-1',
      fromContentIdentity: 'content-before'
    })

    const push = ObjectiveActionSchema.parse({
      kind: 'push-ref',
      capability: 'land',
      visibility: 'external',
      contentIdentity: 'content-committed',
      evidenceKey: 'pushed-ref:commit-1:origin/feature/objective:',
      rung: 'pushed-ref',
      revisionId: 'revision-1',
      branch: 'feature/objective',
      remote: 'origin',
      commitSha: 'commit-1',
      expectedState: {
        target: 'origin/feature/objective',
        before: OBJECTIVE_ABSENT_REMOTE_REF_STATE
      }
    })
    expect(objectiveActionNaturalKey(push)).toEqual({
      kind: 'push-ref',
      commitSha: 'commit-1',
      remote: 'origin',
      branch: 'feature/objective'
    })
    expect('recovery' in push).toBe(false)
    expect(ObjectiveActionSchema.safeParse({ ...push, recovery: 'probe-only' }).success).toBe(false)

    const review = ObjectiveActionSchema.parse({
      kind: 'open-hosted-review',
      capability: 'land',
      visibility: 'external',
      contentIdentity: 'content-committed',
      evidenceKey: 'hosted-review:github:feature/objective:commit-1',
      rung: 'hosted-review',
      revisionId: 'revision-1',
      branch: 'feature/objective',
      base: 'main',
      headSha: 'commit-1',
      provider: 'github',
      expectedState: {
        target: 'github:repo-1:feature/objective',
        before: 'no-review'
      }
    })
    expect(objectiveActionNaturalKey(review)).toEqual({
      kind: 'open-hosted-review',
      provider: 'github',
      branch: 'feature/objective',
      headSha: 'commit-1'
    })
    expect('recovery' in review).toBe(false)
  })

  it('keeps rung results strict and specific to their observable effect', () => {
    expect(
      ObjectiveActionResultSchema.parse({
        kind: 'commit-recorded',
        naturalKey: {
          kind: 'commit-local-branch',
          revisionId: 'revision-1',
          fromContentIdentity: 'content-before'
        },
        commitSha: 'commit-1',
        contentIdentity: 'content-committed',
        outsideTerritoryPaths: ['notes/local.txt']
      })
    ).toMatchObject({
      kind: 'commit-recorded',
      commitSha: 'commit-1',
      outsideTerritoryPaths: ['notes/local.txt']
    })
    expect(
      ObjectiveActionResultSchema.parse({
        kind: 'push-recorded',
        naturalKey: {
          kind: 'push-ref',
          commitSha: 'commit-1',
          remote: 'origin',
          branch: 'feature/objective'
        },
        remoteSha: 'commit-1'
      })
    ).toMatchObject({ kind: 'push-recorded', remoteSha: 'commit-1' })
    expect(
      ObjectiveActionResultSchema.parse({
        kind: 'review-recorded',
        naturalKey: {
          kind: 'open-hosted-review',
          provider: 'github',
          branch: 'feature/objective',
          headSha: 'commit-1'
        },
        reviewNumber: 42,
        reviewUrl: 'https://github.com/acme/repo/pull/42'
      })
    ).toMatchObject({ kind: 'review-recorded', reviewNumber: 42 })
  })
})
