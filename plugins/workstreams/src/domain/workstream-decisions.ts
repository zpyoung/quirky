import { randomUUID } from 'node:crypto'
import type { OperationReceipt, WorkstreamsDb } from '../store/workstreams-db'
import {
  deliverDecisionSettlements,
  queueDecisionDelivery,
  type DecisionPorts
} from './workstream-decision-delivery'
import {
  askOperationId,
  askOwner,
  isAskRefused,
  trackFirstAsk,
  type AskOwnerOutcome
} from './workstream-decision-dispatch'
import { liaisonAnswersBy } from './workstream-liaison-fallback'
import { appendSettledEvent } from './workstream-decision-event'
import { discardRequest, returnToLiaison } from './workstream-decision-refusal'
import { withdrawLeaseDecisions } from './workstream-decision-withdrawal'
import {
  LIAISON_ROUTING_POLICY,
  type DecisionFloor,
  type ScopeLeaseRecord,
  type WorkstreamDecision,
  type WorkstreamDecisionOption,
  type WorkstreamRecord,
  type WorkstreamRule
} from './workstream-types'

type DecisionOutcome =
  | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
  | { ok: false; code: string; reason: string }

/** Only a failure the host might not repeat leaves a first request saved. */
function refusesRequest(
  asked: AskOwnerOutcome
): asked is Extract<AskOwnerOutcome, { status: 'failed' }> {
  return asked.status === 'failed' && asked.reason !== 'unreachable'
}

function submitOperationId(preferred: string, decisionId: string): string {
  // the host rejects tokens past 128 characters, and caller operation ids may already be that long
  return preferred.length <= 128 ? preferred : `decision:${decisionId}:0:submit`
}

function savedOutcome(receipt: OperationReceipt): DecisionOutcome {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these operations only save a DecisionOutcome.
  return receipt.result as DecisionOutcome
}

/**
 * Owns Workstream decisions, standing rules, liaison-to-owner routing/fallback,
 * batched owner approvals, exactly-once desktop/phone settlement, and reopen.
 */
