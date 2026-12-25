import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import type { DecisionPorts } from './workstream-decision-delivery'
import { askOwner, type AskOwnerOutcome } from './workstream-decision-dispatch'
import { withinSyncDeadline } from './workstream-sync-deadline'
import {
  LIAISON_ROUTING_POLICY,
  type WorkstreamDecision,
  type WorkstreamDecisionOption,
  type WorkstreamRecord
} from './workstream-types'

type LiaisonQuestion = { projectKey: string; workstreamId: string; decisionId: string }

export function activeLiaisonSession(ws: WorkstreamRecord): string | null {
  return ws.liaisonEnabled ? ws.liaisonSessionId : null
}

function isWithdrawnByClose(ws: WorkstreamRecord, decision: WorkstreamDecision): boolean {
  return decision.withdrawnByCloseAt !== undefined && decision.lifecycleEpoch === ws.lifecycleEpoch
}

function liaisonPrompt(ws: WorkstreamRecord, decision: WorkstreamDecision): string {
  const call = (tool: string, input: Record<string, string>) =>
    `quirky plugin call quirky.workstreams ${tool} --project ${JSON.stringify(ws.projectKey)} --input '${JSON.stringify({ id: ws.id, decisionId: decision.id, ...input })}' --json`
  return [
    `Decision requested for Workstream "${ws.name}" (${ws.id}, epoch ${ws.lifecycleEpoch}).`,
    `Question (${decision.id}): ${decision.question}`,
    ...(decision.options.length > 0
      ? [
          `Options:\n${decision.options
            .map((o) => `- [${o.id}] ${o.label}${o.description ? `: ${o.description}` : ''}`)
            .join('\n')}`
        ]
      : []),
    `If a current standing rule in workstreams_show answers it, settle it citing that rule: ${call('workstreams_decision_settle', { ...(decision.options.length > 0 ? { optionId: '<option id>' } : { text: '<answer>' }), precedentId: '<rule id>' })}`,
    `Otherwise pass it to the owner now: ${call('workstreams_decision_pass', {})}`
  ].join('\n\n')
}

/** Tells the running liaison about a question once; `unavailable` means the owner has to be asked. */
async function signalLiaison(
  db: WorkstreamsDb,
  sessions: DecisionPorts['sessions'],
  { projectKey, workstreamId, decisionId }: LiaisonQuestion,
  nowMs: () => number
): Promise<'waiting' | 'not_open' | 'unavailable'> {
  const ws = db.getWorkstream(projectKey, workstreamId)
  const decision = ws?.decisions.find((entry) => entry.id === decisionId)
  if (
    !ws ||
    ws.status === 'closing' ||
    ws.status === 'archived' ||
    decision?.state !== 'awaiting-liaison' ||
    // its domain owner answers it, and Ownership escalates it when nobody does
    decision.consultation ||
    isWithdrawnByClose(ws, decision)
  ) {
    return 'not_open'
  }
  const sessionId = activeLiaisonSession(ws)
  if (
    !sessionId ||
    !sessions ||
    nowMs() - decision.requestedAt >= LIAISON_ROUTING_POLICY.batchWindowMs
  ) {
    return 'unavailable'
  }
  const signalId = `decision:${decisionId}:${decision.reopenCount}:liaison:${sha256Hex(sessionId).slice(0, 16)}`
  if (db.getReceipt(projectKey, signalId)) {
    return 'waiting'
  }
  try {
    // a slow liaison must not fail the request; the job retries what was not sent
    const result = await withinSyncDeadline(Date.now() + 5_000, () =>
      sessions.send({
        operationId: signalId,
        projectKey,
        sessionId,
        prompt: liaisonPrompt(ws, decision)
      })
    )
    if (result.status === 'sent') {
      db.saveReceipt(projectKey, signalId, 'decision.liaison', result, nowMs())
    } else if (result.code === 'not_found') {
      return 'unavailable'
    }
  } catch (error) {
    console.error('Could not tell the liaison about a Workstream question', decisionId, error)
  }
  return 'waiting'
}

/** Saves an awaiting-liaison decision as waiting on the owner; the caller then asks the owner. */
export function moveToOwner(
  db: WorkstreamsDb,
  nowMs: () => number,
  input: LiaisonQuestion & {
    operationId: string
    question?: string
    options?: WorkstreamDecisionOption[]
  },
  submitOperationId: string | undefined
) {
  const now = nowMs()
  return db.transaction(() => {
    const latest = db.getWorkstream(input.projectKey, input.workstreamId)
    const target = latest?.decisions.find((d) => d.id === input.decisionId)
    if (!latest || !target || target.state !== 'awaiting-liaison') {
      return { ok: false as const, code: 'stale_state', reason: 'Decision already transitioned.' }
    }
    const prevRev = latest.revision
    if (target.withdrawnByCloseAt !== undefined && !isWithdrawnByClose(latest, target)) {
      // close recorded the old generation as withdrawn, so its card could never be withdrawn again
      target.reopenCount += 1
      delete target.withdrawnByCloseAt
    }
    target.state = 'waiting-on-you'
    target.question = input.question ?? target.question
    target.options = input.options ?? target.options
    target.lifecycleEpoch = latest.lifecycleEpoch
    if (submitOperationId) {
      target.submitOperationId = submitOperationId
    }
    latest.revision += 1
    latest.updatedAt = now
    db.updateWorkstreamCas(latest, prevRev)
    const passed = { ok: true as const, decision: target, workstream: latest }
    db.saveReceipt(input.projectKey, input.operationId, 'decision.pass', passed, now)
    return passed
  })
}

/** Asks the running liaison, or the owner once no liaison can take the question. */
export async function askLiaison(
  db: WorkstreamsDb,
  ports: DecisionPorts,
  { projectKey, workstreamId, decisionId }: LiaisonQuestion,
  nowMs: () => number
): Promise<AskOwnerOutcome> {
  const question = { projectKey, workstreamId, decisionId }
  if ((await signalLiaison(db, ports.sessions, question, nowMs)) !== 'unavailable') {
    return { status: 'not_open' }
  }
  const operationId = `decision:${decisionId}:liaison-fallback`
  moveToOwner(db, nowMs, { ...question, operationId }, ports.ownerApprovals && operationId)
  return askOwner(db, ports.ownerApprovals, question, nowMs)
}
