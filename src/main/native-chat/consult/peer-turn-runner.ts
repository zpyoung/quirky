// One brief to one peer session: send it, follow the turn it opens or is steered into, and read back
// the peer's final reply, its usage, or why it failed. Never more than one brief per peer session at
// a time, so the turn a brief opens is always the one keyed by its own submission.

import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle,
  AgentJournalTurnOutcome
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionContextUsage } from '../../../shared/agent-session-context-usage'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-turn-completion-wire'
import { finalReply, turnItems } from '../../../shared/agent-journal-turn-reply'
import { readAgentSessionUsageLimit } from '../../../shared/agent-session-usage-limit'
import { turnBriefWasSteeredInto, turnOpenedByBrief, type BriefTurn } from './brief-turn-lookup'
import {
  failed,
  rejectedResult,
  type PeerFailure,
  type PeerTurnResult,
  type PeerUsage
} from './peer-turn-result'
import { peerUsage, sessionCostBefore } from './peer-turn-usage'
import type { QueuedMessageState } from '../agent-session-journal/queued-message-table'
import {
  NATIVE_CHAT_TOOL_ROW_VERB_COPY,
  nativeChatToolLineLabel
} from '../../../shared/native-chat-tool-line-label'
import type {
  StructuredSessionTurn,
  StructuredSessionTurnOutcome
} from '../../runtime/orchestration/send-agent-turn'

/** What a peer turn reads of the host. */
/** Sends one message into a chat the way `sendAgentTurn` does, and answers its outcome. */
export type ConsultTurnSend = (send: {
  sessionId: string
  callerKey: string
  turn: StructuredSessionTurn
}) => Promise<StructuredSessionTurnOutcome>

export type PeerTurnHost = {
  sendTurn: ConsultTurnSend
  subscribe(input: {
    id: string
    sessionId: string
    emit: (event: unknown) => void
  }): Promise<() => void>
  subscribeTurnCompletions(subscriber: {
    id: string
    emit: (event: AgentSessionTurnCompletionEvent) => void
  }): () => void
  journalSnapshot(sessionId: string): Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>>
  cancelTurn(sessionId: string, turnId: string): Promise<void>
  /** Where a queued card stands; null when the queue no longer holds it. */
  queuedCardState(sessionId: string, messageId: string): Promise<QueuedMessageState | null>
  /** Takes a card that has not gone out off the queue; a no-op for one that has. */
  withdrawQueuedCard(sessionId: string, messageId: string): Promise<void>
  /** The session's runtime fence, or null when it has no record. */
  fence(sessionId: string): number | null
}

export type PeerTurnRequest = {
  host: PeerTurnHost
  sessionId: string
  callerKey: string
  body: AgentJournalMessageItem
  operationId: string
  /** No timeout when absent, as for a lead turn that may wait on the owner. */
  timeoutMs?: number
  /** `queue` waits behind the session's active turn; `now` refuses a busy session. */
  delivery?: 'now' | 'queue'
  /** The peer's current activity, at most once per `activityIntervalMs`; null once the turn ends. */
  onActivity?: (activity: string | null) => void
  activityIntervalMs?: number
  /** Aborting it stops the turn; what the peer wrote so far comes back as `incomplete`. */
  stop?: AbortSignal
  now?: () => number
}

const CONTEXT_LIMIT_SHARE = 0.95
const DEFAULT_ACTIVITY_INTERVAL_MS = 1_000
/** How long a stopped brief's turn may take to open before the stop is taken as final. */
const STOPPED_TURN_OPEN_GRACE_MS = 30_000
/** A brief's own turn is journaled just after the agent takes it, so one steered into a turn that
 *  ended waits this long before that turn is read as its answer. */
const OWN_TURN_OPEN_GRACE_MS = 1_000

let subscriptionSequence = 0

/** Sends the brief and resolves once its turn has ended, however it ended. Never throws for a
 *  peer's own failure; a fault in the host plumbing still throws. */
