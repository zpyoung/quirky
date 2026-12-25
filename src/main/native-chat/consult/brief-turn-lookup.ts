// Which turn in a session's journal answers a brief: the one it opened, or the running one it was
// steered into.

import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'

export type BriefTurn = { item: AgentJournalRenderItem; turn: AgentJournalTurnLifecycle }

/** The turn the brief opened. */
export function turnOpenedByBrief(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  submissionKey: string
): BriefTurn | null {
  const turns = items.flatMap((item) => {
    const turn = readAgentJournalTurn(item.body)
    return turn ? [{ item, turn }] : []
  })
  const keyed = turns.find(({ turn }) => turn.userItemId === submissionKey)
  if (keyed) {
    return keyed
  }
  // Claude can open a turn before the CLI echoes the send, anchoring it to no submission; sends run
  // one at a time, so the first such turn after this brief is the brief's own
  const briefSequence = items.find((item) => item.itemId === submissionKey)?.sequence
  if (briefSequence === undefined) {
    return null
  }
  const submissionKeys = new Set(
    submissions.map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
  )
  return (
    turns.find(
      ({ item, turn }) =>
        item.sequence > briefSequence && !submissionKeys.has(turn.userItemId ?? '')
    ) ?? null
  )
}

/** The turn that was running when the brief was handed over, and where in it the brief landed. The
 *  handover names it before the agent answers, so the brief may still open a turn of its own. */
export function turnBriefWasSteeredInto(
  items: readonly AgentJournalRenderItem[],
  submissionKey: string
): (BriefTurn & { briefSequence: number }) | null {
  const brief = items.find((item) => item.itemId === submissionKey)
  const scope = brief?.turnScope
  if (!brief || scope?.kind !== 'turn') {
    return null
  }
  const item = items.find(({ itemId }) => itemId === scope.turnItemId)
  const turn = readAgentJournalTurn(item?.body)
  return item && turn ? { item, turn, briefSequence: brief.sequence } : null
}
