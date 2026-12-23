// What each of the structured chat's own messages says under it about its delivery. Derived from
// the sender's in-memory sends and the host's rows on every render, never stored.

import type { AgentSessionFailureFact } from '../../../../shared/agent-session-failure'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session-queued-submission'
import { structuredAgentSessionRecordedRejectionParts } from '../../../../shared/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../shared/structured-agent-session-message-projection'
import { agentSessionWriteNoticeText } from './agent-session-write-notice-text'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'

/** What a message row says about a send still awaiting acknowledgement or one that did not go through. */
export type NativeChatDeliveryNotice =
  | { sending: true; waiting?: never; text?: never; onDismiss?: never }
  | { waiting: true; sending?: never; text?: never; onDismiss?: never }
  | { sending?: never; waiting?: never; text: string; onDismiss?: () => void }

const STRUCTURED_AGENT_SESSION_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const STRUCTURED_AGENT_SESSION_DELIVERY_WAITING: NativeChatDeliveryNotice = { waiting: true }
const NO_COMMANDS: ReadonlySet<string> = new Set()

export {
  agentSessionVisibleFailureFacts as structuredAgentSessionStartFailureFacts,
  agentSessionFailureStatedByRow as agentSessionFailureStatedByStartRow,
  sameAgentSessionFailureFact
} from '../../../../shared/agent-session-visible-failures'

/**
 * Keyed by the message id the transcript renders each message under; `agentName` is the chat's
 * agent, for the words. A message on its way says so quietly, and a handed-over message keeps its
 * waiting notice until the provider acknowledges it if it joined work already running.
 * A rejection is worded from the host's fact.
 * An unknown delivery says nothing on its row: one this window could not confirm went back to its
 * composer with the reason.
 */
export function structuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  journalItems?: readonly AgentJournalRenderItem[]
  delayedLegacyMessageIds?: ReadonlySet<string>
  agentName: string
  /** What the loaded start-failure rows state, from `structuredAgentSessionStartFailureFacts`. */
  startFailures: readonly AgentSessionFailureFact[]
  /** The loaded commands, from `structuredAgentSessionCommandItemIds`: they report their own. */
  commandItemIds?: ReadonlySet<string>
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, submissions } = args
  const notices = new Map<string, NativeChatDeliveryNotice>()
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase === 'sending' && !recorded.has(entry.clientMessageId)) {
      notices.set(
        agentJournalSubmissionKey(entry.clientMessageId),
        STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
      )
    }
  }
  const shown = structuredAgentSessionRejectedShownInPlace(
    submissions,
    args.commandItemIds ?? NO_COMMANDS
  )
  for (const submission of submissions) {
    const id = agentJournalSubmissionKey(submission.clientMessageId)
    const steering = structuredAgentSessionPendingSteer(submission, args.journalItems ?? [])
    if (
      steering === true ||
      (steering === undefined && args.delayedLegacyMessageIds?.has(submission.clientMessageId))
    ) {
      notices.set(id, STRUCTURED_AGENT_SESSION_DELIVERY_WAITING)
    } else if (submission.dispatchState === 'rejected' && shown.has(id)) {
      notices.set(id, {
        text: agentSessionWriteNoticeText(
          structuredAgentSessionRecordedRejectionParts(
            submission,
            { agentName },
            args.startFailures
          )
        )
      })
    }
  }
  return notices
}

/** Whether a pending handover joined an existing root turn; undefined means the host cannot tell. */
export function structuredAgentSessionPendingSteer(
  submission: AgentJournalSubmission,
  items: readonly AgentJournalRenderItem[]
): boolean | undefined {
  if (submission.dispatchState !== 'pending' || isQueuedAgentJournalSubmission(submission)) {
    return false
  }
  const id = agentJournalSubmissionKey(submission.clientMessageId)
  const turns = items.flatMap((item) => {
    const turn = readAgentJournalTurn(item.body)
    return turn && item.agentId === undefined && item.producerKind !== 'background'
      ? [{ item, turn }]
      : []
  })
  if (turns.some(({ turn }) => turn.userItemId === id)) {
    return false
  }
  const sentAt = submission.handedOverAt ?? submission.submittedAt
  for (const { item, turn } of turns) {
    const startedAt = turn.startedAt ?? item.observedAt
    const precededSubmission =
      submission.submittedSequence !== undefined && item.sequence < submission.submittedSequence
    const alreadyStarted =
      submission.handedOverAt === undefined && submission.submittedSequence !== undefined
        ? precededSubmission
        : startedAt < sentAt || (startedAt === sentAt && precededSubmission)
    if (
      alreadyStarted &&
      (turn.state === 'running' || (turn.completedAt !== undefined && turn.completedAt > sentAt))
    ) {
      return true
    }
  }
  return turns.length === 0 && submission.handoverRecorded !== true ? undefined : false
}
