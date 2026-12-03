import { randomUUID } from 'node:crypto'
import type { AskAnswer } from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskQuestion, AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  DECISION_BATCH_WINDOW_MS,
  DECISION_REQUEST_ID_PREFIX,
  LIAISON_ENVELOPE_BODY_MAX,
  MAX_WORKSTREAM_DECISIONS,
  type Decision,
  type DecisionOption,
  type DecisionSettlement,
  type LiaisonSignal,
  type StandingRule
} from '../../shared/fork-workstreams/workstream-decision-types'
import { decisionsInBatch } from '../../shared/fork-workstreams/workstream-decision-rules'
import type {
  Workstream,
  WorkstreamDecisionRequestParams
} from '../../shared/fork-workstreams/workstream-types'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { ANSWER_QUESTION_ID, type EscalationAskRegistry } from './workstream-escalation'
import { workstreamError } from './workstream-escalation-port'

export type DecisionTarget = 'orchestrator' | 'liaison'

export type DecisionNotice = {
  notificationId: string
  title: string
  body: string
  worktreeId: string
  paneKey: string
}

/** What the asks and their batches need from the host; the ledger adds callers and signals. */
export type DecisionAskDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
  }
  registry: EscalationAskRegistry
  notify(notice: DecisionNotice): void
  dismissNotice(notificationId: string): void
  /** False when nothing in the workstream can move without the user. */
  canMove(workstreamId: string): boolean
  paneKeyFor(workstream: Workstream, target: DecisionTarget): string | null
  now(): number
  /** Returns the cancel for the timer it starts. */
  setTimer(fn: () => void, ms: number): () => void
}

export type OpenAsk = { workstreamId: string; decisionId: string }
export type UserAnswer = { optionId: string | null; text: string | null; label: string }
type OpenBatch = { batchId: string; openedAt: number; cancel: () => void }
type AskedDecision = { askId: string; paneKey: string | null }
type ShownQuestion = {
  question: string
  options: DecisionOption[]
  workerSessionId?: string | undefined
}

const GENERATION_SEGMENT = /^r\d+$/

/** The first ask of a decision has no generation; each re-anchor needs a new one because the registry is idempotent on the request id. */
export function decisionRequestId(
  workstreamId: string,
  decisionId: string,
  generation = 0
): string {
  const base = [DECISION_REQUEST_ID_PREFIX, workstreamId, decisionId]
  return (generation > 0 ? [...base, `r${generation}`] : base).join(':')
}

export function parseDecisionRequestId(requestId: string): OpenAsk | null {
  const [prefix, workstreamId, decisionId, generation, ...rest] = requestId.split(':')
  const wellFormed =
    prefix === DECISION_REQUEST_ID_PREFIX &&
    workstreamId &&
    decisionId &&
    rest.length === 0 &&
    (generation === undefined || GENERATION_SEGMENT.test(generation))
  return wellFormed ? { workstreamId, decisionId } : null
}

function parseGeneration(requestId: string): number {
  const segment = requestId.split(':')[3]
  return segment === undefined ? 0 : Number(segment.slice(1))
}

export function batchNotificationId(workstreamId: string, batchId: string): string {
  return `workstream-decisions:${workstreamId}:${batchId}`
}

export function askNotificationId(askId: string): string {
  return `ask-pending-${askId}`
}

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

