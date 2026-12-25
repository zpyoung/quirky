import { describe, expect, it } from 'vitest'
import { createTickTrace, type WatcherTickTrace } from '../../../shared/fork-heimdall/tick-trace'
import type { ApprovalScope, KernelAction } from '../../../shared/fork-heimdall/ledger-types'
import { approvalActionPresentation, latestApprovalAction } from './approval-action-presentation'

const RUNNER: WatcherTickTrace['runner'] = {
  consecutiveErrors: 0,
  lastFullResyncAtMs: null,
  reconcileAgain: false
}

function trace(seq: number, action: KernelAction): WatcherTickTrace {
  const result = createTickTrace(seq, seq * 1_000, RUNNER)
  result.decision = { action }
  return result
}

function publishFixAction(
  overrides: Partial<KernelAction> & Pick<KernelAction, 'contentIdentity' | 'evidenceKey'>
): KernelAction {
  return {
    kind: 'publish-fix',
    capability: 'fixChecks',
    visibility: 'external',
    preparedCommitSha: 'prepared-target',
    expectedState: { target: 'review-branch', before: 'head-before' },
    headSha: 'head-before',
    reviewUrl: 'https://example.test/review/1',
    checkKey: 'target-check',
    failureSignature: 'failure',
    preparationActionId: 'preparation-target',
    ...overrides
  }
}

