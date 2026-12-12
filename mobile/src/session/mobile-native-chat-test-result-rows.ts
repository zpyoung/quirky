import { agentJournalItemSubagentId } from '../../../src/shared/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  agentJournalCallTurns,
  nativeChatToolCallKey
} from '../../../src/shared/native-chat-tool-call-revisions'

/**
 * The `test-result` rows a call's step already shows, by row id. The host derives each one from a
 * shell call's output and names that call by its provider id, or its item id when it has none, so
 * a result whose call the journal holds in the same turn and producer (`nativeChatToolCallKey`)
 * restates that step and draws nothing of its own.
 */
export function selectMobileFoldedTestResults(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlySet<string> {
  const turns = agentJournalCallTurns(items)
  const keyOf = (item: AgentJournalRenderItem, callId: string): string =>
    nativeChatToolCallKey(agentJournalItemSubagentId(item), turns.get(item.itemId) ?? '', callId)
  const calls = new Set<string>()
  for (const item of items ?? []) {
    if (item.body.kind === 'tool-call') {
      calls.add(keyOf(item, item.body.callId ?? item.itemId))
    }
  }
  const folded = new Set<string>()
  for (const item of items ?? []) {
    if (item.body.kind === 'test-result' && calls.has(keyOf(item, item.body.callId))) {
      folded.add(item.itemId)
    }
  }
  return folded
}
