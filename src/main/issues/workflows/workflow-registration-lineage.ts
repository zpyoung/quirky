import type { IssueActor } from '../../../shared/issues/issue-types'
import type { WorkflowLineage } from '../../../shared/issues/workflows/workflow-run-types'
import type { BotRuntime } from '../../bots/bot-runtime'
export function createLineageResolver(hosts: {
  bots: BotRuntime | null
}): (actor: IssueActor) => Promise<WorkflowLineage | null> {
  return async (actor) => {
    if (actor.kind !== 'agent') {
      return null
    }
    const sessionId = actor.session.agentSessionId
    if (!sessionId) {
      return null
    }
    const itemId = hosts.bots?.store.chatBySession(sessionId)?.itemId
    return itemId ? (hosts.bots?.store.workflow.info(itemId)?.lineage ?? null) : null
  }
}