export class WorkstreamDecisions {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly ports: DecisionPorts,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  async requestDecision(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    expectedEpoch?: number
    question: string
    options?: WorkstreamDecisionOption[]
    floor?: DecisionFloor | null
    todoId?: string | null
    correlationId?: string | null
    requestedBy: string
    /** Asks a domain owner instead of the liaison, or you when `answerBy` says so. */
    consultation?: { domain: string; answerBy: 'domain-owner' | 'owner' }
  }): Promise<DecisionOutcome> {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      const resumed = await this.resume(input.projectKey, savedOutcome(prior))
      if (!resumed.ok || this.isStored(input.projectKey, resumed)) {
        return this.unlessArchived(input, resumed)
      }
      // another caller's refusal discarded the decision this receipt names
      this.db.deleteReceipt(input.projectKey, input.operationId)
    }

    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws || ws.status === 'archived') {
      return { ok: false, code: 'not_active', reason: 'Workstream is not open.' }
    }
    if (input.expectedEpoch !== undefined && ws.lifecycleEpoch !== input.expectedEpoch) {
      return { ok: false, code: 'epoch_mismatch', reason: 'Stale workstream lifecycle epoch.' }
    }

    const floor = input.floor ?? null
    const duplicate = ws.decisions.find(
      (decision) =>
        decision.state !== 'settled' &&
        decision.floor === floor &&
        decision.todoId === (input.todoId ?? null) &&
        decision.correlationId === (input.correlationId ?? null) &&
        decision.consultation?.domain === input.consultation?.domain &&
        decision.question === input.question &&
        JSON.stringify(decision.options) === JSON.stringify(input.options ?? [])
    )
    if (duplicate) {
      const result = { ok: true as const, decision: duplicate, workstream: ws }
      this.db.saveReceipt(
        input.projectKey,
        input.operationId,
        'decision.request',
        result,
        this.nowMs()
      )
      return this.requestDecision(input)
    }
    const now = this.nowMs()
    const mustAskOwner = input.consultation
      ? input.consultation.answerBy === 'owner'
      : liaisonAnswersBy(ws, { floor, requestedAt: now }) === null
    const decisionId = `dec_${randomUUID().replace(/-/g, '').slice(0, 10)}`
    const decision: WorkstreamDecision = {
      id: decisionId,
      state: mustAskOwner ? 'waiting-on-you' : 'awaiting-liaison',
      question: input.question,
      options: input.options ?? [],
      floor,
      todoId: input.todoId ?? null,
      correlationId: input.correlationId ?? null,
      requestedBy: input.requestedBy,
      requestedAt: now,
      answerOptionId: null,
      answerText: null,
      answeredBy: null,
      answeredAt: null,
      precedentId: null,
      approvalId: null,
      reopenCount: 0,
      ...(mustAskOwner && this.ports.ownerApprovals
        ? { submitOperationId: submitOperationId(`${input.operationId}:approval`, decisionId) }
        : {}),
      ...(input.consultation ? { consultation: { domain: input.consultation.domain } } : {})
    }

    const outcome = this.db.transaction(() => {
      const latest = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!latest) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (latest.status === 'archived') {
        return { ok: false as const, code: 'not_active', reason: 'Workstream is not open.' }
      }
      if (input.expectedEpoch !== undefined && latest.lifecycleEpoch !== input.expectedEpoch) {
        return { ok: false as const, code: 'epoch_mismatch', reason: 'Stale workstream epoch.' }
      }
      const prevRev = latest.revision
      decision.lifecycleEpoch = latest.lifecycleEpoch
      latest.decisions.push(decision)
      latest.activity.push({
        id: `act_${randomUUID().slice(0, 8)}`,
        kind: 'decision',
        actor: input.requestedBy,
        summary: mustAskOwner
          ? `Decision requested for owner: ${input.question}`
          : `Decision queued for ${input.consultation ? `the ${input.consultation.domain} owner` : 'liaison'}: ${input.question}`,
        payload: { decisionId, floor, state: decision.state },
        createdAt: now
      })
      latest.revision += 1
      latest.updatedAt = now
      this.db.updateWorkstreamCas(latest, prevRev)
      const filed = { ok: true as const, decision, workstream: latest }
      this.db.saveReceipt(input.projectKey, input.operationId, 'decision.request', filed, now)
      return filed
    })
    if (!outcome.ok) {
      this.db.saveReceipt(input.projectKey, input.operationId, 'decision.request', outcome, now)
      return outcome
    }
    const asked = await trackFirstAsk(decisionId, () =>
      this.ask(input.projectKey, input.workstreamId, decisionId)
    )
    if (refusesRequest(asked)) {
      discardRequest(this.db, this.nowMs, input, decisionId)
      throw asked.error
    }
    return this.unlessArchived(input, this.current(input.projectKey, outcome))
  }

  /** Liaison passes an awaiting-liaison decision to the owner. */
  async passToOwner(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    decisionId: string
    question?: string
    options?: WorkstreamDecisionOption[]
  }): Promise<DecisionOutcome> {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return this.resume(input.projectKey, savedOutcome(prior))
    }
    const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
    if (!ws) {
      return { ok: false, code: 'not_found', reason: 'Workstream not found.' }
    }
    const dec = ws.decisions.find((d) => d.id === input.decisionId)
    if (!dec) {
      return { ok: false, code: 'decision_not_found', reason: 'Decision not found.' }
    }
    if (dec.state !== 'awaiting-liaison') {
      return {
        ok: false,
        code: 'invalid_state',
        reason: `Decision ${dec.id} is ${dec.state}, not awaiting-liaison.`
      }
    }
    const before = { question: dec.question, options: dec.options }
    const now = this.nowMs()
    const outcome = this.db.transaction(() => {
      const latest = this.db.getWorkstream(input.projectKey, input.workstreamId)
      const target = latest?.decisions.find((d) => d.id === input.decisionId)
      if (!latest || !target || target.state !== 'awaiting-liaison') {
        return { ok: false as const, code: 'stale_state', reason: 'Decision already transitioned.' }
      }
      const prevRev = latest.revision
      target.state = 'waiting-on-you'
      target.question = input.question ?? target.question
      target.options = input.options ?? target.options
      target.lifecycleEpoch = latest.lifecycleEpoch
      if (this.ports.ownerApprovals) {
        target.submitOperationId = submitOperationId(`${input.operationId}:pass`, target.id)
      }
      latest.revision += 1
      latest.updatedAt = now
      this.db.updateWorkstreamCas(latest, prevRev)
      const passed = { ok: true as const, decision: target, workstream: latest }
      this.db.saveReceipt(input.projectKey, input.operationId, 'decision.pass', passed, now)
      return passed
    })
    if (!outcome.ok) {
      return outcome
    }
    const asked = await this.ask(input.projectKey, input.workstreamId, input.decisionId)
    if (refusesRequest(asked)) {
      returnToLiaison(this.db, this.nowMs, input, before)
      throw asked.error
    }
    return this.current(input.projectKey, outcome)
  }

  /** Sends saved questions the owner has not received and restores ones the host has forgotten. */
  async dispatchOpenQuestions(projectKey: string): Promise<void> {
    if (!this.ports.ownerApprovals) {
      return
    }
    for (const ws of this.db.listWorkstreams(projectKey, { includeRestricted: true })) {
      for (const decision of ws.decisions) {
        if (!isAskRefused(projectKey, decision)) {
          await this.ask(projectKey, ws.id, decision.id)
        }
      }
    }
  }

  private ask(projectKey: string, workstreamId: string, decisionId: string) {
    return askOwner(
      this.db,
      this.ports.ownerApprovals,
      { projectKey, workstreamId, decisionId },
      this.nowMs
    )
  }

  private current(projectKey: string, outcome: DecisionOutcome): DecisionOutcome {
    if (!outcome.ok) {
      return outcome
    }
    const workstream = this.db.getWorkstream(projectKey, outcome.workstream.id)
    const decision = workstream?.decisions.find((entry) => entry.id === outcome.decision.id)
    return workstream && decision ? { ok: true, decision, workstream } : outcome
  }

  private isStored(projectKey: string, outcome: Extract<DecisionOutcome, { ok: true }>): boolean {
    const workstream = this.db.getWorkstream(projectKey, outcome.workstream.id)
    return Boolean(workstream?.decisions.some((entry) => entry.id === outcome.decision.id))
  }

  /** A workstream archived before the owner received its new question takes no question. */
  private unlessArchived(
    input: { operationId: string; projectKey: string; workstreamId: string },
    outcome: DecisionOutcome
  ): DecisionOutcome {
    if (
      !outcome.ok ||
      outcome.decision.state !== 'waiting-on-you' ||
      outcome.decision.approvalId ||
      this.db.getWorkstream(input.projectKey, input.workstreamId)?.status !== 'archived'
    ) {
      return outcome
    }
    const refused = { ok: false as const, code: 'not_active', reason: 'Workstream is not open.' }
    discardRequest(this.db, this.nowMs, input, outcome.decision.id, refused)
    return refused
  }

  /** A retried operation finishes asking the owner under the ids it saved the first time. */
  private async resume(projectKey: string, outcome: DecisionOutcome): Promise<DecisionOutcome> {
    const saved = this.current(projectKey, outcome)
    if (!saved.ok || saved.decision.approvalId) {
      return saved
    }
    await this.ask(projectKey, saved.workstream.id, saved.decision.id)
    return this.current(projectKey, outcome)
  }

  /** Retries saved answers without reopening cards or launching another coordinator. */
  async deliverSettlements(projectKey: string): Promise<void> {
    await deliverDecisionSettlements(this.db, this.ports, projectKey, this.nowMs)
  }

  /** Settles an open decision exactly once: by you, by the liaison citing a rule, or by the domain owner it was filed for. */
  async settleDecision(input: {
    projectKey: string
    workstreamId: string
    decisionId: string
    expectedEpoch?: number
    /** The reopen count the answer was given for. */
    expectedGeneration?: number
    optionId?: string | null
    text?: string | null
    actor: string
    role: 'owner' | 'liaison' | 'domain-owner'
    precedentId?: string | null
    /** The domain that answers, for the `domain-owner` role. */
    domain?: string
  }): Promise<DecisionOutcome> {
    const now = this.nowMs()
    const result = this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      if (input.expectedEpoch !== undefined && ws.lifecycleEpoch !== input.expectedEpoch) {
        return { ok: false as const, code: 'epoch_mismatch', reason: 'Stale workstream epoch.' }
      }
      const dec = ws.decisions.find((d) => d.id === input.decisionId)
      if (!dec) {
        return { ok: false as const, code: 'decision_not_found', reason: 'Decision not found.' }
      }
      if (dec.state === 'settled') {
        return {
          ok: false as const,
          code: 'already_settled',
          reason: 'Decision was already settled.'
        }
      }
      if (input.expectedGeneration !== undefined && dec.reopenCount !== input.expectedGeneration) {
        return {
          ok: false as const,
          code: 'stale_generation',
          reason: 'The answer is for an earlier opening of this decision.'
        }
      }
      if (
        input.role === 'domain-owner' &&
        (dec.state !== 'awaiting-liaison' ||
          !dec.consultation ||
          dec.consultation.domain !== input.domain)
      ) {
        return {
          ok: false as const,
          code: 'owner_required',
          reason: 'This decision is not waiting for that domain owner.'
        }
      }
      if (input.role === 'liaison') {
        if (dec.consultation) {
          return {
            ok: false as const,
            code: 'owner_required',
            reason: 'A consultation is answered by its domain owner or by you.'
          }
        }
        if (dec.floor && LIAISON_ROUTING_POLICY.requireOwnerForFloors.includes(dec.floor)) {
          return {
            ok: false as const,
            code: 'owner_required',
            reason: `Decisions with floor "${dec.floor}" must be answered by the owner.`
          }
        }
        if (!input.precedentId || !ws.rules.some((r) => r.id === input.precedentId)) {
          return {
            ok: false as const,
            code: 'precedent_required',
            reason: 'Liaison settlement requires an existing standing rule ID.'
          }
        }
      }
      if (
        input.optionId &&
        dec.options.length > 0 &&
        !dec.options.some((o) => o.id === input.optionId)
      ) {
        return {
          ok: false as const,
          code: 'invalid_option',
          reason: `Unknown option ${input.optionId}.`
        }
      }
      const prevRev = ws.revision
      dec.state = 'settled'
      dec.answerOptionId = input.optionId ?? null
      dec.answerText = input.text ?? null
      dec.answeredBy = input.actor
      dec.answeredAt = now
      dec.precedentId = input.precedentId ?? null
      ws.activity.push({
        id: `act_${randomUUID().slice(0, 8)}`,
        kind: 'decision',
        actor: input.actor,
        summary: `Settled decision ${dec.id}: ${input.optionId ?? input.text ?? '(answered)'}`,
        payload: { decisionId: dec.id, optionId: dec.answerOptionId, actor: input.actor },
        createdAt: now
      })
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      queueDecisionDelivery(this.db, ws, dec, now)
      if (input.role !== 'domain-owner') {
        appendSettledEvent(this.db, ws, dec, { role: input.role, actor: input.actor }, now)
      }
      return { ok: true as const, decision: dec, workstream: ws }
    })
    if (result.ok) {
      await this.deliverSettlements(input.projectKey)
    }
    return result
  }

  /** Withdraws a consumer's unanswered questions when its exclusive scope lease ends. */
  async withdrawRequestedDecisions(
    projectKey: string,
    workstreamId: string,
    lease: ScopeLeaseRecord
  ): Promise<void> {
    withdrawLeaseDecisions(this.db, projectKey, workstreamId, lease, this.nowMs())
    await this.deliverSettlements(projectKey)
  }

  reopenDecision(input: {
    projectKey: string
    workstreamId: string
    decisionId: string
  }): DecisionOutcome {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      const dec = ws?.decisions.find((d) => d.id === input.decisionId)
      if (!ws || !dec) {
        return { ok: false as const, code: 'decision_not_found', reason: 'Decision not found.' }
      }
      if (dec.state !== 'settled') {
        return { ok: false as const, code: 'not_settled', reason: 'Decision is already open.' }
      }
      const prevRev = ws.revision
      dec.state = 'waiting-on-you'
      dec.answerOptionId = null
      dec.answerText = null
      dec.answeredBy = null
      dec.answeredAt = null
      dec.reopenCount += 1
      dec.approvalId = null
      dec.lifecycleEpoch = ws.lifecycleEpoch
      delete dec.withdrawnByCloseAt
      delete dec.unsentReason
      if (this.ports.ownerApprovals) {
        dec.submitOperationId = askOperationId(dec.id, dec.reopenCount)
      } else {
        delete dec.submitOperationId
      }
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      this.db.retractDecisionSettlements(ws.projectKey, ws.id, dec.id)
      return { ok: true as const, decision: dec, workstream: ws }
    })
  }

  addRule(input: {
    projectKey: string
    workstreamId: string
    text: string
    fromDecisionId?: string | null
    actor: string
  }):
    | { ok: true; rule: WorkstreamRule; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      const prevRev = ws.revision
      const rule: WorkstreamRule = {
        id: `rule_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
        text: input.text.trim(),
        fromDecisionId: input.fromDecisionId ?? null,
        createdBy: input.actor,
        createdAt: now
      }
      ws.rules.push(rule)
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, rule, workstream: ws }
    })
  }

  removeRule(input: {
    projectKey: string
    workstreamId: string
    ruleId: string
  }): { ok: true; workstream: WorkstreamRecord } | { ok: false; code: string; reason: string } {
    const now = this.nowMs()
    return this.db.transaction(() => {
      const ws = this.db.getWorkstream(input.projectKey, input.workstreamId)
      if (!ws) {
        return { ok: false as const, code: 'not_found', reason: 'Workstream not found.' }
      }
      const prevRev = ws.revision
      ws.rules = ws.rules.filter((r) => r.id !== input.ruleId)
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
      return { ok: true as const, workstream: ws }
    })
  }
}
