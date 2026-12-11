import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import { isStructuredWorkerHandle } from '../../shared/structured-worker-handle'
import { parseWorkerTerminalHostScope } from '../../shared/worker-terminal-host-scope'
import { getActiveSidebarWorkspaceId, isSameWorkspaceId } from '../../shared/workspace-scope'
import type { OrchestrationDb } from '../runtime/orchestration/db'
import { structuredWorkerProcessIncarnation } from '../runtime/structured-worker-identity'

export function watchWorkstreamWorkerExitReport(
  db: OrchestrationDb,
  {
    runId,
    sessionId,
    hostId,
    workspaceKey
  }: {
    runId: string
    sessionId: string
    hostId: string
    workspaceKey: WorkspaceKey
  }
): () => boolean {
  const dispatchId = isQuirkySessionId(sessionId)
    ? db.getLatestDispatchIdForSessionInRun(runId, sessionId)
    : undefined
  const dispatch = dispatchId && db.getDispatchContextById(dispatchId)
  if (!dispatch || !matchesWorker()) {
    return () => false
  }
  const generation = dispatch.consumer_generation
  const authority = `run_home:${runId}`

  // A follow-up during the grace period is not the attempt whose exit we observed.
  return () => {
    const current = db.getDispatchContextById(dispatch.id)
    return (
      current?.consumer_generation === generation &&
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

  function matchesWorker(): boolean {
    if (!dispatch || hostId !== LOCAL_EXECUTION_HOST_ID || !isQuirkySessionId(sessionId)) {
      return false
    }
    const worker = db.getWorkerDispatch(dispatch.id)
    if (!isSameWorkspaceId(worker?.worktree_id, getActiveSidebarWorkspaceId(workspaceKey))) {
      return false
    }
    if (dispatch.process_incarnation === null) {
      // An adopted chat can be a top-level worker, but helpers must be freshly launched.
      return (
        !dispatch.creator_dispatch_id &&
        dispatch.assignee_handle === formatQuirkySessionAddress(sessionId)
      )
    }
    const scope = parseWorkerTerminalHostScope(dispatch.host_scope)
    return (
      dispatch.process_incarnation === structuredWorkerProcessIncarnation(sessionId) &&
      dispatch.assignee_handle !== null &&
      isStructuredWorkerHandle(dispatch.assignee_handle) &&
      scope?.kind === 'local' &&
      scope.hostId === hostId
    )
  }
}
