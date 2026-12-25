import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import { readAgentJournalTurn } from './agent-session-turn-record'

export type AgentSessionSpend = {
  usd: number
  /** False while no turn has recorded a cost. */
  isKnown: boolean
  isEstimated: boolean
  /** A turn runs, or what it cost may be missing. */
  isMissing: boolean
}

/** Each turn records the chat's total so far; a lower total than before is a count that restarted. */
export function agentSessionSpend(
  items: readonly Pick<AgentJournalRenderItem, 'agentId' | 'body'>[]
): AgentSessionSpend {
  const spend = { usd: 0, isKnown: false, isEstimated: false, isMissing: false }
  let before = 0
  for (const turn of items
    .filter(isRootAgentJournalItem)
    .flatMap(({ body }) => readAgentJournalTurn(body) ?? [])) {
    const cost = turn.contextUsage?.sessionCost
    if (!cost || !Number.isFinite(cost.usd)) {
      spend.isMissing = true
      continue
    }
    spend.usd += cost.usd >= before ? cost.usd - before : cost.usd
    before = cost.usd
    spend.isKnown = true
    spend.isEstimated ||= Boolean(cost.quality)
    // A turn cut short may hold only the total from before it was cut.
    spend.isMissing ||=
      turn.state !== 'completed' && cost.capturedAt < (turn.completedAt ?? Infinity)
  }
  return spend
}
