import {
  scopeDecisionStatusParams,
  type DecisionStatus,
  type ScopeDecisionStatusResult
} from '../contracts/decision-status-v1'
import { liaisonAnswersBy } from '../domain/workstream-liaison-fallback'
import type { WorkstreamDecision, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'

function statusOf(
  ws: WorkstreamRecord,
  decision: WorkstreamDecision,
  correlationId: string
): DecisionStatus {
  const by = decision.state === 'awaiting-liaison' ? liaisonAnswersBy(ws, decision) : null
  // past the limit the question is the owner's, even before the job has moved it
  const respondBy = by !== null && by > Date.now() ? by : null
  const waiting = decision.state === 'waiting-on-you'
  return {
    correlationId,
    decisionId: decision.id,
    lifecycleEpoch: decision.lifecycleEpoch ?? ws.lifecycleEpoch,
    occurrence: decision.reopenCount,
    state: decision.state,
    responder: decision.state === 'settled' ? null : respondBy === null ? 'owner' : 'liaison',
    respondBy,
    delivery: waiting ? (decision.approvalId ? 'sent' : (decision.unsentReason ?? null)) : null
  }
}

/** Answers `scope.decisionStatus` for the questions the caller itself filed. Changes nothing. */
export function readScopeDecisionStatus(
  db: WorkstreamsDb,
  projectKey: string,
  consumer: string,
  rawInput: unknown
): ScopeDecisionStatusResult {
  const { scopeId, correlationIds } = scopeDecisionStatusParams.parse(rawInput)
  if (consumer !== 'quirky.pipelines') {
    return { status: 'unavailable', reason: 'scope_denied' }
  }
  const ws = db.getWorkstream(projectKey, scopeId)
  if (!ws) {
    return { status: 'unavailable', reason: 'not_found' }
  }
  const decisions = correlationIds.flatMap((correlationId) => {
    const decision = ws.decisions.findLast(
      (entry) => entry.correlationId === correlationId && entry.requestedBy === consumer
    )
    // a closed or withdrawn question waits on nobody.
    const unanswerable =
      decision?.state !== 'settled' &&
      (ws.status === 'closing' ||
        ws.status === 'archived' ||
        decision?.withdrawnByCloseAt !== undefined)
    return decision && !unanswerable ? [statusOf(ws, decision, correlationId)] : []
  })
  return { status: 'read', decisions }
}
