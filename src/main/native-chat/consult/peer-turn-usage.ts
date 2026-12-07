// What a peer's turn used and cost, as the card shows it, from the facts its journal's turn rows
// carry.

import type { AgentSessionContextUsage } from '../../../shared/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { PeerUsage } from './peer-turn-runner'

/** The session's reported cost as of the newest earlier turn that carried one. */
export function sessionCostBefore(
  items: readonly AgentJournalRenderItem[],
  sequence: number
): number | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const cost =
      item && item.sequence < sequence
        ? readAgentJournalTurn(item.body)?.contextUsage?.sessionCost
        : undefined
    if (cost) {
      return cost.usd
    }
  }
  return undefined
}

/** What one turn cost from the session's running totals; a total below the earlier one is a
 *  restarted count. Null when the harness reported none. */
function turnCostUsd(after: number | undefined, before: number | undefined): number | null {
  if (after === undefined) {
    return null
  }
  return before !== undefined && after >= before ? after - before : after
}

/** Tokens a card shows: an estimate counts every input token the model read; a report only its
 *  total. Cost is this turn's share of the session's reported total. Null when the harness said
 *  nothing usable. */
export function peerUsage(
  contextUsage: AgentSessionContextUsage | undefined,
  costBefore?: number
): PeerUsage | null {
  const used = contextUsage?.used
  const costUsd = turnCostUsd(contextUsage?.sessionCost?.usd, costBefore)
  switch (used?.kind) {
    case 'estimate':
      return {
        inputTokens:
          used.usage.inputTokens +
          used.usage.cacheCreationInputTokens +
          used.usage.cacheReadInputTokens,
        outputTokens: used.usage.outputTokens,
        costUsd
      }
    case 'report':
      return { inputTokens: used.usedTokens, outputTokens: 0, costUsd }
    case 'unknown':
    case undefined:
      return null
  }
}
