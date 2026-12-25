import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { Approval } from './approval-checks'
import { limitsLeft } from './deployment-budget'
import { deploymentDigest, latestStart, trialTerms } from './deployment-record'
import type { StoredDeployment } from './stored-deployment'
import type { SelectionCommand } from './selection-command'
import type { SelectionRequest } from './selection-owner'

export const SELECTION_SEND = 'selection'

/** A restore that is planned again keeps its command ID, so the revision tells the two apart. */
export function selectionOperationId({ commandId, expectedRevision }: SelectionCommand): string {
  return `evaluations:${commandId}:r${expectedRevision}`
}

type Source = Pick<StoredDeployment, 'lifecycle' | 'shadow'>

function requestFor({ lifecycle, shadow }: Source, command: SelectionCommand): SelectionRequest {
  const { deployment, phase, approvals, history } = lifecycle
  const cause = history.findLast((entry) => entry.command?.commandId === command.commandId)
  const cited = new Set(cause?.reasons.flatMap(({ evidenceIds }) => evidenceIds))
  const longest = (kind: Approval['kind']): Approval | undefined =>
    approvals
      .filter((entry) => entry.kind === kind && cited.has(entry.id))
      .toSorted((left, right) => left.expiresAt - right.expiresAt)
      .at(-1)
  const [owner, review] = [longest('owner'), longest('review')]
  const isStart = phase === 'starting-limited'
  const isRestore = phase === 'rolling-back'
  return {
    operationId: selectionOperationId(command),
    command,
    deploymentDigest: deploymentDigest(deployment),
    approvalId: isRestore ? null : (owner?.id ?? null),
    expiresAt: isRestore
      ? null
      : Math.min(
          owner?.expiresAt ?? 0,
          review?.expiresAt ?? 0,
          isStart ? latestStart(deployment) : deployment.exposure.endsAt
        ),
    trial: isStart ? trialTerms(deployment, limitsLeft(shadow.budget, deployment)) : null
  }
}

/**
 * Keeps one open row at most: that of the command the state waits for. A replaced command may still
 * land, and the restore that replaced it is fenced against that. The history has each answer.
 */
export function storeCommand(
  records: EvaluationRecords,
  key: StateKey,
  source: Source,
  now: number
): void {
  const { command } = source.lifecycle
  const operationId = command && selectionOperationId(command)
  const rows = records.sends(key).filter(({ kind }) => kind === SELECTION_SEND)
  for (const row of rows) {
    if (row.status !== 'closed' && row.operationId !== operationId) {
      records.moveSend(key.projectKey, row.operationId, row.status, { status: 'closed' })
    }
  }
  if (!command || !operationId) {
    return
  }
  const known = rows.find((row) => row.operationId === operationId)
  if (known?.status === 'closed') {
    // planned again on a revision that came back, as from a backup
    records.moveSend(key.projectKey, operationId, 'closed', { status: 'unknown', dueAt: now })
  }
  if (!known) {
    records.addSend({
      key,
      operationId,
      kind: SELECTION_SEND,
      subjectId: command.commandId,
      request: requestFor(source, command),
      at: now,
      dueAt: now
    })
  }
}
