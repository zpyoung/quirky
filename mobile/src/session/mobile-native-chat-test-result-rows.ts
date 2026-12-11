import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'

/**
 * The `test-result` rows a call's step already shows, by row id. The host derives each one from a
 * shell call's output and names that call by its provider id, or its item id when it has none, so
 * a result whose call the journal holds restates that step and draws nothing of its own.
 */
export function selectMobileFoldedTestResults(
  items: readonly AgentJournalRenderItem[] | undefined
): ReadonlySet<string> {
  const calls = new Set<string>()
  for (const item of items ?? []) {
    if (item.body.kind === 'tool-call') {
      calls.add(item.body.callId ?? item.itemId)
    }
  }
  const folded = new Set<string>()
  for (const item of items ?? []) {
    if (item.body.kind === 'test-result' && calls.has(item.body.callId)) {
      folded.add(item.itemId)
    }
  }
  return folded
}
