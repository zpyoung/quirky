import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { WorkstreamsDb } from '../store/workstreams-db'
import {
  LIAISON_ROUTING_POLICY,
  type UnsentReason,
  type WorkstreamDecision,
  type WorkstreamRecord
} from './workstream-types'

type DecisionGeneration = Pick<WorkstreamDecision, 'id' | 'reopenCount' | 'submitOperationId'>

/** First openings, and reopens saved before generations had ids, use the plain decision id. */
export function decisionCorrelationId(decision: DecisionGeneration): string {
  const { id, reopenCount, submitOperationId } = decision
  return reopenCount === 0 || !submitOperationId ? id : `${id}:g${reopenCount}`
}

/** Later generations must not reuse the `<id>:<n>:ask` ids the previous release registered. */
export function askOperationId(decisionId: string, generation: number): string {
  return `decision:${decisionId}:${generation === 0 ? 0 : `g${generation}`}:ask`
}

const firstAsks = new Set<string>()
const refusedAsks = new Set<string>()

/** Lets completion ignore a new request the host has not answered yet; a crash forgets it. */
export async function trackFirstAsk<T>(decisionId: string, ask: () => Promise<T>): Promise<T> {
  firstAsks.add(decisionId)
  try {
    return await ask()
  } finally {
    firstAsks.delete(decisionId)
  }
}

export function isFirstAskInFlight(decisionId: string): boolean {
  return firstAsks.has(decisionId)
}

function refusalKey(projectKey: string, decisionId: string, generation: number): string {
  return `${projectKey}\n${decisionId}:${generation}`
}

export function isAskRefused(projectKey: string, decision: DecisionGeneration): boolean {
  return refusedAsks.has(refusalKey(projectKey, decision.id, decision.reopenCount))
}

/** A project that lost its grant is asked again once it returns; a restart forgets every refusal. */
export function retryRefusedAsks(approvedProjects: readonly string[]): void {
  for (const key of refusedAsks) {
    if (!approvedProjects.includes(key.slice(0, key.indexOf('\n')))) {
      refusedAsks.delete(key)
    }
  }
}

/** Tells a tool caller that the owner has not received a question it just filed. */
export function noteUndelivered<T extends { ok: boolean; decision?: WorkstreamDecision }>(
  filed: T
): T & { notice?: string } {
  const decision = filed.decision
  return decision?.state === 'waiting-on-you' && !decision.approvalId && decision.submitOperationId
    ? {
        ...filed,
        notice:
          'Not delivered to the owner yet. The question is saved; do not ask it again or treat it as seen.'
      }
    : filed
}

/**
 * A reopened workstream rejects answers from its old epoch, so open questions are asked anew. A
 * restart after a partly failed close passes `closedOnly`, leaving the cards still out alone.
 */
