import type { WorkstreamsDb } from '../store/workstreams-db'
import type { ScopeLeaseRecord } from './workstream-types'

/** Retires only unanswered questions owned by the ending lease, without recording an owner answer. */
export function withdrawLeaseDecisions(
  db: WorkstreamsDb,
  projectKey: string,
  workstreamId: string,
  lease: ScopeLeaseRecord,
  now: number
): void {
  db.transaction(() => {
    const ws = db.getWorkstream(projectKey, workstreamId)
    if (!ws || ws.lifecycleEpoch !== lease.lifecycleEpoch) {
      return
    }
    const pending = ws.decisions.filter((decision) => {
      if (decision.requestedBy !== lease.consumerPluginKey || decision.state === 'settled') {
        return false
      }
      const owner = db.getReceipt(projectKey, `scope.decision-owner:${decision.id}`)
      if (owner) {
        return owner.result === lease.leaseId
      }
      return (
        decision.requestedAt >= lease.acquiredAt &&
        decision.requestedAt <= Math.min(lease.expiresAt, lease.releasedAt ?? lease.expiresAt)
      )
    })
    if (pending.length === 0) {
      return
    }
    const previousRevision = ws.revision
    for (const decision of pending) {
      decision.state = 'settled'
      decision.answerOptionId = null
      decision.answerText = 'The pipeline run ended; no answer is needed.'
      decision.answeredBy = 'system'
      decision.answeredAt = now
    }
    ws.revision += 1
    ws.updatedAt = now
    db.updateWorkstreamCas(ws, previousRevision)
  })
}