export async function runPeerTurn(request: PeerTurnRequest): Promise<PeerTurnResult> {
  const fence = request.host.fence(request.sessionId)
  if (fence === null) {
    return failed('unavailable', 'The peer session no longer exists.')
  }
  if (request.stop?.aborted) {
    return failed('stopped', 'Stopped.')
  }
  const watch = new PeerTurnWatch(request)
  await watch.start()
  try {
    const sent = await request.host.sendTurn({
      sessionId: request.sessionId,
      callerKey: request.callerKey,
      turn: {
        body: request.body,
        delivery: request.delivery ?? 'now',
        operationId: request.operationId,
        expectedRuntimeFence: fence
      }
    })
    if (sent.kind === 'refused') {
      return failed('unavailable', sent.refusal.message)
    }
    if (sent.kind === 'queued') {
      return request.delivery === 'queue'
        ? await watch.settled({ queuedCardId: sent.queued.messageId })
        : failed('crashed', 'The peer was busy with another brief.')
    }
    if (sent.submission?.dispatchState === 'rejected') {
      return rejectedResult(sent.submission)
    }
    return await watch.settled({ clientMessageId: sent.clientMessageId })
  } finally {
    watch.dispose()
  }
}

class PeerTurnWatch {
  /** Null while a queued brief has not gone out. */
  private submissionKey: string | null = null
  private queuedCardId: string | null = null
  private turnId: string | null = null
  private readonly completions = new Map<string, AgentJournalTurnOutcome>()
  private completionsSeen = 0
  private resolve: ((result: PeerTurnResult) => void) | null = null
  private result: PeerTurnResult | null = null
  private stopRequested = false
  /** Stopped before its turn opened: cancel the turn as soon as it does. */
  private cancelWhenOpened = false
  private openGrace: ReturnType<typeof setTimeout> | null = null
  private ownTurnGrace: ReturnType<typeof setTimeout> | null = null
  private ownTurnGraceOver = false
  private cancelledSteeredTurnId: string | null = null
  private withdrawnAfterRefusalOf: string | null = null
  private timedOut = false
  private evaluating: Promise<void> | null = null
  private reevaluate = false
  private lastActivity: string | null = null
  private lastActivityAt = Number.NEGATIVE_INFINITY
  private pendingActivity: ReturnType<typeof setTimeout> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposers: (() => void)[] = []

  constructor(private readonly request: PeerTurnRequest) {}

  private completed(): AgentJournalTurnOutcome | null {
    const byTurn = this.turnId === null ? undefined : this.completions.get(this.turnId)
    const bySubmission =
      this.submissionKey === null ? undefined : this.completions.get(this.submissionKey)
    return byTurn ?? bySubmission ?? null
  }

  private now(): number {
    return this.request.now?.() ?? Date.now()
  }

  async start(): Promise<void> {
    const id = `consult:peer-turn:${this.request.sessionId}:${(subscriptionSequence += 1)}`
    this.disposers.push(
      this.request.host.subscribeTurnCompletions({
        id,
        emit: (event) => {
          if (
            event.type !== 'completion' ||
            event.completion.sessionId !== this.request.sessionId
          ) {
            return
          }
          // the edge can land before the snapshot names this brief's turn, so keep every one
          this.completions.set(event.completion.turnId, event.completion.outcome)
          this.completionsSeen += 1
          this.poke()
        }
      })
    )
    this.disposers.push(
      await this.request.host.subscribe({
        id,
        sessionId: this.request.sessionId,
        emit: () => this.poke()
      })
    )
  }

