import type {
  AgentJournalItemBody,
  AgentJournalItemIdentity,
  AgentJournalToolCallItem,
  AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { chatReviewNoticeBody } from '../../../shared/native-chat-review'
import { isCommandToolName } from '../../../shared/native-chat-tool-activity'
import type { ChatReviewCards } from '../agent-session-timeline/chat-review-cards'
import { chatReviewEvidence } from '../agent-session-timeline/chat-review-evidence'
import { deriveTestResult } from '../agent-session-timeline/test-result-derivation'
import { testResultIdentity } from '../agent-session-timeline/turn-changes-item'
/** Proven identity of the child whose tool call produced review evidence: its canonical id in
 *  the roster session that owns its row, plus the invocation that produced the call when the
 *  journal or provider handle proved one. A merge stamps only this scoped invocation. */
export type ReviewProducerIdentity = {
  producerId: string
  sessionId?: string
  invocation?: string
}

type TurnToolResultPorts = {
  sessionId: string
  /** A verified merge landed for a child of this session: republish its roster rows. */
  onReviewMerged?: (sessionId: string) => void
  reviewCards: Pick<ChatReviewCards, 'record'> | undefined
  read: (itemId: string) => AgentJournalItemBody | null
  current: () => boolean
  workspace: () => Promise<{ directory: string } | null>
  publish: (
    identity: AgentJournalItemIdentity,
    body: AgentJournalItemBody,
    scope: AgentJournalTurnScope
  ) => Promise<void>
  track: (work: Promise<unknown>) => void
}

/** Later revisions keep their first journal position, so watch running calls for an outcome. */
export class TurnToolResults {
  private readonly running = new Map<string, AgentJournalTurnScope>()

  /** Producer identity for a running call, keyed as `running` is: whose evidence a review
   *  card stamps, and whether only the review path watches it. */
  private readonly runningProducer: Record<
    string,
    { producer?: ReviewProducerIdentity; reviewOnly?: boolean }
  > = {}

  constructor(private readonly ports: TurnToolResultPorts) {}

  settle(): void {
    for (const [itemId, scope] of this.running) {
      const body = this.ports.read(itemId)
      if (body?.kind === 'tool-call' && body.state === 'running') {
        continue
      }
      this.running.delete(itemId)
      const producer = this.runningProducer[itemId]
      delete this.runningProducer[itemId]
      if (body?.kind === 'tool-call') {
        if (producer?.reviewOnly) {
          this.observeReview(itemId, body, scope, producer.producer)
        } else {
          this.observe(itemId, body, scope, producer?.producer)
        }
      }
    }
  }

  observe(
    itemId: string,
    body: AgentJournalToolCallItem,
    scope: AgentJournalTurnScope,
    producer?: ReviewProducerIdentity
  ): void {
    const test = deriveTestResult(body, body.callId ?? itemId)
    const review = this.ports.reviewCards && isCommandToolName(body.name)
    if (test) {
      this.ports.track(this.ports.publish(testResultIdentity(itemId), test, scope))
    }
    if (body.state === 'running' && (test || review)) {
      this.running.set(itemId, scope)
      this.runningProducer[itemId] = producer === undefined ? {} : { producer }
    } else if (review) {
      this.observeReview(itemId, body, scope, producer)
    }
  }

  /** A child agent's own tool call, for review evidence only: the child's identity is the
   *  confirmed-merge join key, and test-result derivation stays the root agent's alone. */
  observeReviewCall(
    itemId: string,
    body: AgentJournalToolCallItem,
    scope: AgentJournalTurnScope,
    producer?: ReviewProducerIdentity
  ): void {
    if (!this.ports.reviewCards || !isCommandToolName(body.name)) {
      return
    }
    if (body.state === 'running') {
      this.running.set(itemId, scope)
      this.runningProducer[itemId] = { producer, reviewOnly: true }
    } else {
      this.observeReview(itemId, body, scope, producer)
    }
  }

  private observeReview(
    itemId: string,
    body: AgentJournalToolCallItem,
    scope: AgentJournalTurnScope,
    producer?: ReviewProducerIdentity
  ): void {
    const cards = this.ports.reviewCards
    const evidence = cards && chatReviewEvidence(body)
    if (!cards || !evidence) {
      return
    }
    const current = () => this.ports.current() && this.ports.read(itemId)?.kind === 'tool-call'
    if (!current()) {
      return
    }
    this.ports.track(
      this.ports.workspace().then((workspace) =>
        workspace && current()
          ? cards.record(evidence, {
              sessionId: producer?.sessionId ?? this.ports.sessionId,
              directory: workspace.directory,
              ...(producer === undefined ? {} : { producerId: producer.producerId }),
              ...(producer?.invocation === undefined
                ? {}
                : { producerInvocation: producer.invocation }),
              onMerged: () =>
                this.ports.onReviewMerged?.(producer?.sessionId ?? this.ports.sessionId),
              current,
              publish: (key, notice) =>
                current()
                  ? this.ports.publish(
                      { provider: 'quirky', clientMessageId: `chat-review:${key}` },
                      chatReviewNoticeBody(notice),
                      scope
                    )
                  : Promise.resolve()
            })
          : undefined
      )
    )
  }
}
