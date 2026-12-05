import { parseScreenContextEnvelope } from '../../shared/avatar/avatar-envelopes'
import {
  AVATAR_TARGET_KIND_VALUES,
  avatarTargetKey,
  type AvatarTargetKind,
  type InboxItem,
  type ScreenContext
} from '../../shared/avatar/avatar-types'
import { readAgentSessionFailureFact } from '../../shared/agent-session-failure'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'

/** The rows of a journal page the avatar reads: its newest items and the sends they overlap. */
export type AvatarJournalPage = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
}

/** The newest root turn on the page that is still running, or null. */
export function runningAvatarTurn(page: AvatarJournalPage): AgentJournalTurnLifecycle | null {
  let newest: { sequence: number; turn: AgentJournalTurnLifecycle } | null = null
  for (const item of page.items) {
    const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(item.body) : null
    if (turn?.state === 'running' && (newest === null || item.sequence > newest.sequence)) {
      newest = { sequence: item.sequence, turn }
    }
  }
  return newest?.turn ?? null
}

/** Whether the send `clientMessageId` opened `turn`: as its own row, or as the provider row it was echoed as. */
export function sendOpenedTurn(
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  clientMessageId: string,
  submissions: readonly AgentJournalSubmission[]
): boolean {
  if (turn.userItemId === undefined) {
    return false
  }
  if (turn.userItemId === agentJournalSubmissionKey(clientMessageId)) {
    return true
  }
  return submissions.some(
    (submission) =>
      submission.clientMessageId === clientMessageId &&
      submission.providerItemId === turn.userItemId
  )
}

/** The `clientMessageId` of the send that opened `turn`, when that send is on the page. */
export function turnClientMessageId(
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  submissions: readonly AgentJournalSubmission[]
): string | null {
  return (
    submissions.find((submission) => sendOpenedTurn(turn, submission.clientMessageId, submissions))
      ?.clientMessageId ?? null
  )
}

function turnMessage(
  page: AvatarJournalPage,
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  clientMessageId: string | null
): AgentJournalMessageItem | null {
  const keys = new Set(
    [
      turn.userItemId,
      clientMessageId ? agentJournalSubmissionKey(clientMessageId) : undefined
    ].filter((key): key is string => key !== undefined)
  )
  const row = page.items.find(
    (item) => keys.has(item.itemId) && item.body.kind === 'message' && item.body.role === 'user'
  )
  return row?.body.kind === 'message' ? row.body : null
}

/**
 * Whether you sent the message that opened `turn`: a send you made from a client, or a card you
 * queued that the host sent for you once the chat was free. A send with no person behind it, such
 * as another agent's message or a restart's continuation, is never yours, and neither is a turn
 * whose send isn't on the page.
 */
export function personSentTurn(
  page: AvatarJournalPage,
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  clientMessageId: string | null
): boolean {
  const submission = page.submissions.find((row) => row.clientMessageId === clientMessageId)
  if (submission === undefined) {
    return false
  }
  if (submission.origin === 'client' || submission.source?.kind === 'user') {
    return true
  }
  // the queue's own send of your card carries neither mark; another agent's card names its sender
  if (submission.queuedMessageId === undefined || submission.source !== undefined) {
    return false
  }
  const message = turnMessage(page, turn, clientMessageId)
  return message !== null && message.from === undefined
}

/** Your words that opened a user turn, split from the screen-context envelope the composer prepends. */
export function userTurnText(
  page: AvatarJournalPage,
  turn: Pick<AgentJournalTurnLifecycle, 'userItemId'>,
  clientMessageId: string | null
): { userText: string | null; screenContext: ScreenContext | null } {
  const message = turnMessage(page, turn, clientMessageId)
  if (message === null) {
    return { userText: null, screenContext: null }
  }
  const text = message.blocks
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')
  const { ctx, rest } = parseScreenContextEnvelope(text)
  return { userText: rest, screenContext: ctx }
}

/** The newest usage-limit failure row after `afterSequence`, with when the limit resets. */
export function usageLimitAfter(
  page: AvatarJournalPage,
  afterSequence: number
): { sequence: number; resetsAt: number | null } | null {
  let found: { sequence: number; resetsAt: number | null } | null = null
  for (const item of page.items) {
    if (item.sequence <= afterSequence || item.body.kind !== 'status') {
      continue
    }
    const failure = readAgentSessionFailureFact(item.body.failure)
    if (failure?.kind === 'usageLimitReached' && (!found || item.sequence > found.sequence)) {
      found = { sequence: item.sequence, resetsAt: failure.usageLimit?.resetsAt ?? null }
    }
  }
  return found
}

/** The newest sequence on the page, or 0 for an empty page. */
export function newestSequence(page: AvatarJournalPage): number {
  return page.items.reduce((newest, item) => Math.max(newest, item.sequence), 0)
}

function isAvatarTargetKind(kind: string): kind is AvatarTargetKind {
  return AVATAR_TARGET_KIND_VALUES.some((value) => value === kind)
}

/** The `avatarTargetKey`s an inbox batch's items point at, from each item's source and host. */
export function inboxBatchTargetKeys(
  items: readonly Pick<InboxItem, 'source' | 'hostId'>[]
): string[] {
  const keys = new Set<string>()
  for (const { source, hostId } of items) {
    if (isAvatarTargetKind(source.kind)) {
      keys.add(avatarTargetKey({ kind: source.kind, id: source.id, hostId }))
    }
    if (source.worktreeId) {
      keys.add(avatarTargetKey({ kind: 'worktree', id: source.worktreeId, hostId }))
    }
    if (source.workstreamId) {
      keys.add(avatarTargetKey({ kind: 'workstream', id: source.workstreamId, hostId }))
    }
    if (source.repoId) {
      keys.add(avatarTargetKey({ kind: 'repo', id: source.repoId, hostId }))
    }
  }
  return [...keys]
}
