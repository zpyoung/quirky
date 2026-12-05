import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import { readAgentJournalTurn } from '../../../src/shared/agent-session-turn-record'
import {
  nativeChatTurnMembership,
  structuredAgentTurnAnchors,
  type NativeChatTurnJournal
} from '../../../src/shared/native-chat-turn-membership'

/**
 * Each message's turn id, as the host recorded it, by message id: the turn a checked claim must
 * share to draw as a chip. A message whose turn record isn't loaded has none.
 */
export function avatarClaimTurnIds(
  messages: readonly NativeChatMessage[],
  journal: NativeChatTurnJournal | null
): ReadonlyMap<string, string> {
  if (!journal) {
    return new Map()
  }
  const turnIdByRecord = new Map<string, string>()
  for (const item of journal.items) {
    const turnId = readAgentJournalTurn(item.body)?.turnId
    if (turnId) {
      turnIdByRecord.set(item.itemId, turnId)
    }
  }
  if (journal.latestTurn) {
    turnIdByRecord.set(journal.latestTurn.itemId, journal.latestTurn.turn.turnId)
  }
  const turnIdByAnchor = new Map<string, string>()
  const anchors = structuredAgentTurnAnchors(journal.items, journal.submissions, journal.latestTurn)
  for (const [recordId, anchor] of anchors) {
    const turnId = turnIdByRecord.get(recordId)
    if (turnId) {
      turnIdByAnchor.set(anchor, turnId)
    }
  }
  const { turnKeys } = nativeChatTurnMembership(messages, journal)
  const turnIds = new Map<string, string>()
  messages.forEach((message, index) => {
    const turnKey = turnKeys[index]
    const turnId = turnKey === undefined ? undefined : turnIdByAnchor.get(turnKey)
    if (turnId) {
      turnIds.set(message.id, turnId)
    }
  })
  return turnIds
}

/** Whether two turn maps place every message the same, so a streamed frame keeps the last one. */
export function sameAvatarClaimTurnIds(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>
): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [messageId, turnId] of a) {
    if (b.get(messageId) !== turnId) {
      return false
    }
  }
  return true
}
