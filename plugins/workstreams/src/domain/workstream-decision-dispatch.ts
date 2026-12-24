import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import {
  LIAISON_ROUTING_POLICY,
  type WorkstreamDecision,
  type WorkstreamRecord
} from './workstream-types'

type DecisionGeneration = Pick<WorkstreamDecision, 'id' | 'reopenCount'>

/** The first opening keeps the plain decision id, which saved decisions already use. */
export function decisionCorrelationId({ id, reopenCount }: DecisionGeneration): string {
  return reopenCount === 0 ? id : `${id}:g${reopenCount}`
}

export function parseDecisionCorrelationId(correlationId: string): {
  decisionId: string
  generation: number
} {
  const match = /^(.+):g([1-9]\d*)$/.exec(correlationId)
  return match
    ? { decisionId: match[1]!, generation: Number(match[2]) }
    : { decisionId: correlationId, generation: 0 }
}

export async function withdrawDecisionGeneration(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'withdraw'> | undefined,
  projectKey: string,
  decision: DecisionGeneration,
  nowMs: () => number
): Promise<void> {
  const receiptId = `decision:${decision.id}:${decision.reopenCount}:withdraw`
  if (!ownerApprovals || db.getReceipt(projectKey, receiptId)) {
    return
  }
  try {
    const result = await ownerApprovals.withdraw({
      projectKey,
      correlationId: decisionCorrelationId(decision)
    })
    db.saveReceipt(projectKey, receiptId, 'decision.withdraw', result, nowMs())
  } catch (error) {
    console.error('Could not withdraw Workstream question', decision.id, error)
  }
}

/** A refusal the host will repeat for the same request; every other failure is worth retrying. */
function isDefinitiveRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const code = 'code' in error ? error.code : undefined
  return (
    error.message === 'scope_denied' ||
    code === 'capability_denied' ||
    code === 'invalid_params' ||
    code === 'invalid_request' ||
    code === 'unknown_method'
  )
}

function openOwnerQuestion(
  ws: WorkstreamRecord | null,
  decisionId: string
): WorkstreamDecision | null {
  if (!ws || ws.status === 'closing' || ws.status === 'archived') {
    return null
  }
  const decision = ws.decisions.find((entry) => entry.id === decisionId)
  if (
    !decision ||
    decision.state !== 'waiting-on-you' ||
    !(decision.approvalId || decision.submitOperationId) ||
    decision.withdrawnByCloseAt !== undefined ||
    (decision.lifecycleEpoch !== undefined && decision.lifecycleEpoch !== ws.lifecycleEpoch)
  ) {
    return null
  }
  return decision
}

function appendDeliveryNote(
  db: WorkstreamsDb,
  ws: WorkstreamRecord,
  decisionId: string,
  delivery: 'pending' | 'unconfirmed',
  now: number
): void {
  ws.activity.push({
    id: `act_${randomUUID().slice(0, 8)}`,
    kind: 'decision',
    actor: 'system',
    summary:
      delivery === 'pending'
        ? `Decision ${decisionId} has not reached the owner yet; it will be sent again.`
        : `Asked the owner about decision ${decisionId} again: the host no longer had it, so an earlier answer cannot be confirmed.`,
    payload: { decisionId, delivery },
    createdAt: now
  })
}

export type AskOwnerOutcome =
  | { status: 'asked' | 'not_open' | 'pending' }
  | { status: 'refused'; delivered: boolean; error: unknown }

/**
 * Puts a saved question in front of the owner. The host drops a repeat of a question it still holds,
 * so a question shows once. An answer the host had not yet handed to this plugin when it restarted
 * is lost with it, so that question is asked once more.
 */
export async function askOwner(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'submit' | 'withdraw'> | undefined,
  target: { projectKey: string; workstreamId: string; decisionId: string },
  nowMs: () => number
): Promise<AskOwnerOutcome> {
  const { projectKey, workstreamId, decisionId } = target
  const read = () => openOwnerQuestion(db.getWorkstream(projectKey, workstreamId), decisionId)
  let decision = read()
  if (!ownerApprovals || !decision) {
    return { status: 'not_open' }
  }
  const generation = decision.reopenCount
  // decisions reopened before generations had ids may still show the owner the earlier card
  if (generation > 0 && (!decision.approvalId || !decision.submitOperationId)) {
    await withdrawDecisionGeneration(
      db,
      ownerApprovals,
      projectKey,
      { id: decisionId, reopenCount: generation - 1 },
      nowMs
    )
    // an answer or close may have landed during the await
    decision = read()
    if (!decision || decision.reopenCount !== generation) {
      return { status: 'not_open' }
    }
  }
  const delivered = Boolean(decision.approvalId)
  const askId = `decision:${decisionId}:${generation}:ask`
  const correlationId = decisionCorrelationId(decision)
  let submitted: Awaited<ReturnType<Context['ownerApprovals']['submit']>>
  try {
    submitted = await ownerApprovals.submit({
      operationId: delivered ? askId : (decision.submitOperationId ?? askId),
      projectKey,
      correlationId,
      question: decision.question,
      options: decision.options,
      floor: decision.floor ?? undefined,
      batchWindowMs: decision.floor ? 0 : LIAISON_ROUTING_POLICY.batchWindowMs
    })
  } catch (error) {
    if (isDefinitiveRefusal(error)) {
      return { status: 'refused', delivered, error }
    }
    console.error('Could not ask the owner', decisionId, error)
    if (!delivered) {
      db.transaction(() => {
        const ws = db.getWorkstream(projectKey, workstreamId)
        const noted = `decision:${decisionId}:${generation}:unsent`
        if (!ws || !openOwnerQuestion(ws, decisionId) || db.getReceipt(projectKey, noted)) {
          return
        }
        const prevRev = ws.revision
        appendDeliveryNote(db, ws, decisionId, 'pending', nowMs())
        ws.revision += 1
        ws.updatedAt = nowMs()
        db.updateWorkstreamCas(ws, prevRev)
        db.saveReceipt(projectKey, noted, 'decision.unsent', {}, nowMs())
      })
    }
    return { status: 'pending' }
  }
  const recorded = db.transaction(() => {
    const ws = db.getWorkstream(projectKey, workstreamId)
    const open = openOwnerQuestion(ws, decisionId)
    if (!ws || !open || open.reopenCount !== generation) {
      return false
    }
    // v1 hosts acknowledge nothing durably, so a forgotten question is all the proof there is
    const forgotten = Boolean(open.approvalId) && submitted.status === 'pending'
    if (open.approvalId && open.submitOperationId && !forgotten) {
      return true
    }
    const prevRev = ws.revision
    open.approvalId = submitted.approvalId
    open.submitOperationId ??= askId
    if (forgotten) {
      appendDeliveryNote(db, ws, decisionId, 'unconfirmed', nowMs())
    }
    ws.revision += 1
    ws.updatedAt = nowMs()
    db.updateWorkstreamCas(ws, prevRev)
    return true
  })
  if (recorded) {
    return { status: 'asked' }
  }
  await ownerApprovals
    .withdraw({ projectKey, correlationId })
    .catch((error: unknown) =>
      console.error('Could not withdraw Workstream question', decisionId, error)
    )
  return { status: 'not_open' }
}
