import { z } from 'zod'
import { getLocalUsageDay } from '../../../src/main/usage/usage-calendar-range'
import { filterUsageDaily } from '../../../src/main/usage/usage-scope-filters'

export const statsOwnerUsage = {
  Studio: { tokens: 451, label: '451 tokens · 2 sessions · $1.25' },
  Travel: { tokens: 862, label: '862 tokens · 2 sessions · $1.25' }
} as const
export const syntheticStatsWorkspaceLabel = 'synthetic-workspace-label'

const querySchema = z.object({
  scope: z.enum(['quirky', 'all']),
  range: z.enum(['7d', '30d', '90d', 'all'])
})

export function syntheticStatsUsageEndpoint(tokens: number) {
  const day = getLocalUsageDay(new Date().toISOString()) ?? ''
  const rows = [
    { day, tokens, worktreeId: 'synthetic-worktree' },
    { day, tokens: 7_777, worktreeId: null },
    { day: '2000-01-01', tokens: 8_888, worktreeId: 'synthetic-worktree' }
  ]
  return {
    async call(method: string, params?: unknown) {
      const { scope, range } = querySchema.parse(params)
      if (method === 'claudeUsage:getSummary') {
        return {
          sessions: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0
        }
      }
      if (method === 'codexUsage:getSummary') {
        const totalTokens = filterUsageDaily(rows, scope, range).reduce(
          (sum, row) => sum + row.tokens,
          0
        )
        return {
          sessions: 2,
          totalTokens,
          estimatedCostUsd: 1.25,
          topProject: syntheticStatsWorkspaceLabel
        }
      }
      return { sessions: 0, totalTokens: 0 }
    }
  }
}
