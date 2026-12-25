import type { ActionOutcome } from '../../shared/fork-heimdall/effect-certainty'
import { approvalScopeForAction } from '../../shared/fork-heimdall/gate'
import type { ExecuteContext } from '../../shared/fork-heimdall/kind-contract'
import { getLatestApproval } from '../../shared/fork-heimdall/ledger-queries'
import type { ObjectiveWorld } from '../../shared/fork-heimdall-objective/detail-types'
import { objectiveActionNaturalKey } from '../../shared/fork-heimdall-objective/objective-action-natural-key'
import type { ResumeSuspendedTaskAction } from '../../shared/fork-heimdall-objective/resume-suspended-task-action'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveStore } from './objective-store'

/** Records that one problem was accepted. The next settlement decides whether the task may resume. */
export async function executeResumeSuspendedTask(args: {
  action: ResumeSuspendedTaskAction
  context: ExecuteContext<ObjectiveWorld>
  objectiveStore: ObjectiveStore
}): Promise<ActionOutcome> {
  const { action, context, objectiveStore } = args
  const approval = getLatestApproval(context.ledger, approvalScopeForAction(action))
  if (approval?.decision !== 'approved') {
    return { effect: 'not-landed', reason: 'suspended-task-approval-missing' }
  }
  await context.lease.assertHeld()
  const accepted = objectiveStore.dependencyWaits.accept(action.operationId, action.problem, {
    eventId: approval.eventId,
    atMs: approval.atMs
  })
  return accepted
    ? {
        effect: 'landed',
        result: {
          kind: 'suspended-task-decided',
          naturalKey: objectiveActionNaturalKey(action),
          digest: objectiveResultDigest([action.operationId, action.problem])
        }
      }
    : { effect: 'not-landed', reason: 'suspended-task-changed' }
}
