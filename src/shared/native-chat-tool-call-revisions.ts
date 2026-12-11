import { agentJournalItemSubagentId } from './agent-session-journal-producer'
import { compareAgentJournalPositions } from './agent-session-journal-position'
import type { AgentJournalPosition } from './agent-session-journal-types'
import { isToolCallBlock, isToolResultBlock, type NativeChatMessage } from './native-chat-types'

/** The call a journal row holds, when the row is one call and its output and nothing else. */
function journalToolCall(
  message: NativeChatMessage
): { key: string; position: AgentJournalPosition } | undefined {
  const position = message.journalPosition
  const calls = message.blocks.filter(isToolCallBlock)
  const callId = calls.length === 1 ? calls[0]?.callId : undefined
  if (
    position === undefined ||
    callId === undefined ||
    !message.blocks.every((block) => isToolCallBlock(block) || isToolResultBlock(block))
  ) {
    return undefined
  }
  return { key: JSON.stringify([agentJournalItemSubagentId(message), callId]), position }
}

const mergedRows = new WeakMap<
  NativeChatMessage,
  { newest: NativeChatMessage; row: NativeChatMessage }
>()

/**
 * The structured journal's rows with each tool call drawn once, as desktop's turn projection draws
 * it. A call a later journal item revised (same producer and `callId`) draws the newest item's
 * blocks in the first item's row, under the first item's id, so its work run step keeps its key,
 * its place and a single count. Rows without a journal position (terminal transcripts) pass
 * through unchanged, and a merged row keeps its identity while its newest item does.
 */
export function mergeRevisedNativeChatToolCalls(
  messages: readonly NativeChatMessage[]
): NativeChatMessage[] {
  const calls = new Map<
    string,
    { index: number; firstRow: NativeChatMessage; position: AgentJournalPosition }
  >()
  const output: NativeChatMessage[] = []
  for (const message of messages) {
    const call = journalToolCall(message)
    const held = call && calls.get(call.key)
    if (!call) {
      output.push(message)
    } else if (!held) {
      calls.set(call.key, { index: output.length, firstRow: message, position: call.position })
      output.push(message)
    } else if (compareAgentJournalPositions(call.position, held.position) >= 0) {
      held.position = call.position
      const cached = mergedRows.get(held.firstRow)
      const row =
        cached?.newest === message ? cached.row : { ...held.firstRow, blocks: message.blocks }
      mergedRows.set(held.firstRow, { newest: message, row })
      output[held.index] = row
    }
  }
  return output
}
