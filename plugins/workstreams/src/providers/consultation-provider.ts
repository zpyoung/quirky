import type { z } from 'zod'
import {
  consultationAnswerParams,
  consultationAnswerResult,
  consultationEscalateParams,
  consultationEscalateResult,
  consultationsGetParams,
  consultationsGetResult,
  consultationWithdrawParams,
  consultationWithdrawResult,
  scopeConsultParams,
  scopeConsultResult,
  type ConsultationRefusalCode,
  type ConsultationState
} from '../contracts/scope-v2'
import { workspaceIdentity } from '../domain/member-project'
import { withdrawDecisions } from '../domain/workstream-decision-withdrawal'
import type { WorkstreamDecisions } from '../domain/workstream-decisions'
import type { WorkstreamDecision, WorkstreamRecord } from '../domain/workstream-types'
import type { WorkstreamsDb } from '../store/workstreams-db'

const DOMAIN_OWNER = 'domain-owner:'

function stateOf(
  decisionId: string,
  found: { ws: WorkstreamRecord; decision: WorkstreamDecision } | null
): ConsultationState {
  const open = { optionId: null, text: null, settledBy: null, actor: null, settledAt: null }
  if (!found) {
    return { decisionId, state: 'missing', ...open }
  }
  const { ws, decision } = found
  if (
    decision.answeredBy === 'system' ||
    decision.withdrawnByCloseAt !== undefined ||
    (decision.state !== 'settled' && ws.status === 'archived')
  ) {
    return { decisionId, state: 'withdrawn', ...open }
  }
  if (decision.state !== 'settled') {
    const state = decision.state === 'awaiting-liaison' ? 'awaiting-domain-owner' : 'waiting-on-you'
    return { decisionId, state, ...open }
  }
  const actor = decision.answeredBy ?? 'owner'
  return {
    decisionId,
    state: 'settled',
    optionId: decision.answerOptionId,
    text: decision.answerText?.slice(0, 4096) ?? null,
    settledBy: actor.startsWith(DOMAIN_OWNER)
      ? 'domain-owner'
      : actor === 'phone' || actor === 'paired-device'
        ? 'paired-device'
        : 'owner',
    actor: actor.slice(0, 256),
    settledAt: decision.answeredAt
  }
}

/**
 * Lets a consumer ask domain owners through the ordinary decision ledger. The caller vouches for
 * which owner answered; this provider only keeps an agent's answer from replacing yours.
 */
