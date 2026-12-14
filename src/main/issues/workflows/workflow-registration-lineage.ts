import type { IssueActor } from '../../../shared/issues/issue-types'
import type { WorkflowLineage } from '../../../shared/issues/workflows/workflow-run-types'
import type { BotRuntime } from '../../bots/bot-runtime'
import type { WorkstreamService } from '../../fork-workstreams/workstream-service'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/structured-session-lineage'

/**
 * The workflow step an agent's work descends from, so the issues it files sit one level deeper.
 * A bot chat maps to its item, an orchestrator to its workstream, and a worker or stage session
 * to the workstream that holds its workspace. Null when the session belongs to no workflow.
 */
export function createLineageResolver(hosts: {
  workstreams: WorkstreamService | null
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
    const fromItem = itemId ? hosts.bots?.store.workflow.info(itemId)?.lineage : null
    if (fromItem) {
      return fromItem
    }
    const service = hosts.workstreams
    if (!service) {
      return null
    }
    const orchestrated = service.orchestratedWorkstreamId({ agentSessionId: sessionId })
    if (orchestrated) {
      return service.get(orchestrated).workstream.origin?.lineage ?? null
    }
    const record = readAgentSessionRecordStore()?.getRecord(sessionId)
    if (!record) {
      return null
    }
    const key =
      record.location.workspaceKind === 'folder'
        ? `folder:${record.location.workspaceId}`
        : `worktree:${record.location.workspaceId}`
    for (const summary of await service.list({})) {
      const { workstream } = service.get(summary.id)
      if (workstream.members.some((member) => member.workspaceKey === key)) {
        return workstream.origin?.lineage ?? null
      }
    }
    return null
  }
}
