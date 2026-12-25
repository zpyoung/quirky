import type { KernelAction } from '../../shared/fork-heimdall/ledger-types'
import type { ObjectiveDependencyProblem } from '../../shared/fork-heimdall-objective/dependency-wait-types'
import { ObjectiveActionSchema } from '../../shared/fork-heimdall-objective/objective-actions'
import type { ResumeSuspendedTaskAction } from '../../shared/fork-heimdall-objective/resume-suspended-task-action'

const CONTINUES_WITHOUT_RESULT =
  'Approving starts a new worker on the saved edits, without the result this task asked for.'

function suspensionText(problem: ObjectiveDependencyProblem): string[] {
  switch (problem) {
    case 'provider-removed':
      return ['The plan no longer has that task.', CONTINUES_WITHOUT_RESULT]
    case 'dependency-cycle':
      return ['Both tasks would wait for each other.', CONTINUES_WITHOUT_RESULT]
    case 'request-limit':
      return ['This task has already waited as often as it may.', CONTINUES_WITHOUT_RESULT]
    case 'provider-output-missing':
      return ['That task is done, but it did not leave the needed files.', CONTINUES_WITHOUT_RESULT]
    case 'isolation-unavailable':
      return [
        'That task is not done, and it cannot run while these edits sit in the shared workspace.',
        CONTINUES_WITHOUT_RESULT
      ]
    case 'base-superseded':
      return [
        'The branch no longer contains the commit these edits started from.',
        'Approving moves the saved edits to the current branch once that result is applied.'
      ]
    case 'worker-not-stopped':
      return [
        'Its earlier worker may still be running, and the host could not confirm that it ended.',
        "Close that worker's session first. Approving confirms that it has ended."
      ]
  }
}

function suspendedTaskText(action: ResumeSuspendedTaskAction): string {
  return [
    `Task ${action.taskKey} waits for task ${action.providerTaskKey}.`,
    ...suspensionText(action.problem),
    `Files it needs: ${action.requiredPaths.join(', ')}`,
    `Reason the worker gave: ${action.requestReason}`
  ].join('\n')
}

/** What an approval accepts, because Needs you and the phone approve from the item alone. */
export function approvalScopeText(action: KernelAction): string | undefined {
  const { data } = ObjectiveActionSchema.safeParse(action)
  switch (data?.kind) {
    case 'approve-requirements':
      return data.summary
    case 'approve-ownership':
      return data.writers.length > 0
        ? `Existing implementation: ${data.writers.join(', ')}\n${data.summary}`
        : data.summary
    case 'resume-suspended-task':
      return suspendedTaskText(data)
    case 'dispatch-planner':
      return data.unmetRequirementIds?.length
        ? [`Still not met: ${data.unmetRequirementIds.join(', ')}.`, data.summary ?? ''].join('\n')
        : undefined
    case 'activate-plan':
    case 'apply-plan-patch':
      return data.uncoveredRequirementIds?.length
        ? `No task is planned for ${data.uncoveredRequirementIds.join(', ')}.`
        : undefined
    default:
      return undefined
  }
}
