import { z } from 'zod'

export const STATS_TOKEN_ANALYTICS_RUNTIME_CAPABILITY = 'stats.token-analytics.v1' as const

export const StatsTokenAnalyticsSchema = z
  .array(
    z.object({
      agent: z.enum(['claude', 'codex', 'opencode', 'muse']),
      sessions: z.number().int().nonnegative(),
      tokens: z.number().nonnegative(),
      estimatedCostUsd: z.number().nonnegative().nullable()
    })
  )
  .max(4)

export type StatsTokenAnalytics = z.infer<typeof StatsTokenAnalyticsSchema>
