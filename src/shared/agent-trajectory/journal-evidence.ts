import { isAdmissibleAgentJournalRenderItem } from '../agent-session-journal-schemas'
import { isRootAgentJournalItem } from '../agent-session-journal-producer'
import type {
  AgentJournalApprovalItem,
  AgentJournalRenderItem,
  AgentJournalStatusItem,
  AgentJournalToolCallItem,
  AgentJournalTurnLifecycle
} from '../agent-session-journal-types'
import type { AgentJournalTurnChangesItem } from '../agent-session-journal-v1-items'
import { readAgentJournalTurn } from '../agent-session-turn-record'
import {
  isBackgroundTaskBlock,
  isSubagentBlock,
  isSubagentGroupBlock,
  type NativeChatBlock,
  type NativeChatSubagentBlock
} from '../native-chat-types'
import { JOURNAL_ID_LIMIT, type JournalGapReason } from './journal-trajectory-types'

export type JournalAnswer = 'approve' | 'deny' | 'answer' | 'stop'

/** What one journal row proves, before anyone says which attempt it belongs to. */
export type JournalEvidence =
  | { kind: 'turn'; turn: AgentJournalTurnLifecycle }
  | { kind: 'tool'; call: AgentJournalToolCallItem }
  | { kind: 'edits'; changes: AgentJournalTurnChangesItem }
  | { kind: 'child'; child: NativeChatSubagentBlock }
  | {
      kind: 'compaction'
      outcome: 'success' | 'failure'
      tokensBefore: number | undefined
      tokensAfter: number | undefined
    }
  | { kind: 'answer'; action: JournalAnswer }
  | { kind: 'gap'; reason: JournalGapReason }

// Session-wide and cancelling choices carry no `intent`, only these option ids.
const ANSWER_BY_CHOICE = new Map<string, JournalAnswer>([
  ['allow_once', 'approve'],
  ['acceptForSession', 'approve'],
  ['allowForSession', 'approve'],
  ['reject_once', 'deny'],
  // Codex denies the request and interrupts the turn.
  ['cancel', 'stop']
])

function isBounded(...ids: (string | undefined)[]): boolean {
  return ids.every((id) => id === undefined || id.length <= JOURNAL_ID_LIMIT)
}

export function isJournalRow(value: unknown): value is AgentJournalRenderItem {
  return (
    isAdmissibleAgentJournalRenderItem(value) &&
    isBounded(
      value.itemId,
      value.agentId,
      value.turnScope?.kind === 'turn' ? value.turnScope.turnItemId : undefined
    )
  )
}

function approvalEvidence({ options, resolution }: AgentJournalApprovalItem): JournalEvidence {
  const chosen = options.find(({ id }) => id === resolution.selectedOptionId)
  const action = chosen && ANSWER_BY_CHOICE.get(chosen.intent ?? chosen.id)
  return action ? { kind: 'answer', action } : { kind: 'gap', reason: 'unplaced_answer' }
}

function statusEvidence(body: AgentJournalStatusItem): JournalEvidence | null {
  if (body.presentation === 'compaction') {
    return {
      kind: 'compaction',
      outcome: 'success',
      tokensBefore: body.compaction?.tokensBefore,
      tokensAfter: body.compaction?.tokensAfter
    }
  }
  switch (body.failure?.kind) {
    case 'compactionFailed':
      return {
        kind: 'compaction',
        outcome: 'failure',
        tokensBefore: undefined,
        tokensAfter: undefined
      }
    case 'providerRetrying':
      return { kind: 'gap', reason: 'provider_retry_unlinked' }
    default:
      return null
  }
}

function messageEvidence(blocks: readonly NativeChatBlock[]): JournalEvidence | null {
  const child = blocks.find(isSubagentBlock)
  if (child) {
    return isBounded(child.id, child.parentId, child.run)
      ? { kind: 'child', child }
      : { kind: 'gap', reason: 'unreadable_row' }
  }
  if (blocks.some(isSubagentGroupBlock)) {
    return { kind: 'gap', reason: 'child_group' }
  }
  if (blocks.some(isBackgroundTaskBlock)) {
    return { kind: 'gap', reason: 'background_work' }
  }
  // Only an imported message holds its calls, and it never says how they ended.
  return blocks.some(({ type }) => type === 'tool-call')
    ? { kind: 'gap', reason: 'embedded_call' }
    : null
}

/** Null for a row that says nothing this contract has a place for, such as a message. */
export function journalEvidence(item: AgentJournalRenderItem): JournalEvidence | null {
  const { body } = item
  if (body.kind === 'tool-call') {
    return item.producerKind === 'background'
      ? { kind: 'gap', reason: 'background_work' }
      : { kind: 'tool', call: body }
  }
  const evidence = shortenableEvidence(item)
  // A shortened row can hold a cut-off id or path, which would name something else.
  return evidence && item.shortened ? { kind: 'gap', reason: 'shortened_row' } : evidence
}

function shortenableEvidence(item: AgentJournalRenderItem): JournalEvidence | null {
  const { body } = item
  const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(body) : null
  if (turn) {
    return { kind: 'turn', turn }
  }
  switch (body.kind) {
    case 'turn-changes':
      return { kind: 'edits', changes: body }
    case 'status':
      return statusEvidence(body)
    case 'message':
      return messageEvidence(body.blocks)
    case 'approval':
      return body.resolution.state === 'resolved' ? approvalEvidence(body) : null
    case 'question':
      return body.resolution.state === 'resolved' ? { kind: 'answer', action: 'answer' } : null
    default:
      return null
  }
}
