// Whether a task the lead asks for can run, and with what. Refused here, it never starts.

import {
  delegatedTaskId,
  delegatedTools,
  readDelegatedTaskGrant,
  type DelegatedTaskGrant,
  type DelegatedProposal,
  type DelegatedTaskRequest
} from '../../../shared/delegation/delegated-task'
import { gitWorkspaceRoot } from '../../fork-loops/loop-checkpoint-tree'
import type { ConsultEngine } from '../consult/consult-runs'
import { pathOutside } from './delegated-task-guard'
import type { DelegatedTaskPlan, DelegationHostPorts } from './delegated-task-run'

/** What a task will run with, or why it can't. */
export async function planDelegatedTask(
  { engine }: Pick<DelegationHostPorts, 'engine'>,
  leadSessionId: string,
  workspace: string,
  request: DelegatedTaskRequest,
  leadTools: readonly string[]
): Promise<DelegatedTaskPlan | string> {
  const { kind, paths, reviews } = request
  const tools = delegatedTools(request, leadTools)
  if (tools.length === 0) {
    return 'none of its tools is one you may use now.'
  }
  if (kind === 'edit' && !tools.some((tool) => tool === 'edit' || tool === 'write')) {
    return 'an edit needs the edit or write tool, which you don’t have now.'
  }
  const outside = await pathOutside(workspace, paths)
  if (outside !== undefined) {
    return `${outside} is not in the workspace.`
  }
  if (kind === 'edit' && (await gitWorkspaceRoot(workspace).catch(() => null)) === null) {
    return 'an edit works on a copy, and this workspace is not the top folder of a Git checkout. Edit it yourself.'
  }
  if (reviews !== undefined && kind !== 'review') {
    return 'only a review takes "reviews".'
  }
  const subject = reviews === undefined ? null : reviewedEdit(engine, leadSessionId, reviews)
  return typeof subject === 'string'
    ? subject
    : { id: delegatedTaskId(kind, engine.ports.randomId()), request, tools, subject }
}

/** The finished edit a review may assess. Its own session can't be the reviewer: every task gets
 *  a new one. */
function reviewedEdit(
  engine: ConsultEngine,
  leadSessionId: string,
  taskId: string
): DelegatedTaskPlan['subject'] | string {
  const grant = delegatedGrants(engine, leadSessionId).get(taskId)
  if (grant?.kind !== 'edit') {
    return `no edit task ${taskId} belongs to this chat.`
  }
  return grant.proposal?.patch
    ? { id: taskId, title: grant.title, proposal: grant.proposal }
    : `${taskId} has no changes to review.`
}

/** What every task of a lead was given, and what its edits left. */
export function delegatedGrants(
  engine: ConsultEngine,
  leadSessionId: string
): Map<string, DelegatedTaskGrant> {
  return new Map(delegatedSessions(engine, leadSessionId).map(({ grant }) => [grant.taskId, grant]))
}

/** What the finished edit tasks of a lead left. */
export const delegatedProposals = (
  engine: ConsultEngine,
  leadSessionId: string
): DelegatedProposal[] =>
  delegatedSessions(engine, leadSessionId).flatMap(({ grant }) => grant.proposal ?? [])

/** The sessions that ran a lead's tasks, of one delegation or of all. */
export function delegatedSessions(
  engine: ConsultEngine,
  leadSessionId: string,
  delegationId?: string
): { sessionId: string; grant: DelegatedTaskGrant }[] {
  return engine.ports.store.listRecords().flatMap(({ sessionId, peerOf }) => {
    const grant =
      peerOf?.leadSessionId === leadSessionId ? readDelegatedTaskGrant(peerOf.task) : null
    return grant && (delegationId === undefined || grant.delegationId === delegationId)
      ? [{ sessionId, grant }]
      : []
  })
}
