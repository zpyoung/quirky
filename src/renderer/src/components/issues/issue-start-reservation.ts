import { issueWorkflowsSupported } from '@/runtime/runtime-issue-workflows-client'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { issuesClientTarget } from '@/store/slices/issues'
import type { IssueStartReservation } from '../../../../shared/issues/issue-types'
import { ISSUES_RPC_METHOD } from '../../../../shared/rpc-contract/issues-params'

export type IssueStartContext = {
  issueId: string
  issueTarget: IssueTarget
  issueEnvironmentId: string | undefined
}

/** Why the host refused to let a person start work on an issue right now. */
export class IssueStartConflictError extends Error {
  constructor(
    readonly reason: 'workflow_running' | 'start_in_progress',
    message: string,
    readonly runId: string | null,
    readonly workflowName: string | null
  ) {
    super(message)
    this.name = 'IssueStartConflictError'
  }
}

function dataString(data: unknown, key: string): string | null {
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const value = Object.entries(data).find(([name]) => name === key)?.[1]
  return typeof value === 'string' ? value : null
}

function asStartConflict(error: unknown): IssueStartConflictError | null {
  if (!(error instanceof RuntimeRpcCallError) || error.code !== 'conflict') {
    return null
  }
  const data = error.response.error.data
  const reason = dataString(data, 'reason')
  if (reason !== 'workflow_running' && reason !== 'start_in_progress') {
    return null
  }
  return new IssueStartConflictError(
    reason,
    error.message,
    dataString(data, 'runId'),
    dataString(data, 'workflowName')
  )
}

/**
 * Takes the host's start reservation for an issue before anything launches, so a workflow cannot
 * launch in the gap. Returns null for a host that has no workflows and so no reservation to take.
 */
export async function reserveIssueStart(context: IssueStartContext): Promise<string | null> {
  const client = issuesClientTarget(context.issueEnvironmentId)
  if (!(await issueWorkflowsSupported(client))) {
    return null
  }
  try {
    const reservation = await callRuntimeRpc<IssueStartReservation>(
      client,
      ISSUES_RPC_METHOD.reserveStart,
      { id: context.issueId, target: context.issueTarget }
    )
    return reservation.reservationId
  } catch (error) {
    throw asStartConflict(error) ?? error
  }
}

/** Gives the reservation back after a failed launch; a failure to release is left for it to expire. */
export async function releaseIssueStart(
  context: IssueStartContext,
  reservationId: string
): Promise<void> {
  await callRuntimeRpc(
    issuesClientTarget(context.issueEnvironmentId),
    ISSUES_RPC_METHOD.releaseStart,
    { reservationId }
  ).catch(() => undefined)
}

/** Reserves the issue, runs the launch with the reservation id, and releases the reservation if it fails. */
export async function withIssueStartReservation(
  context: IssueStartContext,
  launch: (reservationId: string | undefined) => Promise<void>
): Promise<void> {
  const reservationId = await reserveIssueStart(context)
  try {
    await launch(reservationId ?? undefined)
  } catch (error) {
    if (reservationId !== null) {
      await releaseIssueStart(context, reservationId)
    }
    throw error
  }
}
