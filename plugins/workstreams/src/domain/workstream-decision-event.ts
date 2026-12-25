import { randomUUID } from 'node:crypto'
import type { WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamDecision, WorkstreamRecord } from './workstream-types'

/** The v1 event can't name a domain owner, so a consultation's requester reads its state instead. */
export function appendSettledEvent(
  db: WorkstreamsDb,
  ws: WorkstreamRecord,
  decision: WorkstreamDecision,
  settled: { role: 'owner' | 'liaison'; actor: string },
  now: number
): void {
  const { role, actor } = settled
  db.appendScopeEvent(
    ws.projectKey,
    ws.id,
    {
      eventId: `ev_${randomUUID().slice(0, 10)}`,
      scopeId: ws.id,
      lifecycleEpoch: ws.lifecycleEpoch,
      membershipRevision: ws.membershipRevision,
      at: new Date(now).toISOString(),
      kind: 'scope.decision.settled',
      decisionId: decision.id,
      correlationId: decision.correlationId ?? decision.id,
      optionId: decision.answerOptionId,
      text: decision.answerText,
      settledBy:
        role === 'liaison'
          ? 'liaison'
          : ['phone', 'paired-device', 'paired-desktop'].includes(actor)
            ? 'paired-device'
            : 'owner',
      actor
    },
    now
  )
}