  settled(sent: { clientMessageId: string } | { queuedCardId: string }): Promise<PeerTurnResult> {
    if ('queuedCardId' in sent) {
      this.queuedCardId = sent.queuedCardId
    } else {
      this.submissionKey = agentJournalSubmissionKey(sent.clientMessageId)
    }
    const promise = new Promise<PeerTurnResult>((resolve) => {
      this.resolve = resolve
    })
    const { timeoutMs } = this.request
    if (timeoutMs !== undefined) {
      this.timer = setTimeout(() => {
        this.timedOut = true
        void this.cancel()
      }, timeoutMs)
    }
    const { stop } = this.request
    if (stop) {
      const onStop = (): void => {
        this.stopRequested = true
        void this.cancel()
      }
      if (stop.aborted) {
        onStop()
      } else {
        stop.addEventListener('abort', onStop, { once: true })
        this.disposers.push(() => stop.removeEventListener('abort', onStop))
      }
    }
    this.poke()
    return promise
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    if (this.pendingActivity) {
      clearTimeout(this.pendingActivity)
    }
    if (this.openGrace) {
      clearTimeout(this.openGrace)
    }
    if (this.ownTurnGrace) {
      clearTimeout(this.ownTurnGrace)
    }
    this.disposers.forEach((dispose) => dispose())
    this.disposers = []
  }

  private async cancel(): Promise<void> {
    if (this.turnId === null) {
      await this.evaluate()
    }
    if (this.result) {
      return
    }
    if (this.turnId === null) {
      // the brief was sent, so its turn is still to open: cancel it then, or it runs unobserved
      this.cancelWhenOpened = true
      this.openGrace ??= setTimeout(() => {
        this.finish(this.interruptedResult(null, null))
      }, STOPPED_TURN_OPEN_GRACE_MS)
      if (this.queuedCardId === null) {
        this.poke()
      } else {
        await this.withdrawCard(this.queuedCardId)
      }
      return
    }
    await this.cancelOpenedTurn(this.turnId)
  }

  private async withdrawCard(cardId: string): Promise<void> {
    await this.request.host
      .withdrawQueuedCard(this.request.sessionId, cardId)
      .catch(() => undefined)
    this.poke()
  }

  private async cancelOpenedTurn(turnId: string): Promise<void> {
    await this.request.host.cancelTurn(this.request.sessionId, turnId).catch(() => undefined)
    this.poke()
  }

  private poke(): void {
    if (this.resolve === null || this.result) {
      return
    }
    if (this.evaluating) {
      this.reevaluate = true
      return
    }
    this.evaluating = this.evaluate().finally(() => {
      this.evaluating = null
      if (this.reevaluate) {
        this.reevaluate = false
        this.poke()
      }
    })
  }

  private async evaluate(): Promise<void> {
    if (this.result) {
      return
    }
    const completionsBefore = this.completionsSeen
    // read ahead of the snapshot, so a card that settled holds no hand-off the snapshot lacks
    const cardState =
      this.queuedCardId === null
        ? null
        : await this.request.host.queuedCardState(this.request.sessionId, this.queuedCardId)
    const snapshot = await this.request.host.journalSnapshot(this.request.sessionId)
    if (this.completionsSeen !== completionsBefore) {
      // a snapshot read before the completion edge can predate the turn's last rows
      return this.evaluate()
    }
    const submission = this.followedSubmission(snapshot.submissions)
    if (this.queuedCardId !== null && (!submission || submission.dispatchState === 'rejected')) {
      // a card the queue still holds goes out again, under another submission
      if (cardState !== 'waiting' && cardState !== 'dispatched') {
        this.finish(
          cardState === 'returned' ? rejectedResult(submission) : this.interruptedResult(null, null)
        )
      } else if (
        this.cancelWhenOpened &&
        submission &&
        this.withdrawnAfterRefusalOf !== submission.clientMessageId
      ) {
        // cancelling the turn it was steered into put the card back on the queue
        this.withdrawnAfterRefusalOf = submission.clientMessageId
        void this.withdrawCard(this.queuedCardId)
      }
      return
    }
    if (submission?.dispatchState === 'rejected') {
      this.finish(rejectedResult(submission))
      return
    }
    if (this.queuedCardId !== null && submission) {
      this.submissionKey = agentJournalSubmissionKey(submission.clientMessageId)
    }
    const key = this.submissionKey
    if (key === null) {
      return
    }
    const found = turnOpenedByBrief(snapshot.items, snapshot.submissions, key)
    if (!found) {
      if (this.completions.has(key)) {
        this.finish(failed('crashed', 'The peer ended without starting a turn.'))
        return
      }
      const steeredInto = turnBriefWasSteeredInto(snapshot.items, key)
      if (steeredInto) {
        this.followSteeredTurn(steeredInto, submission, snapshot.items)
      }
      return
    }
    this.turnId = found.turn.turnId
    const items = turnItems(snapshot.items, found.item.itemId)
    if (this.openGrace) {
      clearTimeout(this.openGrace)
      this.openGrace = null
    }
    if (found.turn.state === 'running' && this.cancelWhenOpened) {
      this.cancelWhenOpened = false
      void this.cancelOpenedTurn(found.turn.turnId)
    }
    if (found.turn.state === 'running' && this.completed() === null) {
      this.reportActivity(currentActivity(items))
      return
    }
    this.finish(
      this.classify(found.turn, items, sessionCostBefore(snapshot.items, found.item.sequence))
    )
  }

