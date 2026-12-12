// Producer identity for review evidence: which roster session and run a tool call's
// evidence belongs to, proven from journal attribution, and the host wiring that
// supplies a session's own producer and confirmed-merge republish.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalProducerLinkage,
  type AgentJournalToolCallItem,
  type AgentJournalTurnScope
} from '../../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session-provider-handle'
import type { JournalItemLinkageVisitor } from '../agent-session-journal/journal-store-contracts'
import {
  publishHostReviewMerged,
  sharedChatReviewCards,
  type ChatReviewCards
} from '../agent-session-timeline/chat-review-cards'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import type { ReviewProducerIdentity, TurnToolResults } from './turn-tool-results'

/** The journal the replay reads: linkage, in journal order. */
export type ProducerReviewJournal = {
  visitItemsWithLinkage(visit: JournalItemLinkageVisitor): void
}

/** Review wiring a turn observer is given: whose evidence stamps a merge, and the
 *  cards that record it. Held by reference and read at call time, exactly as the
 *  observer read its own deps, so authorization is never a stale snapshot. */
export type TurnObserverProducerReviewDeps = {
  /** Canonical id of the agent producing a session's own rows, when the session is itself
   *  a child whose rows live in its own journal: its parent's roster names it by this id. */
  producerId?: (sessionId: string) => ReviewProducerIdentity | undefined
  /** A verified merge landed for a child of the session: republish its roster rows. */
  onReviewMerged?: (sessionId: string) => void
  reviewCards?: Pick<ChatReviewCards, 'record'>
}

const MAX_PRODUCER_ROSTER_SESSIONS = 256

export class TurnObserverProducerReview {
  private readonly producerRosterSessions: Record<string, string[]> = {}

  constructor(private readonly deps: TurnObserverProducerReviewDeps) {}

  /** A root agent's tool call, stamped with the session's own producer when the host
   *  proved one: test derivation and review evidence both run, as before. */
  observeToolCall(
    sessionId: string,
    tools: Pick<TurnToolResults, 'observe'>,
    itemId: string,
    body: AgentJournalToolCallItem,
    turnScope: AgentJournalTurnScope | undefined
  ): void {
    tools.observe(
      itemId,
      body,
      turnScope ?? AGENT_JOURNAL_THREAD_SCOPE,
      this.rootProducer(sessionId)
    )
  }

  /** A child agent's tool call, for review evidence only: the child's identity is the
   *  confirmed-merge join key, and test-result derivation stays the root agent's alone.
   *  Resolving the identity notes its roster session, whether or not review cards are
   *  configured to observe the call. */
  observeReviewCall(
    sessionId: string,
    tools: Pick<TurnToolResults, 'observeReviewCall'>,
    itemId: string,
    body: AgentJournalToolCallItem,
    attribution: AgentJournalProducerLinkage & { turnScope?: AgentJournalTurnScope }
  ): void {
    tools.observeReviewCall(
      itemId,
      body,
      attribution.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE,
      this.childProducer(sessionId, attribution)
    )
  }

  /** Re-derive review evidence against a fresh session state, as the observer did on
   *  the commit that (re)created it: nothing without review cards configured, and a
   *  root call keeps its root producer while a child's keeps its own. */
  replayReviewEvidence(
    sessionId: string,
    journal: ProducerReviewJournal,
    tools: Pick<TurnToolResults, 'observeReviewCall'>
  ): void {
    if (!this.deps.reviewCards) {
      return
    }
    journal.visitItemsWithLinkage((itemId, _sequence, body, attribution) => {
      if (body.kind !== 'tool-call') {
        return
      }
      if (isRootAgentJournalItem(attribution)) {
        tools.observeReviewCall(
          itemId,
          body,
          attribution.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE,
          this.rootProducer(sessionId)
        )
      } else {
        this.observeReviewCall(sessionId, tools, itemId, body, attribution)
      }
    })
  }

  private noteProducerSession(producerId: string, sessionId: string): void {
    const sessions = this.producerRosterSessions[producerId] ?? []
    if (!sessions.includes(sessionId)) {
      sessions.push(sessionId)
    }
    delete this.producerRosterSessions[producerId]
    this.producerRosterSessions[producerId] = sessions
    const keys = Object.keys(this.producerRosterSessions)
    for (const oldest of keys.slice(0, Math.max(0, keys.length - MAX_PRODUCER_ROSTER_SESSIONS))) {
      delete this.producerRosterSessions[oldest]
    }
  }

  private childProducer(
    sessionId: string,
    attribution: AgentJournalProducerLinkage
  ): ReviewProducerIdentity | undefined {
    if (attribution.agentId === undefined) {
      return undefined
    }
    this.noteProducerSession(attribution.agentId, sessionId)
    return {
      producerId: attribution.agentId,
      sessionId,
      ...(attribution.attempt === undefined ? {} : { invocation: `attempt:${attribution.attempt}` })
    }
  }

  private rootProducer(sessionId: string): ReviewProducerIdentity | undefined {
    const base = this.deps.producerId?.(sessionId)
    if (base === undefined) {
      return undefined
    }
    const rosterSessions = this.producerRosterSessions[base.producerId] ?? []
    return rosterSessions.length === 1 && rosterSessions[0] !== sessionId
      ? { ...base, sessionId: rosterSessions[0] }
      : base
  }
}

/** The host's producer wiring: a session's own producer from its provider-handle chain,
 *  the shared review cards, and the host republish a confirmed merge asks for. */
export function hostProducerReviewDeps(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store'>
): TurnObserverProducerReviewDeps {
  return {
    producerId(sessionId) {
      const record = deps().store.getRecord(sessionId)
      const head = record ? agentSessionProviderHandleChainHead(record.providerHandleChain) : null
      return head === null
        ? undefined
        : {
            producerId: head.handle.nativeId,
            invocation: head.linkId
          }
    },
    onReviewMerged(sessionId) {
      publishHostReviewMerged(sessionId)
    },
    reviewCards: sharedChatReviewCards()
  }
}
