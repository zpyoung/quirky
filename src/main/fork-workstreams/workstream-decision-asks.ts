import { randomUUID } from 'node:crypto'
import {
  isTerminalAskStatus,
  type AskAnswer
} from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskQuestion, AskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'
import {
  DECISION_BATCH_WINDOW_MS,
  DECISION_REQUEST_ID_PREFIX,
  type Decision,
  type DecisionOption
} from '../../shared/fork-workstreams/workstream-decision-types'
import {
  decisionsInBatch,
  liaisonRouting
} from '../../shared/fork-workstreams/workstream-decision-rules'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  findDecision,
  oneLine,
  presentedOptions,
  presentedQuestion,
  requireState,
  userAnswerOf,
  type UserAnswer
} from './workstream-decision-records'
import {
  ANSWER_QUESTION_ID,
  readStoredAnswer,
  type EscalationAskRegistry
} from './workstream-escalation'

export type DecisionTarget = 'orchestrator' | 'liaison'

export type DecisionNotice = {
  notificationId: string
  title: string
  body: string
  worktreeId: string
  paneKey: string
  /** Where a tap opens the workstream dashboard; set on a batch, which spans several decisions. */
  workstream?: { workstreamId: string; hostId: string }
}

/** What the asks and their batches need from the host; the ledger adds callers and signals. */
export type DecisionAskDeps = {
  workstreams: {
    get(id: string): { workstream: Workstream }
    mutate(id: string, change: (draft: Workstream) => void): Promise<Workstream>
    /** The ids of the workstreams that are not archived. */
    activeIds(): Promise<string[]>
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

/**
 * Each waiting decision's ask and the batches that announce them. Asks on the liaison pane join a
 * batch; asks on the orchestrator pane notify one by one.
 */
export class DecisionAsks {
  private readonly open = new Map<string, OpenAsk>()
  private readonly batches = new Map<string, OpenBatch>()
  private readonly reanchoring = new Set<string>()
  private readonly generations = new Map<string, number>()
  private readonly panes = new Map<string, string | null>()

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
        ? { value: choice.optionId, label: choice.label, source: 'option' }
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

  /**
   * What the registry holds for an ask that is over; null while it is still open or unknown to the
   * registry. `answer` is null for an ask that ended without one.
   */
  async endedOutcome(askId: string): Promise<{ answer: UserAnswer | null } | null> {
    const stored = await this.deps.registry.getAnswer(askId)
    if (!stored || !isTerminalAskStatus(stored.status)) {
      return null
    }
    const read =
      stored.status === 'answered' || stored.status === 'partial'
        ? readStoredAnswer(stored.answers)
        : null
    return { answer: read ? userAnswerOf(read) : null }
  }

  /** Settles each waiting decision whose ask ended before anyone was listening; an ask that ended unanswered just loses its ask. */
  async reconcileEnded(
    settle: (workstreamId: string, decisionId: string, answer: UserAnswer) => Promise<void>
  ): Promise<void> {
    for (const workstreamId of await this.deps.workstreams.activeIds()) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      for (const decision of workstream.decisions ?? []) {
        if (decision.state !== 'waiting-on-you' || decision.askId === null) {
          continue
        }
        try {
          const ended = await this.endedOutcome(decision.askId)
          if (!ended) {
            continue
          }
          await (ended.answer
            ? settle(workstreamId, decision.id, ended.answer)
            : this.release({ workstreamId, decisionId: decision.id }, decision.askId))
        } catch (error) {
          console.warn('[workstreams] could not reconcile a decision ask', decision.id, error)
        }
      }
    }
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
    this.panes.set(askId, paneKey)
    return { askId, paneKey }
  }

  /** Cancels the ask of a decision that is over without an answer; the cancel is not read as the user declining. */
  withdraw(askId: string): void {
    this.cancelQuietly(askId)
  }

  /** Cancels an ask whose decision never got recorded; a request id is shared, so a decision that holds the ask keeps it. */
  discardUnlessRecorded(workstreamId: string, askId: string | null): void {
    if (askId === null || this.isRecorded(workstreamId, askId)) {
      return
    }
    this.cancelQuietly(askId)
  }

  private isRecorded(workstreamId: string, askId: string): boolean {
    try {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      return (workstream.decisions ?? []).some((decision) => decision.askId === askId)
    } catch {
      return false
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

  /** Routes each active workstream's decisions to where the liaison's state says they belong; safe to repeat after a partial move. */
  async reconcileRouting(seen: (workstream: Workstream) => void): Promise<void> {
    for (const workstreamId of await this.deps.workstreams.activeIds()) {
      try {
        const { workstream } = this.deps.workstreams.get(workstreamId)
        seen(workstream)
        if (liaisonRouting(workstream) === 'fallback') {
          await this.fallBack(workstreamId)
        }
      } catch (error) {
        console.warn('[workstreams] could not route decisions at startup', workstreamId, error)
      }
    }
  }

  /** A new liaison session sits on a new pane: asks left on the dead liaison's pane move to it. */
  async moveToLiaisonPane(workstreamId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const pane = this.deps.paneKeyFor(workstream, 'liaison')
    const stale = (workstream.decisions ?? []).filter(
      (decision) =>
        decision.state === 'waiting-on-you' &&
        decision.askId !== null &&
        decision.batchId !== null &&
        this.panes.get(decision.askId) !== pane
    )
    if (pane === null || stale.length === 0) {
      return
    }
    const sentBatches = new Set(
      stale.flatMap((decision) => (decision.sentAt === null ? [] : (decision.batchId ?? [])))
    )
    for (const decision of stale) {
      await this.reanchor(workstreamId, decision.id, 'liaison')
    }
    for (const batchId of sentBatches) {
      this.deps.dismissNotice(batchNotificationId(workstreamId, batchId))
    }
    const open = this.batches.get(workstreamId)
    if (open && !this.deps.canMove(workstreamId)) {
      await this.sendBatch(workstreamId, open.batchId)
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
      this.discardUnlessRecorded(workstreamId, ask.askId)
      throw error
    }
    this.notifyAsk(updated, findDecision(updated, decisionId), ask)
  }

  private async reanchor(
    workstreamId: string,
    decisionId: string,
    target: DecisionTarget = 'orchestrator'
  ): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const decision = findDecision(workstream, decisionId)
    const generation = this.nextGeneration(decision)
    if (decision.askId !== null) {
      this.cancelQuietly(decision.askId)
    }
    const ask = await this.register(
      workstream,
      decision.id,
      target,
      this.shownOf(decision),
      generation
    )
    const batchId = target === 'liaison' ? this.joinBatch(workstreamId) : null
    const outcome = { moved: false }
    let updated: Workstream
    try {
      updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
        const current = findDecision(draft, decisionId)
        if (current.state !== 'waiting-on-you' || current.askId !== decision.askId) {
          return
        }
        outcome.moved = true
        current.askId = ask.askId
        current.batchId = batchId
        current.sentAt = null
        current.updatedAt = new Date(this.deps.now()).toISOString()
      })
    } catch (error) {
      this.discardUnlessRecorded(workstreamId, ask.askId)
      throw error
    }
    if (!outcome.moved) {
      this.cancelQuietly(ask.askId)
      return
    }
    if (target === 'orchestrator') {
      this.notifyAsk(updated, findDecision(updated, decisionId), ask)
    }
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
        '',
      workstream: { workstreamId, hostId: updated.home.hostId }
    })
  }
}
