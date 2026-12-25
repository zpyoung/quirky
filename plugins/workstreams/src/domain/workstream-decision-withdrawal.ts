import type { WorkstreamsDb } from '../store/workstreams-db'
import type { ScopeLeaseRecord, WorkstreamDecision, WorkstreamRecord } from './workstream-types'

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
      decision.state = 'settled'
      decision.answerOptionId = null
      decision.answerText = target.reason
      decision.answeredBy = 'system'
      decision.answeredAt = target.now
    }
    ws.revision += 1
    ws.updatedAt = target.now
    db.updateWorkstreamCas(ws, previousRevision)
  })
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