  /** Reads a steered brief's answer from the turn it joined, once that turn ended and no turn of the
   *  brief's own opened, as one does when the agent refuses the steer or runs it later. */
  private followSteeredTurn(
    { item, turn, briefSequence }: BriefTurn & { briefSequence: number },
    submission: AgentJournalSubmission | undefined,
    items: readonly AgentJournalRenderItem[]
  ): void {
    if (turn.state === 'running' && !this.completions.has(turn.turnId)) {
      if (this.cancelWhenOpened && this.cancelledSteeredTurnId !== turn.turnId) {
        this.cancelledSteeredTurnId = turn.turnId
        void this.cancelOpenedTurn(turn.turnId)
      }
      return
    }
    if (submission?.dispatchState !== 'accepted' && submission?.dispatchState !== 'unknown') {
      return
    }
    if (!this.ownTurnGraceOver) {
      this.ownTurnGrace ??= setTimeout(() => {
        this.ownTurnGraceOver = true
        this.poke()
      }, OWN_TURN_OPEN_GRACE_MS)
      return
    }
    if (submission.dispatchState === 'unknown') {
      this.finish(failed('crashed', 'The peer ended its turn without confirming the brief.'))
      return
    }
    this.turnId = turn.turnId
    // text from before the brief landed answers something else
    const answer = turnItems(items, item.itemId).filter(({ sequence }) => sequence > briefSequence)
    const result = this.classify(turn, answer, sessionCostBefore(items, item.sequence))
    this.finish(
      result.state === 'replied' && result.reply === ''
        ? failed('crashed', 'The peer ended its turn without answering the brief.', {
            usage: result.usage
          })
        : result
    )
  }

  /** A queued card goes out under a fresh id, again after a refusal, so its latest one counts. */
  private followedSubmission(
    submissions: readonly AgentJournalSubmission[]
  ): AgentJournalSubmission | undefined {
    return this.queuedCardId === null
      ? submissions.find(
          ({ clientMessageId }) => agentJournalSubmissionKey(clientMessageId) === this.submissionKey
        )
      : submissions.findLast(({ queuedMessageId }) => queuedMessageId === this.queuedCardId)
  }

