import { isOneShotReviewer } from '../../shared/fork-workstreams/pipeline-stage-rules'
import {
  LIAISON_ENVELOPE_BODY_MAX,
  MAX_WORKSTREAM_DECISIONS,
  type Decision,
  type DecisionOption,
  type DecisionSettlement,
  type DecisionState,
  type LiaisonSignal,
  type LiaisonSignalKind,
  type StandingRule
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { StageDecisionMeta } from '../../shared/fork-workstreams/workstream-pipeline-types'
import {
  nextDecisionNumber,
  precedentAllows
} from '../../shared/fork-workstreams/workstream-decision-rules'
import type {
  Workstream,
  WorkstreamDecisionListResult,
  WorkstreamDecisionRequestParams,
  WorkstreamDecisionSettleParams
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { liaisonAvatarRules, workstreamAvatarRules } from './workstream-avatar-rules'
import { workstreamError } from './workstream-escalation-port'

export type UserAnswer = { optionId: string | null; text: string | null; label: string }

const ONE_LINE_MAX = 160

export function oneLine(text: string, max = ONE_LINE_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

export function presentedQuestion(decision: Decision): string {
  return decision.presented?.question ?? decision.question
}

export function presentedOptions(decision: Decision): DecisionOption[] {
  return decision.presented?.options ?? decision.options
}

export function invalidArgument(message: string): PublicRpcError {
  return new PublicRpcError('invalid_argument', 'invalid_argument', [], undefined, message)
}

export function readChoice(
  decision: Decision,
  params: { optionId?: string; text?: string }
): UserAnswer {
  const text = params.text?.trim()
  if (params.optionId === undefined && !text) {
    throw invalidArgument('Answer with an option or some text.')
  }
  if (params.optionId !== undefined) {
    const option = presentedOptions(decision).find((candidate) => candidate.id === params.optionId)
    if (!option) {
      throw invalidArgument('That option is not one of the decision’s options.')
    }
    return { optionId: option.id, text: null, label: option.label }
  }
  return { optionId: null, text: text ?? '', label: text ?? '' }
}

export function findDecision(record: Workstream, decisionId: string): Decision {
  const decision = (record.decisions ?? []).find((candidate) => candidate.id === decisionId)
  if (!decision) {
    throw workstreamError('decision_not_found', 'That decision does not exist.', { decisionId })
  }
  return decision
}

export function requireState(decision: Decision, state: Decision['state']): void {
  if (decision.state !== state) {
    throw workstreamError('decision_state', `That decision is ${decision.state}.`, {
      state: decision.state
    })
  }
}

export function settlementOf(
  by: DecisionSettlement['by'],
  choice: UserAnswer,
  precedentId: string | null,
  reopened: boolean,
  at: string
): DecisionSettlement {
  return { by, optionId: choice.optionId, text: choice.text, precedentId, reopened, at }
}

/** The decision a request files; `decisionId` is minted by the caller because the ask is named after it. */
export function newDecision(
  draft: Workstream,
  params: WorkstreamDecisionRequestParams & { stage?: StageDecisionMeta | null },
  filed: {
    decisionId: string
    floor: Decision['floor']
    toLiaison: boolean
    askId: string | null
    batchId: string | null
    createdAt: string
    sourceKind?: Decision['source']['kind']
  }
): Decision {
  const sourceKind =
    filed.sourceKind ??
    (params.stage !== undefined && params.stage !== null
      ? 'pipeline'
      : params.workerSessionId !== undefined || params.requestId !== undefined
        ? 'worker-escalation'
        : 'orchestrator')
  return {
    id: filed.decisionId,
    number: nextDecisionNumber(draft),
    question: params.question,
    options: params.options.map((option) => ({ ...option })),
    presented: null,
    refs: {
      todoIds: [...(params.refs?.todoIds ?? [])],
      workerSessionIds: [...(params.refs?.workerSessionIds ?? [])]
    },
    floor: filed.floor,
    source: {
      kind: sourceKind,
      workerSessionId: params.workerSessionId ?? null,
      requestId: params.requestId ?? null
    },
    state: filed.toLiaison ? 'awaiting-liaison' : 'waiting-on-you',
    askId: filed.askId,
    batchId: filed.batchId,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: filed.createdAt,
    updatedAt: filed.createdAt,
    stage: params.stage ? structuredClone(params.stage) : null
  }
}

/** The answer a registry read yields (`readAnswer` / `readStoredAnswer`), in the shape a settlement takes. */
export function userAnswerOf(read: {
  optionId?: string
  text?: string
  label: string
}): UserAnswer {
  return { optionId: read.optionId ?? null, text: read.text ?? null, label: read.label }
}

/** True when a settlement records the same choice as `choice`. */
export function settlementMatches(
  settlement: DecisionSettlement | null,
  choice: UserAnswer
): boolean {
  return (
    settlement !== null &&
    settlement.optionId === choice.optionId &&
    settlement.text === choice.text
  )
}

export function answerPayload(answer: { optionId: string | null; text: string | null }): {
  optionId?: string
  text?: string
} {
  return {
    ...(answer.optionId === null ? {} : { optionId: answer.optionId }),
    ...(answer.text === null ? {} : { text: answer.text })
  }
}

function isCitedPrecedent(record: Workstream, decision: Decision): boolean {
  return (
    decision.retired === false &&
    (record.decisions ?? []).some((other) => other.settlement?.precedentId === decision.id)
  )
}

/**
 * Drops the oldest settled decisions that no live settlement leans on; unsettled ones and `keepId`
 * are never dropped. The highest-numbered decision is never dropped either: numbers come from the
 * retained maximum, so keeping it is what stops a number from being handed out twice.
 */
export function enforceDecisionCap(draft: Workstream, keepId?: string): void {
  const decisions = draft.decisions ?? []
  const highest = Math.max(0, ...decisions.map((decision) => decision.number))
  while (decisions.length > MAX_WORKSTREAM_DECISIONS) {
    const index = decisions.findIndex(
      (decision) =>
        decision.state === 'settled' &&
        decision.id !== keepId &&
        decision.number !== highest &&
        !isCitedPrecedent(draft, decision)
    )
    if (index === -1) {
      return
    }
    decisions.splice(index, 1)
  }
}

export function findReplayedRequest(
  workstream: Workstream,
  params: WorkstreamDecisionRequestParams
): Decision | null {
  if (params.workerSessionId === undefined || params.requestId === undefined) {
    return null
  }
  return (
    (workstream.decisions ?? []).find(
      (decision) =>
        decision.source.workerSessionId === params.workerSessionId &&
        decision.source.requestId === params.requestId
    ) ?? null
  )
}

export function decisionEnvelope(
  kind: string,
  decision: Decision,
  body: string
): LiaisonSignal['envelope'] {
  return {
    kind,
    threadId: decision.id,
    refs: { ...decision.refs, decisionIds: [decision.id] },
    body: body.slice(0, LIAISON_ENVELOPE_BODY_MAX)
  }
}

/** The wake for a decision event. An answer's label leads the body, so the envelope's cut can only trim the question. */
export function decisionSignal(
  kind: LiaisonSignalKind,
  decision: Decision,
  summary: string,
  extra: { by?: 'user' | 'liaison'; answer?: UserAnswer } = {}
): LiaisonSignal {
  const body = extra.answer ? `${extra.answer.label}\n${decision.question}` : decision.question
  return {
    kind,
    subject: decision.id,
    summary: oneLine(summary),
    ...(extra.by ? { by: extra.by } : {}),
    ...(extra.answer ? { answer: answerPayload(extra.answer) } : {}),
    envelope: decisionEnvelope(kind, decision, body)
  }
}

export function ruleSignal(
  rule: Pick<StandingRule, 'id' | 'text'>,
  summary: string
): LiaisonSignal {
  return {
    kind: 'rule-changed',
    subject: rule.id,
    summary: oneLine(summary),
    by: 'user',
    envelope: {
      kind: 'rule-changed',
      threadId: null,
      refs: { todoIds: [], workerSessionIds: [], decisionIds: [] },
      body: summary.slice(0, LIAISON_ENVELOPE_BODY_MAX)
    }
  }
}

export function retirePrecedent(draft: Workstream, replaced: DecisionSettlement, at: string): void {
  if (replaced.precedentId === null) {
    return
  }
  const decision = (draft.decisions ?? []).find(
    (candidate) => candidate.id === replaced.precedentId
  )
  if (decision) {
    decision.retired = true
    return
  }
  const rule = (draft.rules ?? []).find((candidate) => candidate.id === replaced.precedentId)
  if (rule) {
    rule.removedAt ??= at
  }
}

/** The ledger as `workstream.decisionList` returns it, with the avatar rules that guide the liaison when there are any. */
export function decisionListOf(
  workstream: Workstream,
  state: DecisionState | undefined
): WorkstreamDecisionListResult {
  const decisions = (workstream.decisions ?? []).filter(
    (decision) => state === undefined || decision.state === state
  )
  const avatarRules = liaisonAvatarRules(workstream)
  return {
    decisions: structuredClone(decisions),
    rules: structuredClone(workstream.rules ?? []),
    ...(avatarRules.length === 0 ? {} : { avatarRules })
  }
}

/** Settles a decision for the liaison on a user answer, a standing rule or a guiding avatar rule it cites; a floor decision is never the liaison's to settle. */
export function settleByLiaison(
  draft: Workstream,
  params: WorkstreamDecisionSettleParams,
  choice: UserAnswer,
  at: string
): void {
  const decision = findDecision(draft, params.decisionId)
  if (decision.floor !== null) {
    throw workstreamError(
      'decision_on_floor',
      'That decision needs you; the liaison cannot settle it.',
      {
        floor: decision.floor
      }
    )
  }
  const run = draft.pipelineRun
  if (
    choice.optionId === 'more-rounds' &&
    decision.stage?.kind === 'round-cap' &&
    run?.id === decision.stage.pipelineRunId &&
    run.definition.stages.some(
      (stage) => stage.id === decision.stage?.stageId && isOneShotReviewer(stage)
    )
  ) {
    throw workstreamError(
      'decision_on_floor',
      'Only the owner can authorize a reviewer revision.',
      {
        floor: 'required-stage'
      }
    )
  }
  requireState(decision, 'awaiting-liaison')
  if (!precedentAllows(draft, decision, params.precedentId, workstreamAvatarRules(draft))) {
    throw workstreamError(
      'precedent_not_allowed',
      'Cite one of your earlier answers, a standing rule or a confirmed avatar rule.',
      {
        precedentId: params.precedentId
      }
    )
  }
  decision.state = 'settled'
  decision.settlement = settlementOf('liaison', choice, params.precedentId, false, at)
  decision.updatedAt = at
  const summary = `Decision ${decision.number} settled by the liaison: ${oneLine(choice.label)}`
  draft.activity.push({ at, kind: 'decision-settled', summary, subject: decision.id })
  enforceDecisionCap(draft, decision.id)
}

/** Replaces a settled decision's settlement with the user's correction, keeping the old one in its history. */
export function reopenDecision(
  draft: Workstream,
  decisionId: string,
  choice: UserAnswer,
  at: string
): void {
  const decision = findDecision(draft, decisionId)
  requireState(decision, 'settled')
  if (decision.settlement) {
    decision.history = [...decision.history, decision.settlement]
    retirePrecedent(draft, decision.settlement, at)
  }
  decision.settlement = settlementOf('user', choice, null, true, at)
  decision.updatedAt = at
  const summary = `Decision ${decision.number} reopened: ${oneLine(choice.label)}`
  draft.activity.push({ at, kind: 'decision-reopened', summary, subject: decision.id })
  enforceDecisionCap(draft, decision.id)
}
