import {
  agentJournalItemSubagentId,
  isRootAgentJournalItem
} from './agent-session-journal-producer'
import { compareAgentJournalPositions } from './agent-session-journal-position'
import type {
  AgentJournalPosition,
  AgentJournalRenderItem,
  AgentJournalTurnScope
} from './agent-session-journal-types'
import { nativeChatTaskSightings } from './native-chat-task-roster'
import {
  isSubagentBlock,
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from './native-chat-types'

/**
 * One call's identity. A provider may reuse a call id in a later turn or in another agent, so the
 * id names a call only together with the agent that made it and the turn it was made in (see
 * {@link nativeChatCallTurnReader}).
 */
export function nativeChatToolCallKey(
  producer: string | null,
  turn: string,
  callId: string
): string {
  return JSON.stringify([producer, turn, callId])
}

/** The turn record a row's write names, or undefined for a row in no turn or from a host that
 *  names none. */
export function agentJournalStatedTurn(
  scope: AgentJournalTurnScope | undefined
): string | undefined {
  return scope?.kind === 'turn' ? scope.turnItemId : undefined
}

/** Each journal item's stated turn (`agentJournalStatedTurn`), by item id. */
export function agentJournalStatedTurns(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, string> {
  const turns = new Map<string, string>()
  for (const item of items ?? []) {
    const turn = agentJournalStatedTurn(item.turnScope)
    if (turn !== undefined) {
      turns.set(item.itemId, turn)
    }
  }
  return turns
}

/**
 * Reads, row by row in transcript order, the turn a row's calls belong to for
 * {@link nativeChatToolCallKey}: the turn the journal states the row belongs to, else the one the
 * nearest turn-opening row before it opened. The fallback serves hosts that state no turn; a
 * stated turn wins so a call revised after a mid-turn send stays one call.
 */
export function nativeChatCallTurnReader(): (
  id: string,
  opensTurn: boolean,
  statedTurn: string | undefined
) => string {
  let opened = ''
  return (id, opensTurn, statedTurn) => {
    if (opensTurn) {
      opened = id
    }
    return statedTurn === undefined ? `after:${opened}` : `turn:${statedTurn}`
  }
}

/** Each journal item's call turn ({@link nativeChatCallTurnReader}), by item id. A root user
 *  message opens a turn. */
export function agentJournalCallTurns(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlyMap<string, string> {
  const read = nativeChatCallTurnReader()
  const turns = new Map<string, string>()
  for (const item of items ?? []) {
    const opensTurn =
      item.body.kind === 'message' && item.body.role === 'user' && isRootAgentJournalItem(item)
    turns.set(item.itemId, read(item.itemId, opensTurn, agentJournalStatedTurn(item.turnScope)))
  }
  return turns
}

/**
 * The calls a row's task blocks name as the ones that started them, as call keys. A subagent's own
 * row names the call its parent made; a background task's row is written by the agent that made
 * the call.
 */
export function nativeChatTaskSpawnCallKeys(
  blocks: readonly NativeChatBlock[],
  rowProducer: string | null,
  turn: string
): string[] {
  const keys: string[] = []
  for (const block of blocks) {
    const producer = isSubagentBlock(block) ? (block.parentId ?? null) : rowProducer
    for (const sighting of nativeChatTaskSightings([block], '')) {
      if (sighting.spawnCallId !== undefined) {
        keys.push(nativeChatToolCallKey(producer, turn, sighting.spawnCallId))
      }
    }
  }
  return keys
}

/** The call a journal row holds, when the row is one call and its output and nothing else. */
function journalToolCall(
  message: NativeChatMessage,
  turn: string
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
  return {
    key: nativeChatToolCallKey(agentJournalItemSubagentId(message), turn, callId),
    position
  }
}

const mergedRows = new WeakMap<
  NativeChatMessage,
  { newest: NativeChatMessage; row: NativeChatMessage }
>()

/**
 * The structured journal's rows with each tool call drawn once, as desktop's turn projection draws
 * it. A call a later journal item revised (same producer, turn and `callId`, see
 * {@link nativeChatToolCallKey}) draws the newest item's blocks in the first item's row, under the
 * first item's id, so its work run step keeps its key, its place and a single count. `statedTurns`
 * is each row's stated turn by id (`agentJournalStatedTurns`). Rows without a journal position
 * (terminal transcripts) pass through unchanged, and a merged row keeps its identity while its
 * newest item does.
 */
export function mergeRevisedNativeChatToolCalls(
  messages: readonly NativeChatMessage[],
  statedTurns?: ReadonlyMap<string, string> | null
): NativeChatMessage[] {
  const calls = new Map<
    string,
    { index: number; firstRow: NativeChatMessage; position: AgentJournalPosition }
  >()
  const output: NativeChatMessage[] = []
  const turnOf = nativeChatCallTurnReader()
  for (const message of messages) {
    const turn = turnOf(
      message.id,
      message.role === 'user' && isRootAgentJournalItem(message),
      statedTurns?.get(message.id)
    )
    const call = journalToolCall(message, turn)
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
