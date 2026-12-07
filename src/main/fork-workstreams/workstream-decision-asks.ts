import {
  isTerminalAskStatus,
  type AskAnswer
} from '../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import {
  decisionsInBatch,
  liaisonRouting
} from '../../shared/fork-workstreams/workstream-decision-rules'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { buildAskSpec, type ShownQuestion } from './workstream-decision-ask-spec'
import {
  offerDecisionToAvatar,
  resolveDecisionItem,
  type DecisionAvatarPort
} from './workstream-decision-avatar'
import { batchNotificationId, DecisionBatches } from './workstream-decision-batches'
import { sendDecisionNow } from './workstream-decision-send-now'
import {
  askNotificationId,
  decisionRequestId,
  parseDecisionRequestId,
  parseGeneration,
  type OpenAsk
} from './workstream-decision-request-ids'
import {
  findDecision,
  presentedOptions,
  presentedQuestion,
  userAnswerOf,
  type UserAnswer
} from './workstream-decision-records'
import {
  ANSWER_QUESTION_ID,
  readStoredAnswer,
  type EscalationAskRegistry
} from './workstream-escalation'

export { decisionRequestId, parseDecisionRequestId }
export type { DecisionAvatarPort, OpenAsk }

export type DecisionTarget = 'orchestrator' | 'liaison'

export type DecisionNotice = {
  notificationId: string
  title: string
  body: string
  worktreeId: string
  paneKey: string
  /** Where a tap opens the workstream dashboard; set on a batch, which spans several decisions. */
  workstream?: { workstreamId: string; hostId: string }
  /** `agent-session` when `paneKey` is a structured chat, which a tap reveals by its tab instead of focusing a terminal leaf. */
  surface?: 'agent-session'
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
  /** This host's avatar hold. Absent, or with no live lease, decisions batch as they always have. */
  avatar?: DecisionAvatarPort
}

export type AskedDecision = { askId: string; paneKey: string | null }
/** Settles a waiting decision from a user's answer while it still holds `expectedAskId`; the ledger owns the write. */
export type SettleFromUser = (
  workstreamId: string,
  decisionId: string,
  answer: UserAnswer,
  expectedAskId: string | null
) => Promise<void>

const MAX_REANCHOR_ATTEMPTS = 3

/** The pane a decision's ask belongs on now: the liaison's only while it is enabled and not stopped. */
export function routingTarget(record: Workstream): DecisionTarget {
  return liaisonRouting(record) === 'liaison' ? 'liaison' : 'orchestrator'
}

/**
 * Each waiting decision's ask and the batches that announce them. Asks on the liaison pane join a
 * batch; asks on the orchestrator pane notify one by one. An ask is only ever swapped for another
 * through a compare-and-set on the decision's current ask id, after the old ask has ended.
 */
export class DecisionAsks {
  private readonly open = new Map<string, OpenAsk>()
  private readonly batches: DecisionBatches
  private readonly reanchoring = new Set<string>()
  private readonly generations = new Map<string, number>()
  private readonly panes = new Map<string, string | null>()

  constructor(
    private readonly deps: DecisionAskDeps,
    private readonly settle: SettleFromUser
  ) {
    this.batches = new DecisionBatches(deps)
  }

  /** Takes over an ask left across a restart. An ask no decision holds was registered but never recorded, so it is cancelled. */
  adopt(askId: string, requestId: string): void {
    const owner = parseDecisionRequestId(requestId)
    if (!owner) {
      return
    }
    this.generations.set(
      owner.decisionId,
      Math.max(this.generations.get(owner.decisionId) ?? 0, parseGeneration(requestId))
    )
    if (!this.isRecorded(owner.workstreamId, askId)) {
      this.cancelQuietly(askId)
      return
    }
    this.open.set(askId, owner)
    this.deps.registry.touch(askId)
    this.batches.adoptUnsent(owner)
  }

