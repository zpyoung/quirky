import type { ActionOutcome } from '../../shared/fork-heimdall/effect-certainty'
import { approvalScopeForAction } from '../../shared/fork-heimdall/gate'
import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import { getLatestApproval } from '../../shared/fork-heimdall/ledger-queries'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import type { ApproveRequirementsAction } from '../../shared/fork-heimdall-objective/approve-requirements-action'
import { objectiveActionNaturalKey } from '../../shared/fork-heimdall-objective/objective-action-natural-key'
import type { ObjectiveSnapshotBinding } from './execution-context'
import type { ObjectiveStore } from './objective-store'

/** Writes the approved revision, but only with the approval event that names this exact proposal. */
export async function executeApproveRequirements(args: {
  action: ApproveRequirementsAction
  binding: ObjectiveSnapshotBinding
  context: ExecuteContext<ObjectiveWorld>
  objectiveStore: ObjectiveStore
}): Promise<ActionOutcome> {
  const { action, binding, context, objectiveStore } = args
  const approval = getLatestApproval(context.ledger, approvalScopeForAction(action))
  if (approval?.decision !== 'approved') {
    return { effect: 'not-landed', reason: 'requirement-approval-missing' }
  }
  await context.lease.assertHeld()
  const result = objectiveStore.requirements.approve({
    watcherId: binding.enrollment.watcherId,
    projectId: binding.enrollment.repoId,
    contract: binding.contract,
    proposalId: action.proposalId,
    baseRevision: action.baseRevision,
    digest: action.digest,
    approvalEventId: approval.eventId,
    approvedAtMs: approval.atMs
  })
  if (!result.ok) {
    return { effect: 'not-landed', reason: result.reason }
  }
  return {
    effect: 'landed',
    result: {
      kind: 'requirements-approved',
      naturalKey: objectiveActionNaturalKey(action),
      revision: result.revision,
      digest: action.digest
    }
  }
}