export function carryOpenQuestions(ws: WorkstreamRecord, now: number, closedOnly = false): void {
  for (const decision of ws.decisions) {
    if (closedOnly && decision.withdrawnByCloseAt === undefined) {
      continue
    }
    // the plugin that asked was told the close withdrew it, and will not escalate it any more
    if (decision.consultation && decision.state !== 'settled') {
      decision.state = 'settled'
      decision.answerOptionId = null
      decision.answerText = 'The workstream was closed.'
      decision.answeredBy = 'system'
      decision.answeredAt = now
    }
    if (
      decision.state !== 'waiting-on-you' ||
      !(decision.approvalId || decision.submitOperationId)
    ) {
      continue
    }
    decision.reopenCount += 1
    decision.lifecycleEpoch = ws.lifecycleEpoch
    delete decision.withdrawnByCloseAt
    delete decision.unsentReason
    // without an id the previous release's plain card still has to be withdrawn first
    if (decision.submitOperationId) {
      decision.submitOperationId = askOperationId(decision.id, decision.reopenCount)
      decision.approvalId = null
    }
  }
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

/** Withdraws each opening up to this one that the host has not confirmed; throws on failure. */
export async function withdrawDecisionGenerations(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'withdraw'>,
  projectKey: string,
  decision: DecisionGeneration,
  nowMs: () => number
): Promise<void> {
  const { id, reopenCount, submitOperationId } = decision
  for (let generation = 0; generation <= reopenCount; generation += 1) {
    const receiptId = `decision:${id}:${generation}:withdraw`
    if (db.getReceipt(projectKey, receiptId)) {
      continue
    }
    const correlationId = decisionCorrelationId({
      id,
      reopenCount: generation,
      submitOperationId:
        generation === reopenCount ? submitOperationId : askOperationId(id, generation)
    })
    const result = await ownerApprovals.withdraw({ projectKey, correlationId })
    db.saveReceipt(projectKey, receiptId, 'decision.withdraw', result, nowMs())
  }
}

/** `refused` is what the host will repeat for the same request; the others are worth retrying. */
function unsentReasonOf(error: unknown): UnsentReason {
  if (!(error instanceof Error)) {
    return 'unreachable'
  }
  const code = 'code' in error ? error.code : undefined
  if (
    error.message === 'scope_denied' ||
    code === 'capability_denied' ||
    code === 'invalid_params' ||
    code === 'invalid_request' ||
    code === 'unknown_method'
  ) {
    return 'refused'
  }
  return error.message === 'owner_approvals_unavailable' ? 'no_inbox' : 'unreachable'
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

function appendForgottenNote(ws: WorkstreamRecord, decisionId: string, now: number): void {
  ws.activity.push({
    id: `act_${randomUUID().slice(0, 8)}`,
    kind: 'decision',
    actor: 'system',
    summary: `Asked the owner about decision ${decisionId} again: the host no longer had it, so an earlier answer cannot be confirmed.`,
    payload: { decisionId, delivery: 'unconfirmed' },
    createdAt: now
  })
}

type QuestionTarget = { projectKey: string; workstreamId: string; decisionId: string }

/** Saves `edit` if this generation of the question is still open; false once it is not. */
function editOpenQuestion(
  db: WorkstreamsDb,
  nowMs: () => number,
  { projectKey, workstreamId, decisionId }: QuestionTarget,
  generation: number,
  edit: (ws: WorkstreamRecord, decision: WorkstreamDecision) => boolean
): boolean {
  return db.transaction(() => {
    const ws = db.getWorkstream(projectKey, workstreamId)
    const open = openOwnerQuestion(ws, decisionId)
    if (!ws || !open || open.reopenCount !== generation) {
      return false
    }
    const prevRev = ws.revision
    if (edit(ws, open)) {
      ws.revision += 1
      ws.updatedAt = nowMs()
      db.updateWorkstreamCas(ws, prevRev)
    }
    return true
  })
}

export type AskOwnerOutcome =
  | { status: 'asked' | 'not_open' }
  | { status: 'failed'; reason: UnsentReason; error: unknown }

/**
 * Puts a saved question in front of the owner. The host drops a repeat of a question it still holds,
 * so a question shows once. A host without ownerApprovals.acknowledge@1 loses an answer it had not
 * yet handed over when it restarted, so that question is asked once more.
 */
export async function askOwner(
  db: WorkstreamsDb,
  ownerApprovals: Pick<Context['ownerApprovals'], 'submit' | 'withdraw'> | undefined,
  target: QuestionTarget,
  nowMs: () => number
): Promise<AskOwnerOutcome> {
  const { projectKey, workstreamId, decisionId } = target
  const read = () => openOwnerQuestion(db.getWorkstream(projectKey, workstreamId), decisionId)
  let decision = read()
  if (!ownerApprovals || !decision) {
    return { status: 'not_open' }
  }
  const generation = decision.reopenCount
  const askId = askOperationId(decisionId, generation)
  let delivered = Boolean(decision.approvalId)
  let correlationId: string
  let submitted: Awaited<ReturnType<Context['ownerApprovals']['submit']>>
  try {
    if (generation > 0 && !decision.submitOperationId) {
      // the previous release showed this reopen under the plain id, whatever the receipts say
      await ownerApprovals.withdraw({ projectKey, correlationId: decisionId })
      editOpenQuestion(db, nowMs, target, generation, (_ws, open) => {
        open.approvalId = null
        open.submitOperationId = askId
        return true
      })
    } else if (generation > 0 && !decision.approvalId) {
      // a failure leaves this opening unsent, so two cards never stand for one question
      const earlier = { id: decisionId, reopenCount: generation - 1, submitOperationId: askId }
      await withdrawDecisionGenerations(db, ownerApprovals, projectKey, earlier, nowMs)
    }
    // an answer or close may have landed during an await
    decision = read()
    if (!decision || decision.reopenCount !== generation) {
      return { status: 'not_open' }
    }
    delivered = Boolean(decision.approvalId)
    correlationId = decisionCorrelationId(decision)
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
    console.error('Could not ask the owner', decisionId, error)
    const reason = unsentReasonOf(error)
    if (reason === 'refused') {
      refusedAsks.add(refusalKey(projectKey, decisionId, generation))
    }
    if (!delivered) {
      editOpenQuestion(db, nowMs, target, generation, (_ws, open) => {
        if (open.approvalId || open.unsentReason === reason) {
          return false
        }
        open.unsentReason = reason
        return true
      })
    }
    return { status: 'failed', reason, error }
  }
  refusedAsks.delete(refusalKey(projectKey, decisionId, generation))
  const recorded = editOpenQuestion(db, nowMs, target, generation, (ws, open) => {
    // a durable host still knows an answered question, so a forgotten one has no answer to deliver
    const forgotten = delivered && submitted.status === 'pending'
    if (open.approvalId && open.submitOperationId && !forgotten) {
      return false
    }
    open.approvalId = submitted.approvalId
    open.submitOperationId ??= askId
    delete open.unsentReason
    if (forgotten) {
      appendForgottenNote(ws, decisionId, nowMs())
    }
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
