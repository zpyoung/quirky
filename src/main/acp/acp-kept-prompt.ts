import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalItemIdentity,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import type { JournalLoad } from '../native-chat/agent-session-journal/journal-open'
import { spellProviderTimelineKey } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import { isStructuredAgentSessionCommandTurnId } from '../../shared/structured-agent-session-command-turn-identity'
import { AgentSessionRelayAdoptionError } from '../native-chat/agent-session-wire/structured-agent-session-acquisition-errors'

export type AcpKeptPrompt = {
  submission: AgentJournalSubmission
  running?: {
    identity: AgentJournalItemIdentity
    turn: AgentJournalTurnLifecycle
    nativeTurn: string
    compacting: boolean
  }
}

function nativePromptId(clientMessageId: string): string {
  return `prompt:${clientMessageId}`
}

/** One ACP RPC can hold one foreground prompt. Match its saved root turn before any queued steer. */
export function readAcpKeptPrompt(
  load: JournalLoad | null | undefined,
  fence: number,
  providerSessionId: string
): AcpKeptPrompt | null {
  if (!load || load.damage || load.newer) {
    throw new AgentSessionRelayAdoptionError('The kept ACP prompt has no readable journal')
  }
  const { items, itemFences, submissions } = load.state
  let newestRunning: { turn: AgentJournalTurnLifecycle; id: string; sequence: number } | undefined
  for (const item of items.values()) {
    if (!isRootAgentJournalItem(item) || itemFences.get(item.itemId) !== fence) {
      continue
    }
    const turn = readAgentJournalTurn(item.body)
    if (turn?.state === 'running' && (!newestRunning || item.sequence > newestRunning.sequence)) {
      newestRunning = { turn, id: item.itemId, sequence: item.sequence }
    }
  }
  if (newestRunning) {
    const { turn, id } = newestRunning
    const identity = parseAgentJournalItemKey(id)
    const compacting = isStructuredAgentSessionCommandTurnId(turn.turnId)
    if (identity) {
      for (const submission of submissions.values()) {
        if (submission.fence !== fence || submission.dispatchState === 'rejected') {
          continue
        }
        const nativeTurn = compacting ? turn.turnId : nativePromptId(submission.clientMessageId)
        const matches = compacting
          ? turn.userItemId === agentJournalSubmissionKey(submission.clientMessageId)
          : turn.turnId ===
            spellProviderTimelineKey(providerSessionId, { source: 'provider', value: nativeTurn })
        if (matches) {
          return { submission, running: { identity, turn, nativeTurn, compacting } }
        }
      }
    }
  }
  let handedOver: AgentJournalSubmission | undefined
  for (const submission of submissions.values()) {
    if (
      submission.fence !== fence ||
      submission.handedOverAt === undefined ||
      submission.dispatchState !== 'pending'
    ) {
      continue
    }
    if (handedOver) {
      throw new AgentSessionRelayAdoptionError(
        'The kept ACP prompt overlaps another handed-over send'
      )
    }
    handedOver = submission
  }
  // A reply the app already applied can remain in the relay until its next acknowledgement.
  return handedOver ? { submission: handedOver } : null
}