  private classify(
    turn: AgentJournalTurnLifecycle,
    items: readonly AgentJournalRenderItem[],
    costBefore: number | undefined
  ): PeerTurnResult {
    const reply = finalReply(items)
    const usage = peerUsage(turn.contextUsage, costBefore)
    const outcome = turn.outcome ?? this.completed() ?? undefined
    if (this.timedOut) {
      return failed('timed-out', 'The peer did not finish in time.', { usage })
    }
    const limit = usageLimitOf(items)
    if (limit) {
      return failed('rate-limited', 'The peer hit its usage limit.', {
        usage,
        resetsAt: limit.resetsAt ?? null
      })
    }
    switch (outcome) {
      case 'success':
        return { state: 'replied', reply: reply ?? '', usage }
      case 'failure':
        return reachedContextLimit(turn.contextUsage)
          ? failed('context-limit', 'The peer ran out of context. Start fresh to retry.', {
              usage
            })
          : failed('crashed', 'The peer failed.', { usage })
      case 'cancellation':
        return this.interruptedResult(reply, usage)
      case 'superseded':
        return failed('crashed', 'The peer turn was replaced.', { usage })
      case undefined:
        if (this.stopRequested) {
          return this.interruptedResult(reply, usage)
        }
        return turn.state === 'completed' && reply !== null
          ? { state: 'replied', reply, usage }
          : failed('crashed', 'The peer stopped without an answer.', { usage })
    }
  }

  private interruptedResult(reply: string | null, usage: PeerUsage | null): PeerTurnResult {
    if (this.timedOut) {
      return failed('timed-out', 'The peer did not finish in time.', { usage })
    }
    const failure: PeerFailure = {
      reason: 'stopped',
      detail: 'Stopped.',
      resetsAt: null
    }
    return reply
      ? { state: 'incomplete', reply, usage, failure }
      : { state: 'failed', reply: null, usage, failure }
  }

  private reportActivity(activity: string | null): void {
    const { onActivity } = this.request
    if (!onActivity || activity === this.lastActivity) {
      return
    }
    const interval = this.request.activityIntervalMs ?? DEFAULT_ACTIVITY_INTERVAL_MS
    const wait = this.lastActivityAt + interval - this.now()
    if (wait <= 0) {
      this.emitActivity(activity)
    } else if (!this.pendingActivity) {
      this.pendingActivity = setTimeout(() => {
        this.pendingActivity = null
        this.poke()
      }, wait)
    }
  }

  private emitActivity(activity: string | null): void {
    this.lastActivity = activity
    this.lastActivityAt = this.now()
    this.request.onActivity?.(activity)
  }

  private finish(result: PeerTurnResult): void {
    if (this.result) {
      return
    }
    this.result = result
    if (this.lastActivity !== null) {
      this.emitActivity(null)
    }
    this.resolve?.(result)
  }
}

/** One line for what the peer does now, from its newest root tool call: "reading reattach.ts". */
export function currentActivity(items: readonly AgentJournalRenderItem[]): string | null {
  const call = items.findLast(
    (item) => isRootAgentJournalItem(item) && item.body.kind === 'tool-call'
  )
  if (call?.body.kind !== 'tool-call') {
    return null
  }
  const { kind: _kind, output: _output, ...block } = call.body
  const label = nativeChatToolLineLabel({ type: 'tool-call', ...block })
  const verb =
    label.verb === null ? call.body.name : NATIVE_CHAT_TOOL_ROW_VERB_COPY[label.verb].toLowerCase()
  const target = label.filePath ?? label.target
  return target.length > 0 ? `${verb} ${target}` : verb
}

function usageLimitOf(items: readonly AgentJournalRenderItem[]): { resetsAt?: number } | null {
  for (const item of items) {
    if (item.body.kind === 'status' && item.body.failure?.kind === 'usageLimitReached') {
      return readAgentSessionUsageLimit(item.body.failure.usageLimit) ?? {}
    }
  }
  return null
}

function reachedContextLimit(contextUsage: AgentSessionContextUsage | undefined): boolean {
  const window = contextUsage?.window?.tokens
  const used = peerUsage(contextUsage)?.inputTokens
  return (
    window !== undefined && window > 0 && used !== undefined && used >= window * CONTEXT_LIMIT_SHARE
  )
}
