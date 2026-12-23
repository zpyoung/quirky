import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import { finalProseQuestion } from './agent-prose-question'
import { readAgentJournalTurn } from './agent-session-turn-record'
import {
  isStructuredAgentSessionCommandRow,
  structuredAgentSessionCommandTurnItemIds
} from './structured-agent-session-command-entry'
import {
  structuredAgentSessionAssistantProse,
  type StructuredAgentSessionLatestRequest
} from './structured-agent-session-latest-request'

/** The root reply still needing an answer after a clean turn, never working commentary or tool output. */
export function structuredAgentSessionProseQuestionItem(
  items: readonly AgentJournalRenderItem[],
  request: StructuredAgentSessionLatestRequest | null
): AgentJournalRenderItem | null {
  if (
    request?.kind !== 'turn' ||
    request.turnState !== 'completed' ||
    request.outcome !== 'success'
  ) {
    return null
  }
  const commandTurns = structuredAgentSessionCommandTurnItemIds(items)
  const turnItemId = items.find(
    (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body)?.turnId === request.id
  )?.itemId
  const reply: { item: AgentJournalRenderItem; prose: string }[] = []
  let beforeTurn = false
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (
      !item ||
      !isRootAgentJournalItem(item) ||
      isStructuredAgentSessionCommandRow(item, commandTurns)
    ) {
      continue
    }
    if (item.itemId === turnItemId) {
      beforeTurn = true
      continue
    }
    const body = item.body
    if (
      body.kind === 'tool-call' ||
      body.kind === 'diff' ||
      body.kind === 'question' ||
      body.kind === 'approval'
    ) {
      break
    }
    if (body.kind !== 'message') {
      continue
    }
    if (body.role === 'user') {
      break
    }
    if (body.role !== 'assistant') {
      continue
    }
    if (
      body.state === 'running' ||
      (beforeTurn && item.turnScope?.kind !== 'turn') ||
      (item.turnScope?.kind === 'turn' && item.turnScope.turnItemId !== turnItemId) ||
      body.blocks.some((block) => block.type === 'tool-call' || block.type === 'tool-result')
    ) {
      break
    }
    reply.unshift({ item, prose: structuredAgentSessionAssistantProse(body) })
  }
  const question = finalProseQuestion(reply.map(({ prose }) => prose).join('\n\n'))
  return question === null
    ? null
    : (reply.findLast(({ prose }) => prose.includes(question) && finalProseQuestion(prose) !== null)
        ?.item ?? null)
}
