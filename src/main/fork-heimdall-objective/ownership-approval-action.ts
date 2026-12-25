import type { ActionOutcome } from '../../shared/fork-heimdall/effect-certainty'
import { approvalScopeForAction } from '../../shared/fork-heimdall/gate'
import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import { getLatestApproval } from '../../shared/fork-heimdall/ledger-queries'
import type { ApproveOwnershipAction } from '../../shared/fork-heimdall-objective/approve-ownership-action'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import { objectiveActionNaturalKey } from '../../shared/fork-heimdall-objective/objective-action-natural-key'
import {
  ownershipAssessmentFor,
  unsettledOwnershipFindings
} from '../../shared/fork-heimdall-objective/ownership-decisions'
import type { ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'

/** Records who accepted which findings, but only for the assessment the approval names. */
export async function executeApproveOwnership(args: {
  action: ApproveOwnershipAction
  binding: ObjectiveSnapshotBinding
  context: ExecuteContext<ObjectiveWorld>
  objectiveStore: ObjectiveStore
}): Promise<ActionOutcome> {
  const { action, binding, context, objectiveStore } = args
  const approval = getLatestApproval(context.ledger, approvalScopeForAction(action))
  if (approval?.decision !== 'approved') {
    return { effect: 'not-landed', reason: 'ownership-approval-missing' }
  }
  const review = context.snapshot.world.ownership
  const assessment = review && ownershipAssessmentFor(review, action.target)
  if (!review || assessment?.digest !== action.digest) {
    return { effect: 'not-landed', reason: 'ownership-assessment-changed' }
  }
  await context.lease.assertHeld()
  objectiveStore.ownership.saveDecisions({
    watcherId: binding.enrollment.watcherId,
    approvalEventId: approval.eventId,
    assessmentDigest: action.digest,
    decidedAtMs: approval.atMs,
    decisions: unsettledOwnershipFindings(assessment, review.decisions).flatMap(
      ({ detail: _detail, level, ...scope }) =>
        level === 'note'
          ? []
          : [
              {
                ...scope,
                level,
                approvalEventId: approval.eventId,
                approvedBy: 'owner' as const,
                decidedAtMs: approval.atMs
              }
            ]
    )
  })
  return {
    effect: 'landed',
    result: {
      kind: 'ownership-approved',
      naturalKey: objectiveActionNaturalKey(action),
      digest: action.digest
    }
  }
}
