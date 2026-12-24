import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import { withdrawLeaseDecisions } from './workstream-decision-withdrawal'
import type {
  DecisionFloor,
  ScopeLeaseRecord,
  WorkstreamDecision,
  WorkstreamDecisionOption,
  WorkstreamRecord,
  WorkstreamRule
} from './workstream-types'

export const LIAISON_ROUTING_POLICY = {
  batchWindowMs: 180_000,
  requireOwnerForFloors: ['scope-change', 'irreversible'] as readonly DecisionFloor[],
  fallbackToOwnerNotice: 'Liaison unavailable; routed directly to owner.'
}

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
  }): Promise<
    | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string }
  > {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return prior.result as
        | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
        | { ok: false; code: string; reason: string }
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
      return result
    }
    const mustAskOwner =
      !ws.liaisonEnabled ||
      (floor !== null && LIAISON_ROUTING_POLICY.requireOwnerForFloors.includes(floor))
    const now = this.nowMs()
    const decisionId = `dec_${randomUUID().replace(/-/g, '').slice(0, 10)}`
    let approvalId: string | null = null

    if (mustAskOwner && this.ports.ownerApprovals) {
      const submitted = await this.ports.ownerApprovals.submit({
        operationId: `${input.operationId}:approval`,
        projectKey: ws.projectKey,
        correlationId: decisionId,
        question: input.question,
        options: input.options,
        floor: floor ?? undefined,
        batchWindowMs: floor ? 0 : LIAISON_ROUTING_POLICY.batchWindowMs
      })
      approvalId = submitted.approvalId
    }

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
      approvalId,
      reopenCount: 0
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
      latest.decisions.push(decision)
      latest.activity.push({
        id: `act_${randomUUID().slice(0, 8)}`,
        kind: 'decision',
        actor: input.requestedBy,
        summary: mustAskOwner
          ? `Decision requested for owner: ${input.question}`
          : `Decision queued for liaison: ${input.question}`,
        payload: { decisionId, floor, state: decision.state },
        createdAt: now
      })
      latest.revision += 1
      latest.updatedAt = now
      this.db.updateWorkstreamCas(latest, prevRev)
      return { ok: true as const, decision, workstream: latest }
    })

    if (!outcome.ok && approvalId && this.ports.ownerApprovals) {
      await this.ports.ownerApprovals.withdraw({
        projectKey: ws.projectKey,
        correlationId: decisionId
      })
    }
    this.db.saveReceipt(input.projectKey, input.operationId, 'decision.request', outcome, now)
    return outcome
  }

  /** Liaison passes an awaiting-liaison decision to the owner. */
  async passToOwner(input: {
    operationId: string
    projectKey: string
    workstreamId: string
    decisionId: string
    question?: string
    options?: WorkstreamDecisionOption[]
  }): Promise<
    | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string }
  > {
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
    const question = input.question ?? dec.question
    const options = input.options ?? dec.options
    let approvalId = dec.approvalId
    if (!approvalId && this.ports.ownerApprovals) {
      const submitted = await this.ports.ownerApprovals.submit({
        operationId: `${input.operationId}:pass`,
        projectKey: ws.projectKey,
        correlationId: dec.id,
        question,
        options,
        floor: dec.floor ?? undefined,
        batchWindowMs: dec.floor ? 0 : LIAISON_ROUTING_POLICY.batchWindowMs
      })
      approvalId = submitted.approvalId
    }

    const now = this.nowMs()
    return this.db.transaction(() => {
      const latest = this.db.getWorkstream(input.projectKey, input.workstreamId)
      const target = latest?.decisions.find((d) => d.id === input.decisionId)
      if (!latest || !target || target.state !== 'awaiting-liaison') {
        return { ok: false as const, code: 'stale_state', reason: 'Decision already transitioned.' }
      }
      const prevRev = latest.revision
      target.state = 'waiting-on-you'
      target.question = question
      target.options = options
      target.approvalId = approvalId
      latest.revision += 1
      latest.updatedAt = now
      this.db.updateWorkstreamCas(latest, prevRev)
      return { ok: true as const, decision: target, workstream: latest }
    })
  }

  /** Settles an open decision exactly once (by owner from desktop/phone, or by liaison citing a standing rule/precedent). */
  async settleDecision(input: {
    projectKey: string
    workstreamId: string
    decisionId: string
    expectedEpoch?: number
    optionId?: string | null
    text?: string | null
    actor: string
    role: 'owner' | 'liaison'
    precedentId?: string | null
  }): Promise<
    | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string }
  > {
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
      if (input.role === 'liaison') {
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
      if (ws.status === 'active' && ws.orchestratorSessionId) {
        const deliveryId = decisionDeliveryId(dec, ws.orchestratorSessionId)
        this.db.saveReceipt(ws.projectKey, `${deliveryId}:queued`, 'decision.send.queued', {}, now)
      }
      this.db.appendScopeEvent(
        ws.projectKey,
        ws.id,
        {
          eventId: `ev_${randomUUID().slice(0, 10)}`,
          scopeId: ws.id,
          lifecycleEpoch: ws.lifecycleEpoch,
          membershipRevision: ws.membershipRevision,
          at: new Date(now).toISOString(),
          kind: 'scope.decision.settled',
          decisionId: dec.id,
          correlationId: dec.correlationId ?? dec.id,
          optionId: dec.answerOptionId,
          text: dec.answerText,
          settledBy:
            input.role === 'liaison'
              ? 'liaison'
              : input.actor === 'phone' || input.actor === 'paired-device'
                ? 'paired-device'
                : 'owner',
          actor: input.actor
        },
        now
      )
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

  /** Retries saved answers without reopening cards or launching another coordinator. */
  async deliverSettlements(projectKey: string): Promise<void> {
    const workstreams = this.db.listWorkstreams(projectKey, {
      includeArchived: true,
      includeRestricted: true
    })
    for (const ws of workstreams) {
      for (const decision of ws.decisions) {
        if (decision.state !== 'settled') {
          continue
        }
        const operationId = `decision:${decision.id}:${decision.reopenCount}`
        const withdrawalId = `${operationId}:withdraw`
        if (
          decision.approvalId &&
          this.ports.ownerApprovals &&
          !this.db.getReceipt(projectKey, withdrawalId)
        ) {
          try {
            const result = await this.ports.ownerApprovals.withdraw({
              projectKey,
              correlationId: decision.id
            })
            this.db.saveReceipt(projectKey, withdrawalId, 'decision.withdraw', result, this.nowMs())
          } catch (error) {
            console.error('Could not withdraw settled Workstream question', decision.id, error)
          }
        }
        const current = this.db.getWorkstream(projectKey, ws.id)
        const sessionId = current?.orchestratorSessionId
        const currentDecision = current?.decisions.find((entry) => entry.id === decision.id)
        if (
          current?.status !== 'active' ||
          !sessionId ||
          !this.ports.sessions ||
          currentDecision?.state !== 'settled' ||
          currentDecision.reopenCount !== decision.reopenCount
        ) {
          continue
        }
        const deliveryId = decisionDeliveryId(decision, sessionId)
        if (!isDeliveryPending(this.db, projectKey, deliveryId)) {
          continue
        }
        const option = decision.options.find((entry) => entry.id === decision.answerOptionId)
        const prompt = [
          `Decision settled for Workstream "${ws.name}" (${ws.id}, epoch ${ws.lifecycleEpoch}).`,
          `Question (${decision.id}): ${decision.question}`,
          ...(decision.answerOptionId
            ? [`Choice: ${option?.label ?? decision.answerOptionId}`]
            : []),
          ...(decision.answerText ? [`Answer: ${decision.answerText}`] : []),
          'Use this saved answer and continue the work. Read the workstream for any other outstanding decisions; do not ask this question again.'
        ].join('\n\n')
        try {
          const result = await this.ports.sessions.send({
            operationId: deliveryId,
            projectKey,
            sessionId,
            prompt
          })
          if (result.status === 'sent') {
            this.db.saveReceipt(projectKey, deliveryId, 'decision.send', result, this.nowMs())
          }
        } catch (error) {
          console.error('Could not deliver Workstream answer', decision.id, error)
        }
      }
    }
  }

  reopenDecision(input: {
    projectKey: string
    workstreamId: string
    decisionId: string
  }):
    | { ok: true; decision: WorkstreamDecision; workstream: WorkstreamRecord }
    | { ok: false; code: string; reason: string } {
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
      ws.revision += 1
      ws.updatedAt = now
      this.db.updateWorkstreamCas(ws, prevRev)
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
