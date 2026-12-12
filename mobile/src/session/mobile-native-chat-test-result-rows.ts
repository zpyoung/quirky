import { agentJournalItemSubagentId } from '../../../src/shared/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import {
  agentJournalCallTurns,
  nativeChatToolCallKey
} from '../../../src/shared/native-chat-tool-call-revisions'
import type { NativeChatTestVerdict } from '../../../src/shared/native-chat-work-run-steps'

export type MobileFoldedTestResults = {
  /** The `test-result` rows a call's step already shows, by row id: they draw nothing. */
  rows: ReadonlySet<string>
  /** Each such result's verdict, by the journal item id of the call it names, so that call's
   *  step reads as failed when its tests failed, whatever its exit code. */
  callVerdicts: ReadonlyMap<string, NativeChatTestVerdict>
}

/**
 * The `test-result` rows a call's step already shows, and the verdict each carries to its call.
 * The host derives each one from a shell call's output and names that call by its provider id, or
 * its item id when it has none, so a result whose call the journal holds in the same turn and
 * producer (`nativeChatToolCallKey`) restates that step and draws nothing of its own.
 */
export function selectMobileFoldedTestResults(
  items: readonly AgentJournalRenderItem[] | undefined
): MobileFoldedTestResults {
  const turns = agentJournalCallTurns(items)
  const keyOf = (item: AgentJournalRenderItem, callId: string): string =>
    nativeChatToolCallKey(agentJournalItemSubagentId(item), turns.get(item.itemId) ?? '', callId)
  const calls = new Map<string, string[]>()
  for (const item of items ?? []) {
    if (item.body.kind === 'tool-call') {
      const key = keyOf(item, item.body.callId ?? item.itemId)
      calls.set(key, [...(calls.get(key) ?? []), item.itemId])
    }
  }
  const rows = new Set<string>()
  const callVerdicts = new Map<string, NativeChatTestVerdict>()
  for (const item of items ?? []) {
    if (item.body.kind !== 'test-result') {
      continue
    }
    const callItems = calls.get(keyOf(item, item.body.callId))
    if (!callItems) {
      continue
    }
    rows.add(item.itemId)
    const { state, failed } = item.body
    for (const callItem of callItems) {
      callVerdicts.set(callItem, failed === undefined ? { state } : { state, failed })
    }
  }
  return { rows, callVerdicts }
}
