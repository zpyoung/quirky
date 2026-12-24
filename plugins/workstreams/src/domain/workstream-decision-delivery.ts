import type { Context } from '@quirky/plugin-sdk'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import { withdrawDecisionGenerations } from './workstream-decision-dispatch'
import type { WorkstreamDecision, WorkstreamRecord } from './workstream-types'

export type DecisionPorts = {
  ownerApprovals?: Context['ownerApprovals']
  sessions?: Pick<Context['sessions'], 'send'>
}

function decisionDeliveryId(decision: WorkstreamDecision, sessionId: string): string {
  return `decision:${decision.id}:${decision.reopenCount}:send:${sha256Hex(sessionId).slice(0, 16)}`
}

function isDeliveryPending(db: WorkstreamsDb, projectKey: string, deliveryId: string): boolean {
  return (
    Boolean(db.getReceipt(projectKey, `${deliveryId}:queued`)) &&
    !db.getReceipt(projectKey, deliveryId)
  )
}

/** Records that the current coordinator is owed this answer, inside the settling transaction. */
export function queueDecisionDelivery(
  db: WorkstreamsDb,
  ws: WorkstreamRecord,
  decision: WorkstreamDecision,
  now: number
): void {
  if (ws.status === 'active' && ws.orchestratorSessionId) {
    const deliveryId = decisionDeliveryId(decision, ws.orchestratorSessionId)
    db.saveReceipt(ws.projectKey, `${deliveryId}:queued`, 'decision.send.queued', {}, now)
  }
}

/** Reports whether the existing coordinator still has queued answers to receive. */
export function hasPendingDecisionDelivery(db: WorkstreamsDb, ws: WorkstreamRecord): boolean {
  const sessionId = ws.orchestratorSessionId
  if (!sessionId) {
    return false
  }
  return ws.decisions.some(
    (decision) =>
      decision.state === 'settled' &&
      isDeliveryPending(db, ws.projectKey, decisionDeliveryId(decision, sessionId))
  )
}

/** Retries saved answers without reopening cards or launching another coordinator. */
export async function deliverDecisionSettlements(
  db: WorkstreamsDb,
  ports: DecisionPorts,
  projectKey: string,
  nowMs: () => number
): Promise<void> {
  const workstreams = db.listWorkstreams(projectKey, {
    includeArchived: true,
    includeRestricted: true
  })
  for (const ws of workstreams) {
    for (const decision of ws.decisions) {
      if (decision.state !== 'settled') {
        continue
      }
      // an intent without an approval id may still have reached the host before a crash
      if (ports.ownerApprovals && (decision.approvalId || decision.submitOperationId)) {
        await withdrawDecisionGenerations(
          db,
          ports.ownerApprovals,
          projectKey,
          decision,
          nowMs
        ).catch((error: unknown) =>
          console.error('Could not withdraw Workstream question', decision.id, error)
        )
      }
      const current = db.getWorkstream(projectKey, ws.id)
      const sessionId = current?.orchestratorSessionId
      const currentDecision = current?.decisions.find((entry) => entry.id === decision.id)
      if (
        current?.status !== 'active' ||
        !sessionId ||
        !ports.sessions ||
        currentDecision?.state !== 'settled' ||
        currentDecision.reopenCount !== decision.reopenCount
      ) {
        continue
      }
      const deliveryId = decisionDeliveryId(decision, sessionId)
      if (!isDeliveryPending(db, projectKey, deliveryId)) {
        continue
      }
      const option = decision.options.find((entry) => entry.id === decision.answerOptionId)
      const prompt = [
        `Decision settled for Workstream "${ws.name}" (${ws.id}, epoch ${ws.lifecycleEpoch}).`,
        `Question (${decision.id}): ${decision.question}`,
        ...(decision.answerOptionId ? [`Choice: ${option?.label ?? decision.answerOptionId}`] : []),
        ...(decision.answerText ? [`Answer: ${decision.answerText}`] : []),
        'Use this saved answer and continue the work. Read the workstream for any other outstanding decisions; do not ask this question again.'
      ].join('\n\n')
      try {
        const result = await ports.sessions.send({
          operationId: deliveryId,
          projectKey,
          sessionId,
          prompt
        })
        if (result.status === 'sent') {
          db.saveReceipt(projectKey, deliveryId, 'decision.send', result, nowMs())
        }
      } catch (error) {
        console.error('Could not deliver Workstream answer', decision.id, error)
      }
    }
  }
}
