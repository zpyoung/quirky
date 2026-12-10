import { isAgentSessionContextClear } from './agent-session-context-clear'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from './agent-session-journal-types'
import { readAgentJournalTurn } from './agent-session-turn-record'

/** Root responses with a settled containing turn, newest last. Imported transcripts may have no turn record. */
export function completedChatResponses(
  items: readonly AgentJournalRenderItem[],
  working: boolean
): Map<string, number> {
  const turns = new Map<string, AgentJournalTurnLifecycle>()
  let floor = 0
  let lastOpener = -1
  for (const [index, item] of items.entries()) {
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    if (isAgentSessionContextClear(item.body)) {
      floor = index + 1
    }
    const turn = readAgentJournalTurn(item.body)
    if (turn) {
      turns.set(item.itemId, turn)
      if (turn.userItemId) {
        turns.set(turn.userItemId, turn)
      }
    }
    if (opensImportedTurn(item) || item.body.kind === 'switch') {
      lastOpener = index
    }
  }
  const completed = new Map<string, number>()
  let opener: string | undefined
  for (let index = floor; index < items.length; index += 1) {
    const item = items[index]!
    if (!isRootAgentJournalItem(item)) {
      continue
    }
    if (opensImportedTurn(item)) {
      opener = item.itemId
    } else if (item.body.kind === 'switch') {
      opener = undefined
    }
    const { body, turnScope } = item
    if (
      body.kind !== 'message' ||
      body.role !== 'assistant' ||
      body.state === 'running' ||
      !body.blocks.some((block) => block.type === 'text' && block.text.trim() !== '')
    ) {
      continue
    }
    const key = turnScope?.kind === 'turn' ? turnScope.turnItemId : opener
    const turn = key === undefined ? undefined : turns.get(key)
    if (
      turn
        ? turn.state === 'completed' || turn.state === 'interrupted'
        : turnScope?.kind !== 'turn' && (index < lastOpener || !working)
    ) {
      completed.set(item.itemId, index)
    }
  }
  return completed
}

function opensImportedTurn({ body, turnScope }: AgentJournalRenderItem): boolean {
  return (
    body.kind === 'message' &&
    body.role === 'user' &&
    turnScope?.kind !== 'turn' &&
    !body.blocks.some((block) => block.type === 'tool-result')
  )
}
