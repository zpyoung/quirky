import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import { isStructuredWorkerHandle } from '../../shared/structured-worker-handle'
import { parseWorkerTerminalHostScope } from '../../shared/worker-terminal-host-scope'
import { getActiveSidebarWorkspaceId, isSameWorkspaceId } from '../../shared/workspace-scope'
import type { OrchestrationDb } from '../runtime/orchestration/db'
import { structuredWorkerProcessIncarnation } from '../runtime/structured-worker-identity'
import type { WorkstreamWorkerExitScope } from './workstream-service-ports'

export function watchWorkstreamWorkerExitReport(
  db: OrchestrationDb,
  sessionId: string
): (scope: WorkstreamWorkerExitScope) => boolean {
  if (!isQuirkySessionId(sessionId)) {
    return () => false
  }
  const dispatch = db.getLatestDispatchForSession(sessionId)
  if (!dispatch) {
    return () => false
  }
  const directChat = dispatch.process_incarnation === null
  const identityMatches = directChat
    ? !dispatch.creator_dispatch_id &&
      dispatch.assignee_handle === formatQuirkySessionAddress(sessionId)
    : dispatch.process_incarnation === structuredWorkerProcessIncarnation(sessionId) &&
      dispatch.assignee_handle !== null &&
      isStructuredWorkerHandle(dispatch.assignee_handle) &&
      parseWorkerTerminalHostScope(dispatch.host_scope)?.kind === 'local'
  if (!identityMatches) {
    return () => false
  }
  const workspaceId = db.getWorkerDispatch(dispatch.id)?.worktree_id
  const authority = `run_home:${dispatch.run_id}`

  // A follow-up during the grace period is not the attempt whose exit we observed.
  return ({ runId, hostId, workspaceKey }) => {
    if (
      dispatch.run_id !== runId ||
      hostId !== LOCAL_EXECUTION_HOST_ID ||
      !isSameWorkspaceId(workspaceId, getActiveSidebarWorkspaceId(workspaceKey))
    ) {
      return false
    }
    const current = db.getDispatchContextById(dispatch.id)
    return (
      current?.run_id === runId &&
      current.consumer_generation === dispatch.consumer_generation &&
      (current.status === 'completed' ||
        current.status === 'failed' ||
        current.status === 'circuit_broken') &&
      db
        .getAttemptObservationFacts(dispatch.id)
        .some(
          (fact) =>
            fact.facet === 'worker_report' &&
            fact.authorityClock === 'home' &&
            fact.authorityId === authority &&
            fact.payload.status === 'accepted'
        )
    )
  }
}
