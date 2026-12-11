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

type TurnToolResultPorts = {
  sessionId: string
  epoch: string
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

  constructor(private readonly ports: TurnToolResultPorts) {}

  settle(): void {
    for (const [itemId, scope] of this.running) {
      const body = this.ports.read(itemId)
      if (body?.kind === 'tool-call' && body.state === 'running') {
        continue
      }
      this.running.delete(itemId)
      if (body?.kind === 'tool-call') {
        this.observe(itemId, body, scope)
      }
    }
  }

  observe(itemId: string, body: AgentJournalToolCallItem, scope: AgentJournalTurnScope): void {
    const test = deriveTestResult(body, body.callId ?? itemId)
    const review = this.ports.reviewCards && isCommandToolName(body.name)
    if (test) {
      this.ports.track(this.ports.publish(testResultIdentity(itemId), test, scope))
    }
    if (body.state === 'running' && (test || review)) {
      this.running.set(itemId, scope)
    } else if (review) {
      this.observeReview(itemId, body, scope)
    }
  }

  private observeReview(
    itemId: string,
    body: AgentJournalToolCallItem,
    scope: AgentJournalTurnScope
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
              sessionId: this.ports.sessionId,
              epoch: this.ports.epoch,
              toolItemId: itemId,
              turnScope: scope,
              directory: workspace.directory,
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
