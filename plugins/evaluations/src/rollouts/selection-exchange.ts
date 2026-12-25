import { cohortKey, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { deploymentUsage, NO_TRIAL_SPEND, type DeploymentUsage } from './deployment-budget'
import { changeDeployment, type DeploymentDraft } from './deployment-change'
import type { DeploymentState } from './deployment-state'
import { answerOrNull, claimSend, retryAfter, type Clock } from './outside-calls'
import {
  applyReplySchema,
  ownerReadingSchema,
  selectionRequestSchema,
  type ApplyReply,
  type OwnerReading,
  type SelectionOwner
} from './selection-owner'
import { SELECTION_SEND, selectionOperationId } from './selection-send'

/** Null when the owner can't be reached or doesn't tell us everything it drew. */
export async function readOwner(
  owner: SelectionOwner,
  { deployment, command, assignments: known }: DeploymentState
): Promise<OwnerReading | null> {
  const assignments: OwnerReading['assignments'] = []
  for (;;) {
    const page = await answerOrNull(ownerReadingSchema, () =>
      owner.read({
        cohortKey: cohortKey(deployment.cohort) ?? '',
        deploymentId: deployment.id,
        commandId: command?.commandId ?? null,
        known: known.length + assignments.length
      })
    )
    if (page === null || (page.hasMore && page.assignments.length === 0)) {
      return null
    }
    assignments.push(...page.assignments)
    if (!page.hasMore) {
      return { ...page, assignments }
    }
  }
}

const reasonsOf = (result: ReturnType<DeploymentDraft['fold']>): DecisionReason[] =>
  result.ok ? [] : result.reasons

export function recordAssignments(
  draft: DeploymentDraft,
  { assignments }: OwnerReading
): DecisionReason[] {
  return assignments.flatMap((assignment) =>
    reasonsOf(draft.fold({ type: 'assigned', assignment }))
  )
}

export function totalUsage(
  { lifecycle, shadow }: DeploymentDraft,
  reading: OwnerReading
): DeploymentUsage | null {
  // before a trial there are no runs, so the owner has nothing to report
  const spend = lifecycle.phase === 'shadow' ? NO_TRIAL_SPEND : reading.spend
  return deploymentUsage(shadow.budget, lifecycle.deployment, spend)
}

/**
 * What the reading says about the command we asked about. Null while it hasn't landed. A revision
 * below ours was put back, as from a backup, and rules the command out just as well.
 */
export function answerIn(
  { applied, selection }: OwnerReading,
  { command }: DeploymentState
): ApplyReply | null {
  return applied !== null
    ? { status: 'applied', ...applied }
    : command && selection.revision !== command.expectedRevision
      ? { status: 'conflict', selection }
      : null
}

/** Does nothing when another step has settled the command already. */
export function settleCommand(
  draft: DeploymentDraft,
  operationId: string,
  answer: ApplyReply
): DecisionReason[] {
  const { command, phase } = draft.lifecycle
  if (command === null || selectionOperationId(command) !== operationId) {
    return []
  }
  const { commandId } = command
  const { selection } = answer
  if (answer.status === 'conflict') {
    return reasonsOf(draft.fold({ type: 'conflict', commandId, selection }))
  }
  if (answer.status === 'refused') {
    const { reason } = answer
    return reasonsOf(draft.fold({ type: 'refused', commandId, reason, selection }))
  }
  const landed = draft.fold({ type: 'applied', commandId, selection, appliedAt: answer.at })
  if (landed.ok || phase === 'rolling-back') {
    return reasonsOf(landed)
  }
  // the owner left something else behind, so nothing may run on it
  const [reason] = landed.reasons
  return [
    ...landed.reasons,
    ...reasonsOf(draft.fold({ type: 'refused', commandId, reason, selection }))
  ]
}

/**
 * Sends the command that the deployment waits for, if it's due. After a lost answer the owner is
 * read first, and the same request goes out again only when it hasn't landed.
 */
export async function sendSelection(
  records: EvaluationRecords,
  owner: SelectionOwner,
  key: StateKey,
  clock: Clock
): Promise<DecisionReason[]> {
  const claimed = claimSend(records, key, SELECTION_SEND, clock.now())
  if (claimed === null) {
    return []
  }
  const { failures } = claimed
  const request = selectionRequestSchema.parse(claimed.request)
  const { operationId } = request
  const reply = await answerOrNull(applyReplySchema, () => owner.apply(request))
  const now = clock.now()
  return changeDeployment(records, key, now, (draft) => {
    const problems = reply === null ? [] : settleCommand(draft, operationId, reply)
    const { command } = draft.lifecycle
    if (command && selectionOperationId(command) === operationId) {
      records.moveSend(key.projectKey, operationId, 'unknown', {
        status: 'unknown',
        dueAt: now + retryAfter(failures)
      })
    }
    return problems
  })
}
