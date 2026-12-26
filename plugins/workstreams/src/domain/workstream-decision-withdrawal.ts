import type { WorkstreamsDb } from '../store/workstreams-db'
import type { ScopeLeaseRecord, WorkstreamDecision, WorkstreamRecord } from './workstream-types'

function retire(decision: WorkstreamDecision, now: number, reason: string): void {
  decision.state = 'settled'
  decision.answerOptionId = null
  decision.answerText = reason
  decision.answeredBy = 'system'
  decision.answeredAt = now
}

/** Retires the unanswered decisions `selects` picks, without recording an owner answer. */
export function withdrawDecisions(
  db: WorkstreamsDb,
  target: { projectKey: string; workstreamId: string; now: number; reason: string },
  selects: (decision: WorkstreamDecision, ws: WorkstreamRecord) => boolean
): void {
  db.transaction(() => {
    const ws = db.getWorkstream(target.projectKey, target.workstreamId)
    const pending =
      ws?.decisions.filter((decision) => decision.state !== 'settled' && selects(decision, ws)) ??
      []
    if (!ws || pending.length === 0) {
      return
    }
    const previousRevision = ws.revision
    for (const decision of pending) {
      retire(decision, target.now, target.reason)
    }
    ws.revision += 1
    ws.updatedAt = target.now
    db.updateWorkstreamCas(ws, previousRevision)
  })
}

/** The asker already read these as withdrawn by the close, and asks again if it still needs to. */
export function retireClosedConsultations(ws: WorkstreamRecord, now: number): void {
  for (const decision of ws.decisions) {
    if (
      decision.consultation &&
      decision.state !== 'settled' &&
      (ws.status === 'archived' || decision.withdrawnByCloseAt !== undefined)
    ) {
      retire(decision, now, 'The workstream closed before anyone answered.')
    }
  }
}

/** Ends what paired agents asked before this close or reopen, including an approval not yet run. */
export function retireCloseRequests(
  ws: WorkstreamRecord,
  now: number,
  reason: string,
  exceptId?: string
): void {
  for (const decision of ws.decisions) {
    const request = decision.closeRequest
    if (!request || decision.id === exceptId) {
      continue
    }
    if (decision.state !== 'settled') {
      retire(decision, now, reason)
    } else if (request.run?.state === 'approved') {
      request.run = { ...request.run, state: 'not_closed', reason }
    }
  }
}

/** Retires only unanswered questions owned by the ending lease. */
export function withdrawLeaseDecisions(
  db: WorkstreamsDb,
  projectKey: string,
  workstreamId: string,
  lease: ScopeLeaseRecord,
  now: number
): void {
  withdrawDecisions(
    db,
    { projectKey, workstreamId, now, reason: 'The pipeline run ended; no answer is needed.' },
    (decision, ws) => {
      if (decision.requestedBy !== lease.consumerPluginKey) {
        return false
      }
      // a reopen raises the epoch, and the lease's own question is still its own
      const owner = db.getReceipt(projectKey, `scope.decision-owner:${decision.id}`)
      if (owner) {
        return owner.result === lease.leaseId
      }
      return (
        ws.lifecycleEpoch === lease.lifecycleEpoch &&
        decision.requestedAt >= lease.acquiredAt &&
        decision.requestedAt <= Math.min(lease.expiresAt, lease.releasedAt ?? lease.expiresAt)
      )
    }
  )
}
