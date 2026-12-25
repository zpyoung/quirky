import { addedCosts } from '../packages/plugin-sdk/agent-usage'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import { readAgentJournalTurn } from './agent-session-turn-record'

export const MICROS_PER_USD = 1_000_000

export type AgentSessionSpend = {
  micros: number
  /** False while no turn has recorded a cost. */
  isKnown: boolean
  isEstimated: boolean
  /** A turn runs, or what it cost may be missing. */
  isMissing: boolean
}

/** Each turn records the chat's total so far, which `addedCosts` reads. */
export function agentSessionSpend(
  items: readonly Pick<AgentJournalRenderItem, 'agentId' | 'body'>[]
): AgentSessionSpend {
  const turns = items
    .filter(isRootAgentJournalItem)
    .flatMap(({ body }) => readAgentJournalTurn(body) ?? [])
  const costs = turns.flatMap((turn) => {
    const cost = turn.contextUsage?.sessionCost
    return cost && Number.isFinite(cost.usd) ? [{ turn, cost }] : []
  })
  const added = addedCosts(
    costs.map(({ cost }) => ({
      sessionId: 'chat',
      micros: String(Math.round(cost.usd * MICROS_PER_USD)),
      currency: 'USD',
      quality: cost.quality ? 'estimated' : 'reported'
    }))
  )
  return {
    micros: Number(added.reduce<bigint>((sum, micros) => sum + (micros ?? 0n), 0n)),
    isKnown: costs.length > 0,
    isEstimated: costs.some(({ cost }) => Boolean(cost.quality)),
    isMissing:
      costs.length < turns.length ||
      // A turn cut short may hold only the total from before it was cut.
      costs.some(
        ({ turn, cost }) =>
          turn.state !== 'completed' && cost.capturedAt < (turn.completedAt ?? Infinity)
      )
  }
}
