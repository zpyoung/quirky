import { formatQuirkySessionAddress, isQuirkySessionId } from '../../shared/quirky-session-address'
import { structuredAgentSessionTabId } from '../../shared/structured-agent-session-projection'
import type { OrchestrationDb } from '../runtime/orchestration/db'

/** Accepted settlement is independent of which mailbox received the worker's report. */
export function workstreamWorkerExitReported(
  db: OrchestrationDb,
  { runId, sessionId, exitedAt }: { runId: string; sessionId: string; exitedAt: number }
): boolean {
  const quirkySessionId = isQuirkySessionId(sessionId) ? sessionId : null
  const address = quirkySessionId ? formatQuirkySessionAddress(quirkySessionId) : null
  const dispatchId = quirkySessionId
    ? db.getLatestDispatchIdForSessionInRun(runId, quirkySessionId)
    : undefined
  if (
    dispatchId &&
    db
      .getAttemptObservationFacts(dispatchId)
      .some((fact) => fact.facet === 'worker_report' && fact.payload.status === 'accepted')
  ) {
    return true
  }
  const legacyHandle = structuredAgentSessionTabId(sessionId)
  return db
    .getAllMessages(`run:${runId}`, 200)
    .some(
      (message) =>
        (message.from_handle === address || message.from_handle === legacyHandle) &&
        ((!dispatchId && message.type === 'worker_done') ||
          (message.type === 'escalation' && Date.parse(message.created_at) >= exitedAt - 1_000))
    )
}