function buildAskSpec(shown: ShownQuestion): AskSpec {
  const common = {
    id: ANSWER_QUESTION_ID,
    question: shown.question,
    header: shown.workerSessionId === undefined ? 'A decision needs you' : 'A worker needs you',
    required: true
  }
  const asked: AskQuestion =
    shown.options.length > 0
      ? {
          ...common,
          type: 'select',
          options: shown.options.map((option) => ({
            value: option.id,
            label: option.label,
            ...(option.description ? { description: option.description } : {})
          }))
        }
      : { ...common, type: 'text', multiline: true }
  return { questions: [asked] }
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

/**
 * Each waiting decision's ask and the batches that announce them. Asks on the liaison pane join a
 * batch; asks on the orchestrator pane notify one by one.
 */
export class DecisionAsks {
  private readonly open = new Map<string, OpenAsk>()
  private readonly batches = new Map<string, OpenBatch>()
  private readonly reanchoring = new Set<string>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly deps: DecisionAskDeps) {}

  adopt(askId: string, requestId: string): void {
    const owner = parseDecisionRequestId(requestId)
    if (!owner) {
      return
    }
    this.open.set(askId, owner)
    this.generations.set(
      owner.decisionId,
      Math.max(this.generations.get(owner.decisionId) ?? 0, parseGeneration(requestId))
    )
    this.adoptUnsentBatch(owner)
  }

  /** Takes a finished ask's owner, or nothing when the ask was cancelled to move it. */
  claim(askId: string): OpenAsk | null {
    const owner = this.open.get(askId) ?? null
    this.open.delete(askId)
    return this.reanchoring.delete(askId) ? null : owner
  }

  /** Answers the registry's ask for a decision; false when the ask is already over. */
  answer(askId: string, choice: UserAnswer): boolean {
    const answer: AskAnswer =
      choice.optionId !== null
        ? { value: choice.optionId, source: 'option' }
        : { value: choice.text ?? '', source: 'other' }
    return this.deps.registry.answer(askId, { [ANSWER_QUESTION_ID]: answer }, []).committed
  }

  /** An ask ended without an answer: the decision keeps waiting, with no ask. */
  async release(owner: OpenAsk, askId: string): Promise<void> {
    await this.deps.workstreams.mutate(owner.workstreamId, (draft) => {
      const decision = findDecision(draft, owner.decisionId)
      if (decision.askId === askId) {
        decision.askId = null
      }
    })
    this.deps.dismissNotice(askNotificationId(askId))
  }

  stop(): void {
    for (const batch of this.batches.values()) {
      batch.cancel()
    }
    this.batches.clear()
  }

  async register(
    workstream: Workstream,
    decisionId: string,
    target: DecisionTarget,
    shown: ShownQuestion,
    generation = 0
  ): Promise<AskedDecision> {
    const paneKey =
      this.deps.paneKeyFor(workstream, target) ??
      this.deps.paneKeyFor(workstream, target === 'liaison' ? 'orchestrator' : 'liaison')
    const { askId } = await this.deps.registry.register(
      buildAskSpec(shown),
      { paneKey, worktreeId: workstream.home.workspaceKey },
      { requestId: decisionRequestId(workstream.id, decisionId, generation) }
    )
    this.open.set(askId, { workstreamId: workstream.id, decisionId })
    return { askId, paneKey }
  }

  /** Cancels an ask whose decision never got recorded. */
  discard(askId: string | null): void {
    if (askId !== null) {
      this.cancelQuietly(askId)
    }
  }

  joinBatch(workstreamId: string): string {
    return (this.batches.get(workstreamId) ?? this.openBatch(workstreamId, `batch_${randomUUID()}`))
      .batchId
  }

  /** Announces a decision that now waits on the user, sending its batch at once when nothing can move. */
  async announce(
    workstream: Workstream,
    decision: Decision,
    ask: AskedDecision,
    target: DecisionTarget
  ): Promise<void> {
    if (target === 'orchestrator') {
      this.notifyAsk(workstream, decision, ask)
    } else if (decision.batchId !== null && !this.deps.canMove(workstream.id)) {
      await this.sendBatch(workstream.id, decision.batchId)
    }
  }

  /** Retires the notification a settled decision was part of, once nothing in it is still open. */
  retireNotice(
    record: Workstream,
    workstreamId: string,
    settled: { askId: string | null; batchId: string | null }
  ): void {
    const { askId, batchId } = settled
    if (batchId === null) {
      if (askId !== null) {
        this.deps.dismissNotice(askNotificationId(askId))
      }
      return
    }
    if (!decisionsInBatch(record, batchId).every((member) => member.state === 'settled')) {
      return
    }
    this.deps.dismissNotice(batchNotificationId(workstreamId, batchId))
    this.dropOpenBatch(workstreamId, batchId)
  }

  /** The liaison is gone: queued decisions and liaison-pane asks move to the orchestrator's chat. */
  async fallBack(workstreamId: string): Promise<void> {
    const decisions = this.deps.workstreams.get(workstreamId).workstream.decisions ?? []
    const sentBatches = new Set(
      decisions
        .filter((decision) => decision.state === 'waiting-on-you' && decision.sentAt !== null)
        .flatMap((decision) => (decision.batchId === null ? [] : [decision.batchId]))
    )
    for (const decision of decisions) {
      if (decision.state === 'awaiting-liaison') {
        await this.moveToFallback(workstreamId, decision.id)
      } else if (decision.state === 'waiting-on-you' && decision.batchId !== null) {
        await this.reanchor(workstreamId, decision.id)
      }
    }
    this.dropOpenBatch(workstreamId)
    for (const batchId of sentBatches) {
      this.deps.dismissNotice(batchNotificationId(workstreamId, batchId))
    }
  }

  private cancelQuietly(askId: string): void {
    this.reanchoring.add(askId)
    try {
      this.deps.registry.cancel(askId, 'agent')
    } finally {
      this.reanchoring.delete(askId)
      this.open.delete(askId)
    }
  }

  private notifyAsk(workstream: Workstream, decision: Decision, ask: AskedDecision): void {
    this.deps.notify({
      notificationId: askNotificationId(ask.askId),
      title: `${workstream.name}: a decision needs you`,
      body: presentedQuestion(decision),
      worktreeId: workstream.home.workspaceKey,
      paneKey: ask.paneKey ?? ''
    })
  }

  private shownOf(decision: Decision): ShownQuestion {
    return {
      question: presentedQuestion(decision),
      options: presentedOptions(decision),
      workerSessionId: decision.source.workerSessionId ?? undefined
    }
  }

  private async moveToFallback(workstreamId: string, decisionId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const decision = findDecision(workstream, decisionId)
    const ask = await this.register(workstream, decision.id, 'orchestrator', this.shownOf(decision))
    let updated: Workstream
    try {
      updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const current = findDecision(draft, decisionId)
        requireState(current, 'awaiting-liaison')
        current.state = 'waiting-on-you'
        current.askId = ask.askId
        current.updatedAt = new Date(this.deps.now()).toISOString()
      })
    } catch (error) {
      this.discard(ask.askId)
      throw error
    }
    this.notifyAsk(updated, findDecision(updated, decisionId), ask)
  }

  private async reanchor(workstreamId: string, decisionId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const decision = findDecision(workstream, decisionId)
    const generation = this.nextGeneration(decision)
    if (decision.askId !== null) {
      this.cancelQuietly(decision.askId)
    }
    const ask = await this.register(
      workstream,
      decision.id,
      'orchestrator',
      this.shownOf(decision),
      generation
    )
    const updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
      const current = findDecision(draft, decisionId)
      current.askId = ask.askId
      current.batchId = null
      current.sentAt = null
      current.updatedAt = new Date(this.deps.now()).toISOString()
    })
    this.notifyAsk(updated, findDecision(updated, decisionId), ask)
  }

  // after a restart with no live ask, earlier generations may exist, so a clock reading cannot collide with them
  private nextGeneration(decision: Decision): number {
    const known = this.generations.get(decision.id)
    const next = known !== undefined ? known + 1 : decision.askId === null ? this.deps.now() : 1
    this.generations.set(decision.id, next)
    return next
  }

  private openBatch(workstreamId: string, batchId: string): OpenBatch {
    const batch: OpenBatch = {
      batchId,
      openedAt: this.deps.now(),
      cancel: this.deps.setTimer(() => {
        void this.sendBatch(workstreamId, batchId)
      }, DECISION_BATCH_WINDOW_MS)
    }
    this.batches.set(workstreamId, batch)
    return batch
  }

  private dropOpenBatch(workstreamId: string, batchId?: string): void {
    const open = this.batches.get(workstreamId)
    if (open && (batchId === undefined || open.batchId === batchId)) {
      open.cancel()
      this.batches.delete(workstreamId)
    }
  }

  private adoptUnsentBatch(owner: OpenAsk): void {
    try {
      const decision = findDecision(
        this.deps.workstreams.get(owner.workstreamId).workstream,
        owner.decisionId
      )
      if (
        decision.batchId !== null &&
        decision.sentAt === null &&
        !this.batches.has(owner.workstreamId)
      ) {
        this.openBatch(owner.workstreamId, decision.batchId)
      }
    } catch (error) {
      console.warn('[workstreams] could not adopt a decision batch', owner.workstreamId, error)
    }
  }

  private async sendBatch(workstreamId: string, batchId: string): Promise<void> {
    if (this.batches.get(workstreamId)?.batchId !== batchId) {
      return
    }
    this.dropOpenBatch(workstreamId)
    const stamped: Decision[] = []
    let updated: Workstream
    try {
      updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        for (const decision of decisionsInBatch(draft, batchId)) {
          if (decision.state === 'waiting-on-you' && decision.sentAt === null) {
            decision.sentAt = new Date(this.deps.now()).toISOString()
            stamped.push(decision)
          }
        }
      })
    } catch (error) {
      console.warn('[workstreams] could not send a decision batch', workstreamId, error)
      return
    }
    if (stamped.length === 0) {
      return
    }
    this.deps.notify({
      notificationId: batchNotificationId(workstreamId, batchId),
      title: stamped.length === 1 ? '1 decision needs you' : `${stamped.length} decisions need you`,
      body: oneLine(stamped.map((decision) => presentedQuestion(decision)).join(' · '), 240),
      worktreeId: updated.home.workspaceKey,
      paneKey:
        this.deps.paneKeyFor(updated, 'liaison') ??
        this.deps.paneKeyFor(updated, 'orchestrator') ??
        ''
    })
  }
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

/** Drops the oldest settled decisions that no live settlement leans on; unsettled ones are never dropped. */
export function enforceDecisionCap(draft: Workstream): void {
  const decisions = draft.decisions ?? []
  while (decisions.length > MAX_WORKSTREAM_DECISIONS) {
    const index = decisions.findIndex(
      (decision) => decision.state === 'settled' && !isCitedPrecedent(draft, decision)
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
