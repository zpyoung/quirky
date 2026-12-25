import { randomUUID } from 'node:crypto'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { askOperationId } from './workstream-decision-dispatch'
import {
  LIAISON_ROUTING_POLICY,
  type WorkstreamDecision,
  type WorkstreamRecord
} from './workstream-types'

/**
 * When the question passes to the owner, or null when nobody but the owner can answer it: a liaison
 * settles only by citing a standing rule.
 */
export function liaisonAnswersBy(
  ws: Pick<WorkstreamRecord, 'liaisonEnabled' | 'liaisonSessionId' | 'rules'>,
  decision: Pick<WorkstreamDecision, 'floor' | 'requestedAt'>
): number | null {
  const ownerOnly =
    !ws.liaisonEnabled ||
    !ws.liaisonSessionId ||
    ws.rules.length === 0 ||
    (decision.floor !== null &&
      LIAISON_ROUTING_POLICY.requireOwnerForFloors.includes(decision.floor))
  return ownerOnly ? null : decision.requestedAt + LIAISON_ROUTING_POLICY.ownerFallbackMs
}

function overdueDecisions(ws: WorkstreamRecord, now: number): WorkstreamDecision[] {
  if (ws.status === 'closing' || ws.status === 'archived') {
    return []
  }
  return ws.decisions.filter((decision) => {
    // a close stamp outlives a reopen; only a partly failed close still holds its questions back
    const withheld = decision.withdrawnByCloseAt !== undefined && ws.status !== 'active'
    // a consultation waits here for its domain owner, and only its requester escalates it
    if (decision.state !== 'awaiting-liaison' || decision.consultation || withheld) {
      return false
    }
    const by = liaisonAnswersBy(ws, decision)
    return by === null || by <= now
  })
}

/**
 * Saves the move only; `dispatchOpenQuestions` sends the card. Unlike `passToOwner`, a refused
 * question stays with the owner, so it is not handed back and over again on every tick.
 */
export function handOverdueDecisionsToOwner(
  db: WorkstreamsDb,
  projectKey: string,
  now: number
): void {
  for (const listed of db.listWorkstreams(projectKey, { includeRestricted: true })) {
    if (overdueDecisions(listed, now).length === 0) {
      continue
    }
    db.transaction(() => {
      const ws = db.getWorkstream(projectKey, listed.id)
      const overdue = ws ? overdueDecisions(ws, now) : []
      if (!ws || overdue.length === 0) {
        return
      }
      const prevRev = ws.revision
      for (const decision of overdue) {
        decision.state = 'waiting-on-you'
        if (decision.withdrawnByCloseAt !== undefined) {
          // the close withdrew this opening's card, so the owner is asked under the next one
          decision.reopenCount += 1
          decision.approvalId = null
          delete decision.withdrawnByCloseAt
          delete decision.unsentReason
        }
        decision.lifecycleEpoch = ws.lifecycleEpoch
        decision.submitOperationId = askOperationId(decision.id, decision.reopenCount)
        ws.activity.push({
          id: `act_${randomUUID().slice(0, 8)}`,
          kind: 'decision',
          actor: 'system',
          summary: `${LIAISON_ROUTING_POLICY.fallbackToOwnerNotice} ${decision.question}`,
          payload: { decisionId: decision.id, floor: decision.floor, state: decision.state },
          createdAt: now
        })
      }
      ws.revision += 1
      ws.updatedAt = now
      db.updateWorkstreamCas(ws, prevRev)
    })
  }
}
