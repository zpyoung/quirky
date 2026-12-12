// The last assistant reply the owner has seen in a chat, kept by the host that owns the chat so
// every client draws the unread line in the same place. Separate from attention acknowledgement,
// which retires phone alerts by a subscription cursor that can run ahead of what was read.

import { z } from 'zod'
import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from './agent-session-journal-position'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import type { AgentJournalPosition, AgentJournalRenderItem } from './agent-session-journal-types'

// Why: agentSession.readPosition and agentSession.markRead are additive; a client probes this
// before calling either, so an older host is never sent a method it lacks and draws no line.
export const AGENT_SESSION_READ_POSITION_RUNTIME_CAPABILITY =
  'agent-session.read-position.v1' as const

/** A reply the owner has seen: the journal epoch it belongs to, the reply's item, and that item's
 *  place in the journal. Valid only while the epoch is the chat's live one. */
export type AgentSessionReadPosition = {
  epoch: string
  itemId: string
  position: AgentJournalPosition
}

export type AgentSessionReadPositionReply = {
  position: AgentSessionReadPosition | null
  /** The first reply after `position`, so a client whose loaded window starts later can still
   *  place the line once that reply loads. Null when every reply has been read. */
  firstUnreadReplyItemId?: string | null
}

export type AgentSessionMarkReadReply = { position: AgentSessionReadPosition | null }

const MAX_READ_POSITION_ID_LENGTH = 1024

const JournalPositionSchema = z
  .object({ sequence: z.number().int().nonnegative(), index: z.number().int().nonnegative() })
  .strict()

export const AgentSessionReadPositionSchema = z
  .object({
    epoch: z.string().min(1).max(MAX_READ_POSITION_ID_LENGTH),
    itemId: z.string().min(1).max(MAX_READ_POSITION_ID_LENGTH),
    position: JournalPositionSchema
  })
  .strict()

/** Reply validation for clients: a newer host's extra keys are ignored, a malformed position is
 *  read as none. */
export const AgentSessionReadPositionReplySchema = z.object({
  position: AgentSessionReadPositionSchema.nullable().catch(null),
  firstUnreadReplyItemId: z.string().min(1).nullable().optional().catch(undefined)
})

export const AgentSessionMarkReadReplySchema = z.object({
  position: AgentSessionReadPositionSchema.nullable().catch(null)
})

/** A root assistant item with prose: one reply, however many text blocks it holds. Thoughts,
 *  tool calls, notices and subagent output are not replies. */
export function isAgentSessionReplyItem(item: AgentJournalRenderItem): boolean {
  const { body } = item
  return (
    body.kind === 'message' &&
    body.role === 'assistant' &&
    isRootAgentJournalItem(item) &&
    body.blocks.some(
      (block) =>
        block.type === 'text' && block.presentation === undefined && block.text.trim() !== ''
    )
  )
}

/** The stored position still counts only while its epoch is the chat's live one. */
export function liveAgentSessionReadPosition(
  stored: AgentSessionReadPosition | null,
  liveEpoch: string
): AgentSessionReadPosition | null {
  return stored && stored.epoch === liveEpoch ? stored : null
}

/** The live journal as a write checks it: its epoch and one item by key, with no full snapshot. */
export type AgentSessionReadPositionJournal = {
  readonly epoch: string
  item: (itemId: string) => AgentJournalRenderItem | null
}

/** The reply the candidate names, as the journal places it; null when the candidate names an
 *  epoch that is not live, an item the journal does not hold, an item that is not a reply, or a
 *  place the journal does not give that item. */
export function verifiedAgentSessionReadPosition(
  journal: AgentSessionReadPositionJournal,
  candidate: AgentSessionReadPosition
): AgentSessionReadPosition | null {
  if (candidate.epoch !== journal.epoch) {
    return null
  }
  const item = journal.item(candidate.itemId)
  if (!item || !isAgentSessionReplyItem(item)) {
    return null
  }
  const position = agentJournalItemPosition(item)
  return compareAgentJournalPositions(position, candidate.position) === 0
    ? { epoch: candidate.epoch, itemId: item.itemId, position }
    : null
}

/** Whether a verified candidate moves the stored position forward; a retry of an older or the
 *  same reply never moves it back. */
export function advancesAgentSessionReadPosition(
  stored: AgentSessionReadPosition | null,
  candidate: AgentSessionReadPosition
): boolean {
  return (
    stored === null ||
    stored.epoch !== candidate.epoch ||
    compareAgentJournalPositions(candidate.position, stored.position) > 0
  )
}

/** The first reply the journal places after `position`, in journal order. */
export function firstAgentSessionReplyAfter(
  items: readonly AgentJournalRenderItem[],
  position: AgentJournalPosition
): string | null {
  let first: AgentJournalRenderItem | null = null
  for (const item of items) {
    if (
      isAgentSessionReplyItem(item) &&
      compareAgentJournalPositions(agentJournalItemPosition(item), position) > 0 &&
      (first === null ||
        compareAgentJournalPositions(
          agentJournalItemPosition(item),
          agentJournalItemPosition(first)
        ) < 0)
    ) {
      first = item
    }
  }
  return first?.itemId ?? null
}
