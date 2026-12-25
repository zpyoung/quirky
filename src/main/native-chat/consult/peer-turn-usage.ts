// What a peer's turn used and cost, as the card shows it, from the facts its journal's turn rows
// carry.

import type { AgentSessionContextUsage } from '../../../shared/agent-session-context-usage'
import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type { PeerUsage } from './peer-turn-result'

/** The session's cost as of the turn before: zero when there is none, null when it carries no cost,
 *  as then nobody knows how much of a later total was its own. */
export function sessionCostBefore(
  items: readonly AgentJournalRenderItem[],
  sequence: number
): number | null {
  const earlier = items.flatMap((item) =>
    item.sequence < sequence ? (readAgentJournalTurn(item.body) ?? []) : []
  )
  return earlier.length === 0 ? 0 : (earlier.at(-1)?.contextUsage?.sessionCost?.usd ?? null)
}

/** What one turn cost from the session's running totals; a total below the earlier one is a
 *  restarted count. Null when the harness reported none, or the earlier one is unknown. */
function turnCostUsd(after: number | undefined, before: number | null): number | null {
  if (after === undefined || before === null) {
    return null
  }
  return after >= before ? after - before : after
}

/** Tokens a card shows: an estimate counts every input token the model read; a report only its
 *  total. Cost is this turn's share of the session's reported total. Null when the harness said
 *  nothing usable. */
export function peerUsage(
  contextUsage: AgentSessionContextUsage | undefined,
  costBefore: number | null = 0
): PeerUsage | null {
  const used = contextUsage?.used
  const costUsd = turnCostUsd(contextUsage?.sessionCost?.usd, costBefore)
  const cost = {
    costUsd,
    ...(costUsd !== null && contextUsage?.sessionCost?.quality
      ? { costQuality: 'estimated' as const }
      : {})
  }
  switch (used?.kind) {
    case 'estimate':
      return {
        inputTokens:
          used.usage.inputTokens +
          used.usage.cacheCreationInputTokens +
          used.usage.cacheReadInputTokens,
        outputTokens: used.usage.outputTokens,
        ...cost
      }
    case 'report':
      return { inputTokens: used.usedTokens, outputTokens: 0, ...cost }
    case 'unknown':
    case undefined:
      return null
  }
}