export class WorkstreamsConsultationProvider {
  constructor(
    private readonly db: WorkstreamsDb,
    private readonly decisions: WorkstreamDecisions,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  private find(projectKey: string, consumer: string, decisionId: string) {
    for (const ws of this.db.listWorkstreams(projectKey, {
      includeArchived: true,
      includeRestricted: true
    })) {
      const decision = ws.decisions.find(({ id }) => id === decisionId)
      if (decision) {
        return decision.consultation && decision.requestedBy === consumer ? { ws, decision } : null
      }
    }
    return null
  }

  private holder(projectKey: string, workspaceId: string): WorkstreamRecord | null {
    const raw = workspaceIdentity(workspaceId)
    // members attached from a tool call can be claimed under the bare ID
    const ws =
      this.db.findActiveWorkspaceHolder(workspaceId) ?? this.db.findActiveWorkspaceHolder(raw)
    return ws?.projectKey === projectKey ? ws : null
  }

  async consult(projectKey: string, consumer: string, rawInput: unknown) {
    const params = scopeConsultParams.parse(rawInput)
    const receiptId = `scope.consult:${params.operationId}`
    const prior = this.db.getReceipt(projectKey, receiptId)
    if (prior) {
      return scopeConsultResult.parse(prior.result)
    }
    const refuse = (code: ConsultationRefusalCode, reason: string) =>
      scopeConsultResult.parse({
        status: 'refused',
        operationId: params.operationId,
        code,
        reason: reason.slice(0, 512)
      })
    const ws = this.holder(projectKey, params.workspaceId)
    if (!ws) {
      return refuse('not_in_workstream', 'No active workstream holds this workspace.')
    }
    const filed = await this.decisions.requestDecision({
      operationId: `scope-consult:${params.operationId}`,
      projectKey,
      workstreamId: ws.id,
      question: `${ws.name}: ${params.title}\n\n${params.body}`.slice(0, 2000),
      options: params.options,
      correlationId: params.correlationId,
      requestedBy: consumer,
      consultation: { domain: params.domain, answerBy: params.answerBy }
    })
    if (!filed.ok) {
      return refuse('refused', filed.reason)
    }
    const result = scopeConsultResult.parse({
      status: 'filed',
      operationId: params.operationId,
      decisionId: filed.decision.id,
      scopeId: ws.id
    })
    this.db.saveReceipt(projectKey, receiptId, 'scope.consult', result, this.nowMs())
    return result
  }

  read(projectKey: string, consumer: string, rawInput: unknown) {
    const { decisionIds } = consultationsGetParams.parse(rawInput)
    return consultationsGetResult.parse({
      consultations: decisionIds.map((id) => stateOf(id, this.find(projectKey, consumer, id)))
    })
  }

  async answer(projectKey: string, consumer: string, rawInput: unknown) {
    const params = consultationAnswerParams.parse(rawInput)
    return this.once(
      projectKey,
      consumer,
      'answer',
      params,
      consultationAnswerResult,
      async (ws) => {
        const actor = `${DOMAIN_OWNER}${params.domain}`
        const saved = ws.decisions.find(({ id }) => id === params.decisionId)
        // The same answer again, before its first reply was saved.
        if (saved?.answeredBy === actor && saved.answerOptionId === params.optionId) {
          return 'settled'
        }
        const settled = await this.decisions.settleDecision({
          projectKey,
          workstreamId: ws.id,
          decisionId: params.decisionId,
          optionId: params.optionId,
          text: params.text,
          actor,
          role: 'domain-owner',
          domain: params.domain
        })
        return settled.ok ? 'settled' : settled
      }
    )
  }

  async escalate(projectKey: string, consumer: string, rawInput: unknown) {
    const params = consultationEscalateParams.parse(rawInput)
    return this.once(
      projectKey,
      consumer,
      'escalate',
      params,
      consultationEscalateResult,
      async (ws) => {
        const passed = await this.decisions.passToOwner({
          operationId: `scope-escalate:${params.operationId}`,
          projectKey,
          workstreamId: ws.id,
          decisionId: params.decisionId,
          question: `${ws.name}: ${params.title}\n\n${params.body}`.slice(0, 2000),
          options: params.options
        })
        return passed.ok ? 'escalated' : passed
      }
    )
  }

  async withdraw(projectKey: string, consumer: string, rawInput: unknown) {
    const params = consultationWithdrawParams.parse(rawInput)
    return this.once(
      projectKey,
      consumer,
      'withdraw',
      params,
      consultationWithdrawResult,
      async (ws) => {
        withdrawDecisions(
          this.db,
          { projectKey, workstreamId: ws.id, now: this.nowMs(), reason: params.reason },
          ({ id }) => id === params.decisionId
        )
        await this.decisions.deliverSettlements(projectKey)
        return 'withdrawn'
      }
    )
  }

  /** Saves a success under its operation ID, so a caller that lost the reply gets it again. */
  private async once<Schema extends z.ZodType>(
    projectKey: string,
    consumer: string,
    kind: string,
    params: { operationId: string; decisionId: string },
    schema: Schema,
    apply: (ws: WorkstreamRecord) => Promise<string | { code: string; reason: string }>
  ): Promise<z.infer<Schema>> {
    const receiptId = `scope.consult-${kind}:${params.operationId}`
    const prior = this.db.getReceipt(projectKey, receiptId)
    if (prior) {
      return schema.parse(prior.result)
    }
    const { operationId } = params
    const found = this.find(projectKey, consumer, params.decisionId)
    const outcome = found
      ? await apply(found.ws)
      : { code: 'not_found', reason: 'Consultation not found.' }
    if (typeof outcome === 'string') {
      const result = schema.parse({ status: outcome, operationId })
      this.db.saveReceipt(projectKey, receiptId, `scope.consult-${kind}`, result, this.nowMs())
      return result
    }
    const known: ConsultationRefusalCode[] = ['not_found', 'invalid_option', 'owner_required']
    return schema.parse({
      status: 'refused',
      operationId,
      code: known.find((code) => code === outcome.code) ?? 'invalid_state',
      reason: outcome.reason.slice(0, 512)
    })
  }
}