  /** The decision whose open ask is `askId`, without taking it. */
  ownerOf(askId: string): OpenAsk | null {
    return this.open.get(askId) ?? null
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
  async reconcileEnded(): Promise<void> {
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
            ? this.settle(workstreamId, decision.id, ended.answer, decision.askId)
            : this.release({ workstreamId, decisionId: decision.id }, decision.askId))
        } catch (error) {
          console.warn('[workstreams] could not reconcile a decision ask', decision.id, error)
        }
      }
    }
  }

  stop(): void {
    this.batches.stop()
  }

  async register(
    workstream: Workstream,
    decisionId: string,
    target: DecisionTarget,
    shown: ShownQuestion,
    generation = 0
  ): Promise<AskedDecision> {
    const paneKey = this.resolvedPane(workstream, target)
    const { askId } = await this.deps.registry.register(
      buildAskSpec(shown),
      { paneKey, worktreeId: workstream.home.workspaceKey },
      { requestId: decisionRequestId(workstream.id, decisionId, generation) }
    )
    this.open.set(askId, { workstreamId: workstream.id, decisionId })
    this.panes.set(askId, paneKey)
    this.generations.set(decisionId, Math.max(this.generations.get(decisionId) ?? 0, generation))
    return { askId, paneKey }
  }

  /** The pane an ask for `target` lands on: that seat's, or the other seat's when it has none. */
  private resolvedPane(workstream: Workstream, target: DecisionTarget): string | null {
    return (
      this.deps.paneKeyFor(workstream, target) ??
      this.deps.paneKeyFor(workstream, target === 'liaison' ? 'orchestrator' : 'liaison')
    )
  }

  /**
   * True when the record no longer routes to `target` or its seat sits on another pane than the
   * prepared ask, so the ask must be registered again. A pinned ask stays on its seat whatever the
   * routing says.
   */
  seatChanged(
    draft: Workstream,
    target: DecisionTarget,
    ask: AskedDecision | null,
    pinned = false
  ): boolean {
    return (
      (!pinned && routingTarget(draft) !== target) ||
      (ask !== null && this.resolvedPane(draft, target) !== ask.paneKey)
    )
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

  /** The liaison batch a passed decision joins; null while the avatar is present here, which takes it at once. */
  joinBatch(workstreamId: string): string | null {
    return this.deps.avatar?.isPresent() === true ? null : this.batches.join(workstreamId)
  }

  /** Announces a decision that now waits on the user; a liaison-pane one with no batch goes to the avatar. */
  async announce(
    workstream: Workstream,
    decision: Decision,
    ask: AskedDecision,
    target: DecisionTarget
  ): Promise<void> {
    if (target === 'orchestrator') {
      this.notifyAsk(workstream, decision, ask)
    } else if (decision.batchId === null) {
      await this.offerToAvatar(workstream, decision)
    } else if (!this.deps.canMove(workstream.id)) {
      await this.batches.send(workstream.id, decision.batchId)
    }
  }

  private async offerToAvatar(workstream: Workstream, decision: Decision): Promise<void> {
    const canMove = this.deps.canMove(workstream.id)
    if (offerDecisionToAvatar(this.deps.avatar, workstream, decision, canMove) === 'direct') {
      await this.sendNow(workstream.id, decision.id)
    }
  }

  /**
   * Sends one waiting decision to the user at once, for a decision the avatar held and didn't get
   * to; it never waits through a liaison window, after a restart included.
   */
  sendNow(workstreamId: string, decisionId: string, note: string | null = null): Promise<boolean> {
    return sendDecisionNow(this.deps.workstreams, this.batches, workstreamId, decisionId, note)
  }

  /** Retires the notification a settled decision was part of, once nothing in it is still open, and its avatar item. */
  retireNotice(
    record: Workstream,
    workstreamId: string,
    settled: { decisionId: string; askId: string | null; batchId: string | null }
  ): void {
    const { askId, batchId } = settled
    resolveDecisionItem(this.deps.avatar, workstreamId, settled.decisionId)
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
    this.batches.drop(workstreamId, batchId)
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
    this.batches.drop(workstreamId)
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
        await this.reanchorUnasked(workstreamId)
      } catch (error) {
        console.warn('[workstreams] could not route decisions at startup', workstreamId, error)
      }
    }
  }

  /**
   * A waiting decision with no ask, from an ask that ended or a move a crash cut short, gets a new
   * ask on the pane its routing names now, and so a new or re-armed batch if that is the liaison's.
   * One that sat on the orchestrator stays there, since a fallback ask holds its pane until answered.
   */
  private async reanchorUnasked(workstreamId: string): Promise<void> {
    const { workstream } = this.deps.workstreams.get(workstreamId)
    const unasked = (workstream.decisions ?? []).filter(
      (decision) => decision.state === 'waiting-on-you' && decision.askId === null
    )
    for (const decision of unasked) {
      await this.reanchor(workstreamId, decision.id, decision.batchId === null)
    }
    const followed = unasked.filter((decision) => decision.batchId !== null)
    const open = this.batches.openBatchId(workstreamId)
    if (followed.length > 0 && open !== null && !this.deps.canMove(workstreamId)) {
      await this.batches.send(workstreamId, open)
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
      await this.reanchor(workstreamId, decision.id)
    }
    for (const batchId of sentBatches) {
      this.deps.dismissNotice(batchNotificationId(workstreamId, batchId))
    }
    const open = this.batches.openBatchId(workstreamId)
    if (open !== null && !this.deps.canMove(workstreamId)) {
      await this.batches.send(workstreamId, open)
    }
  }

  /** Each ask gets a request id of its own, because the registry is idempotent on it and would hand back an ended ask. */
  nextGeneration(decision: Decision): number {
    const known = this.generations.get(decision.id)
    // with no generation known after a restart, earlier ones may exist, so a clock reading cannot collide with them
    const next = known === undefined ? this.deps.now() : known + 1
    this.generations.set(decision.id, next)
    return next
  }

  private cancelQuietly(askId: string): boolean {
    this.reanchoring.add(askId)
    try {
      return this.deps.registry.cancel(askId, 'agent').committed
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
      paneKey: ask.paneKey ?? '',
      surface: 'agent-session'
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
    for (let attempt = 0; attempt < MAX_REANCHOR_ATTEMPTS; attempt += 1) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const decision = findDecision(workstream, decisionId)
      if (decision.state !== 'awaiting-liaison') {
        return
      }
      const ask = await this.register(
        workstream,
        decision.id,
        'orchestrator',
        this.shownOf(decision),
        this.nextGeneration(decision)
      )
      const outcome: { result: 'moved' | 'stale' | 'rerouted' } = { result: 'stale' }
      let updated: Workstream
      try {
        updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
          const current = findDecision(draft, decisionId)
          if (current.state !== 'awaiting-liaison') {
            return
          }
          if (this.seatChanged(draft, 'orchestrator', ask)) {
            outcome.result = routingTarget(draft) === 'orchestrator' ? 'rerouted' : 'stale'
            return
          }
          outcome.result = 'moved'
          current.state = 'waiting-on-you'
          current.askId = ask.askId
          current.updatedAt = new Date(this.deps.now()).toISOString()
        })
      } catch (error) {
        this.discardUnlessRecorded(workstreamId, ask.askId)
        throw error
      }
      if (outcome.result === 'moved') {
        this.notifyAsk(updated, findDecision(updated, decisionId), ask)
        return
      }
      this.cancelQuietly(ask.askId)
      if (outcome.result === 'stale') {
        return
      }
    }
  }

  /**
   * Gives a waiting decision a new ask on the pane its routing names now. The old ask is closed
   * first, so nothing can answer it afterwards; when it already holds an answer, that answer
   * settles the decision and nothing moves.
   */
  private async reanchor(
    workstreamId: string,
    decisionId: string,
    stayOnOrchestrator = false
  ): Promise<void> {
    for (let attempt = 0; attempt < MAX_REANCHOR_ATTEMPTS; attempt += 1) {
      const { workstream } = this.deps.workstreams.get(workstreamId)
      const decision = findDecision(workstream, decisionId)
      if (decision.state !== 'waiting-on-you') {
        return
      }
      if (
        decision.askId !== null &&
        !(await this.closeAsk(workstreamId, decisionId, decision.askId))
      ) {
        return
      }
      const target = stayOnOrchestrator ? 'orchestrator' : routingTarget(workstream)
      const ask = await this.register(
        workstream,
        decision.id,
        target,
        this.shownOf(decision),
        this.nextGeneration(decision)
      )
      const batchId = target === 'liaison' ? this.batches.join(workstreamId) : null
      const outcome: { result: 'moved' | 'stale' | 'rerouted' } = { result: 'stale' }
      let updated: Workstream
      try {
        updated = await this.deps.workstreams.mutate(workstreamId, (draft) => {
          const current = findDecision(draft, decisionId)
          if (current.state !== 'waiting-on-you' || current.askId !== decision.askId) {
            return
          }
          if (this.seatChanged(draft, target, ask, stayOnOrchestrator)) {
            outcome.result = 'rerouted'
            return
          }
          outcome.result = 'moved'
          current.askId = ask.askId
          current.batchId = batchId
          current.sentAt = null
          current.updatedAt = new Date(this.deps.now()).toISOString()
        })
      } catch (error) {
        this.discardUnlessRecorded(workstreamId, ask.askId)
        throw error
      }
      if (outcome.result === 'moved') {
        if (target === 'orchestrator') {
          this.notifyAsk(updated, findDecision(updated, decisionId), ask)
        }
        return
      }
      this.cancelQuietly(ask.askId)
      if (outcome.result === 'stale') {
        return
      }
    }
  }

  /** True once the decision's ask is over and unanswered; an answer it already holds settles the decision and gives false. */
  private async closeAsk(
    workstreamId: string,
    decisionId: string,
    askId: string
  ): Promise<boolean> {
    if (this.cancelQuietly(askId)) {
      return true
    }
    const ended = await this.endedOutcome(askId)
    if (!ended?.answer) {
      return true
    }
    await this.settle(workstreamId, decisionId, ended.answer, askId)
    return false
  }
}
