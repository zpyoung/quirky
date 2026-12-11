import { z } from 'zod'
import type { StatsTokenAnalytics } from '../../shared/stats-token-analytics'
import type { UsageServiceEndpoint } from './usage-service-protocol'

const usageScope = { scope: 'quirky', range: '30d' }
const sessionsAndCost = z.object({
  sessions: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().nullable().optional()
})
const claudeSummary = sessionsAndCost.extend({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative()
})
const usageSummary = sessionsAndCost.extend({ totalTokens: z.number().nonnegative() })
const providers = [
  ['claude', 'claudeUsage'],
  ['codex', 'codexUsage'],
  ['opencode', 'openCodeUsage'],
  ['muse', 'museUsage']
] as const

export async function readHostStatsTokenAnalytics(
  endpoint: Pick<UsageServiceEndpoint, 'call'>
): Promise<StatsTokenAnalytics> {
  return Promise.all(
    providers.map(async ([agent, provider]) => {
      const raw = await endpoint.call(`${provider}:getSummary`, usageScope)
      if (agent === 'claude') {
        const summary = claudeSummary.parse(raw)
        return {
          agent,
          sessions: summary.sessions,
          tokens:
            summary.inputTokens +
            summary.outputTokens +
            summary.cacheReadTokens +
            summary.cacheWriteTokens,
          estimatedCostUsd: summary.estimatedCostUsd ?? null
        }
      }
      const summary = usageSummary.parse(raw)
      return {
        agent,
        sessions: summary.sessions,
        tokens: summary.totalTokens,
        estimatedCostUsd: summary.estimatedCostUsd ?? null
      }
    })
  )
}
