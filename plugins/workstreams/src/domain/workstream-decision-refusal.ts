import { randomUUID } from 'node:crypto'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { queueDecisionDelivery } from './workstream-decision-delivery'
import type { WorkstreamActivity, WorkstreamDecision, WorkstreamRecord } from './workstream-types'

function refusalActivity(decisionId: string, now: number): WorkstreamActivity {
  return {
    id: `act_${randomUUID().slice(0, 8)}`,
    kind: 'decision',
    actor: 'system',
    summary: `The host refused to ask the owner about decision ${decisionId}.`,
    payload: { decisionId, delivery: 'refused' },
    createdAt: now
  }
}

function editUndeliveredDecision(
  db: WorkstreamsDb,
  nowMs: () => number,
  projectKey: string,
  workstreamId: string,
  decisionId: string,
  edit: (ws: WorkstreamRecord, decision: WorkstreamDecision, now: number) => void
): void {
  const now = nowMs()
  db.transaction(() => {
    const ws = db.getWorkstream(projectKey, workstreamId)
    const decision = ws?.decisions.find((entry) => entry.id === decisionId)
    if (!ws || !decision || decision.state !== 'waiting-on-you' || decision.approvalId) {
      return
    }
    const prevRev = ws.revision
    edit(ws, decision, now)
    ws.revision += 1
    ws.updatedAt = now
    db.updateWorkstreamCas(ws, prevRev)
  })
}

export function discardRefusedRequest(
  db: WorkstreamsDb,
  nowMs: () => number,
  input: { operationId: string; projectKey: string; workstreamId: string },
  decisionId: string
): void {
  editUndeliveredDecision(
    db,
    nowMs,
    input.projectKey,
    input.workstreamId,
    decisionId,
    (ws, decision, now) => {
      ws.decisions = ws.decisions.filter((entry) => entry !== decision)
      ws.activity.push(refusalActivity(decisionId, now))
      db.deleteReceipt(input.projectKey, input.operationId)
    }
  )
}

export function returnToLiaison(
  db: WorkstreamsDb,
  nowMs: () => number,
  input: { operationId: string; projectKey: string; workstreamId: string; decisionId: string },
  before: Pick<WorkstreamDecision, 'question' | 'options'>
): void {
  editUndeliveredDecision(
    db,
    nowMs,
    input.projectKey,
    input.workstreamId,
    input.decisionId,
    (ws, dec, now) => {
      dec.state = 'awaiting-liaison'
      dec.question = before.question
      dec.options = before.options
      delete dec.submitOperationId
      ws.activity.push(refusalActivity(dec.id, now))
      db.deleteReceipt(input.projectKey, input.operationId)
    }
  )
}

/** Ends a question that can never reach the owner, without recording it as approval. */
export function endRefusedQuestion(
  db: WorkstreamsDb,
  nowMs: () => number,
  projectKey: string,
  workstreamId: string,
  decisionId: string
): void {
  editUndeliveredDecision(db, nowMs, projectKey, workstreamId, decisionId, (ws, decision, now) => {
    decision.state = 'settled'
    decision.answerText = 'The owner could not be asked, so there is no answer.'
    decision.answeredBy = 'system'
    decision.answeredAt = now
    decision.ownerRefusedAt = now
    delete decision.submitOperationId
    ws.activity.push(refusalActivity(decisionId, now))
    queueDecisionDelivery(db, ws, decision, now)
  })
}