describe('approval action presentation', () => {
  it('shows the wording and the reduction an approver of requirements accepts', () => {
    const scope = {
      actionKind: 'approve-requirements',
      contentIdentity: 'proposal-digest',
      evidenceKey: 'proposal-1'
    }
    const summary = '3 requirements; reduces approved scope: R3\nR3 removed: Print the row count'
    const presentation = approvalActionPresentation(scope, {
      kind: 'approve-requirements',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: scope.contentIdentity,
      evidenceKey: scope.evidenceKey,
      recovery: 'replay-safe',
      proposalId: 'proposal-1',
      baseRevision: 1,
      digest: scope.contentIdentity,
      summary,
      reducedIds: ['R3'],
      approvalRequired: true
    })

    expect(presentation.title).toBe('Approve requirements')
    expect(presentation.details).toEqual([
      { label: 'Requirements', value: summary },
      { label: 'Reduces approved scope', value: 'R3', mono: true }
    ])
  })

  it('shows what an approver of ownership findings accepts and the code that already does it', () => {
    const scope = {
      actionKind: 'approve-ownership',
      contentIdentity: 'content',
      evidenceKey: 'ownership:revision:digest'
    }
    const summary = 'issues, pipelines: More than one task implements pipelines.launch-receipt.'
    const presentation = approvalActionPresentation(scope, {
      kind: 'approve-ownership',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: scope.contentIdentity,
      evidenceKey: scope.evidenceKey,
      recovery: 'replay-safe',
      target: { kind: 'revision', id: 'revision-1' },
      digest: 'digest',
      summary,
      writers: ['plugins/pipelines/src/engine/run-store.ts'],
      approvalRequired: true
    })

    expect(presentation.title).toBe('Accept ownership findings')
    expect(presentation.details).toEqual([
      { label: 'Findings', value: summary },
      {
        label: 'Existing implementation',
        value: 'plugins/pipelines/src/engine/run-store.ts',
        mono: true
      }
    ])
  })

  it('shows why a suspended task cannot just wait, also for a problem it does not know', () => {
    const scope = {
      actionKind: 'resume-suspended-task',
      contentIdentity: 'content',
      evidenceKey: 'revision:a:w1:dependency-cycle'
    }
    const read = (problem: string) =>
      approvalActionPresentation(scope, {
        kind: 'resume-suspended-task',
        capability: 'implement',
        visibility: 'local',
        contentIdentity: scope.contentIdentity,
        evidenceKey: scope.evidenceKey,
        recovery: 'replay-safe',
        revisionId: 'revision',
        taskKey: 'a',
        operationId: 'revision:a:w1',
        providerTaskKey: 'b',
        problem,
        requiredPaths: ['src/b.ts'],
        requestReason: 'Needs the parser.',
        approvalRequired: true
      })

    const known = read('dependency-cycle')
    expect(known.title).toBe('Continue suspended task')
    expect(known.details).toEqual(
      expect.arrayContaining([
        { label: 'Why it cannot just wait', value: 'Both tasks would wait for each other.' },
        { label: 'Waits for task', value: 'b', mono: true },
        { label: 'Files it needs', value: 'src/b.ts', mono: true },
        { label: 'Reason the worker gave', value: 'Needs the parser.' },
        { label: 'Task', value: 'a', mono: true }
      ])
    )
    expect(read('worker-not-stopped').explanation).toContain('confirms that it has ended')
    expect(read('from-a-newer-host').title).toBe('Continue suspended task')
  })

  it('shows what was tried before another requirement correction is allowed', () => {
    const scope = {
      actionKind: 'dispatch-planner',
      contentIdentity: 'content-1',
      evidenceKey: 'plan-repair:revision-1:2'
    }
    const repair: KernelAction = {
      kind: 'dispatch-planner',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: scope.contentIdentity,
      evidenceKey: scope.evidenceKey,
      revisionNumber: 1,
      reason: 'replan-after-block',
      plannerMode: 'repair',
      repairOrdinal: 2,
      repairRevisionId: 'revision-1',
      approvalRequired: true
    }
    const presentation = approvalActionPresentation(scope, {
      ...repair,
      unmetRequirementIds: ['R2', 'R3'],
      attemptedTaskKeys: ['reuse-request-id'],
      summary: 'R2 is missing: a lost answer started two runs.'
    })

    expect(presentation.explanation).toContain('Approve one more correction')
    expect(presentation.details).toEqual([
      { label: 'Still not met', value: 'R2, R3', mono: true },
      { label: 'Corrections tried', value: 'reuse-request-id', mono: true },
      { label: 'What was found', value: 'R2 is missing: a lost answer started two runs.' },
      { label: 'Revision', value: '1' }
    ])
    expect(approvalActionPresentation(scope, repair).explanation).toBe(
      'Start the planner for this objective.'
    )
  })

  it.each([
    { checkScope: 'all', label: 'All checks' },
    { checkScope: 'required', label: 'Required checks only' }
  ] as const)('shows the $checkScope policy for merge approvals', ({ checkScope, label }) => {
    const action: KernelAction = {
      kind: 'merge',
      capability: 'merge',
      visibility: 'external',
      contentIdentity: 'merge-content',
      evidenceKey: 'merge-evidence',
      checkScope
    }
    const presentation = approvalActionPresentation(
      {
        actionKind: 'merge',
        contentIdentity: 'merge-content',
        evidenceKey: 'merge-evidence'
      },
      action
    )

    expect(presentation.details).toContainEqual({
      label: 'Merge check scope',
      value: label
    })
  })
  it('enriches from only a complete approval-scope match', () => {
    const scope: ApprovalScope = {
      actionKind: 'publish-fix',
      contentIdentity: 'content-target',
      evidenceKey: 'evidence-target',
      preparedCommitSha: 'prepared-target'
    }
    const exact = publishFixAction({
      contentIdentity: scope.contentIdentity,
      evidenceKey: scope.evidenceKey
    })
    const traces = [
      trace(1, exact),
      trace(
        2,
        publishFixAction({
          contentIdentity: 'content-newer',
          evidenceKey: scope.evidenceKey,
          checkKey: 'wrong-content-check'
        })
      ),
      trace(
        3,
        publishFixAction({
          contentIdentity: scope.contentIdentity,
          evidenceKey: 'evidence-newer',
          checkKey: 'wrong-evidence-check'
        })
      ),
      trace(
        4,
        publishFixAction({
          contentIdentity: scope.contentIdentity,
          evidenceKey: scope.evidenceKey,
          preparedCommitSha: 'prepared-newer',
          checkKey: 'wrong-commit-check'
        })
      )
    ]

    const action = latestApprovalAction(traces, scope)
    const presentation = approvalActionPresentation(scope, action)

    expect(presentation.details.map((detail) => detail.value)).toContain('target-check')
    expect(presentation.details).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: expect.stringContaining('wrong-') })
      ])
    )
  })

  it('labels a run-gate action with its own title and explanation', () => {
    const scope: ApprovalScope = {
      actionKind: 'run-gate',
      contentIdentity: 'content-current',
      evidenceKey: 'objective-gate:full-suite:content-current'
    }
    const action: KernelAction = {
      kind: 'run-gate',
      capability: 'check',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'objective-gate:full-suite:content-current',
      gateName: 'full-suite',
      command: 'pnpm test',
      timeoutSeconds: 1_800
    }

    const presentation = approvalActionPresentation(scope, action)

    expect(presentation.title).toBe('Run objective gate')
    expect(presentation.explanation).toBe(
      'Run a whole-tree command on the integrated branch before review and landing.'
    )
    expect(presentation.details.map((detail) => detail.value)).toContain('pnpm test')
  })

  it('labels an apply-plan-patch action with its own title and explanation', () => {
    const scope: ApprovalScope = {
      actionKind: 'apply-plan-patch',
      contentIdentity: 'content-current',
      evidenceKey: 'plan-patch:patch-1'
    }
    const action: KernelAction = {
      kind: 'apply-plan-patch',
      capability: 'plan',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'plan-patch:patch-1',
      recovery: 'replay-safe',
      revisionId: 'revision-1',
      patchId: 'patch-1',
      digest: 'patch-digest-1'
    }

    const presentation = approvalActionPresentation(scope, action)

    expect(presentation.title).toBe('Apply plan repair')
    expect(presentation.explanation).toBe(
      'Apply a planner repair patch to the approved objective plan.'
    )
    expect(presentation.details.map((detail) => detail.value)).toContain('revision-1')
  })

  it('labels a dispatch-plan-review action with its own title and explanation', () => {
    const scope: ApprovalScope = {
      actionKind: 'dispatch-plan-review',
      contentIdentity: 'content-current',
      evidenceKey: 'revision-1:1'
    }
    const action: KernelAction = {
      kind: 'dispatch-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'revision-1:1',
      target: { kind: 'revision', revisionId: 'revision-1' },
      round: 1
    }

    const presentation = approvalActionPresentation(scope, action)

    expect(presentation.title).toBe('Review the plan')
    expect(presentation.explanation).toBe(
      'Start the plan critic review of a draft revision or a pending patch.'
    )
  })

  it('labels an ingest-plan-review action with its own title and explanation', () => {
    const scope: ApprovalScope = {
      actionKind: 'ingest-plan-review',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan-review-1'
    }
    const action: KernelAction = {
      kind: 'ingest-plan-review',
      capability: 'review',
      visibility: 'local',
      contentIdentity: 'content-current',
      evidenceKey: 'dispatch-plan-review-1',
      recovery: 'replay-safe',
      dispatchId: 'dispatch-plan-review-1',
      reportPath: '/outside/plan-review.json',
      target: { kind: 'patch', patchId: 'patch-1' }
    }

    const presentation = approvalActionPresentation(scope, action)

    expect(presentation.title).toBe('Record the plan review')
    expect(presentation.explanation).toBe('Read a plan review verdict into the objective state.')
  })

  it('keeps an unknown future action kind visible without inventing a label', () => {
    const scope: ApprovalScope = {
      actionKind: 'future-provider-action',
      contentIdentity: 'content',
      evidenceKey: 'evidence'
    }

    expect(approvalActionPresentation(scope, null).title).toBe('future-provider-action')
  })
})
