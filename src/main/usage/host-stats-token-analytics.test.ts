import { describe, expect, it } from 'vitest'
import { readHostStatsTokenAnalytics } from './host-stats-token-analytics'

const providerSummaries: Record<string, unknown> = {
  'claudeUsage:getSummary': {
    sessions: 3,
    inputTokens: 10,
    outputTokens: 15,
    cacheReadTokens: 20,
    cacheWriteTokens: 5,
    estimatedCostUsd: 1,
    topProject: 'not part of the remote summary'
  },
  'codexUsage:getSummary': { sessions: 4, totalTokens: 75, estimatedCostUsd: 2 },
  'openCodeUsage:getSummary': { sessions: 5, totalTokens: 125, estimatedCostUsd: null },
  'museUsage:getSummary': { sessions: 6, totalTokens: 150 }
}

describe('host token analytics', () => {
  it('returns only workspace-scoped counts and cost, including Claude cache tokens', async () => {
    const snapshot = await readHostStatsTokenAnalytics({
      async call(method, scope) {
        expect(scope).toEqual({ scope: 'quirky', range: '30d' })
        return providerSummaries[method]
      }
    })
    expect(snapshot).toEqual([
      { agent: 'claude', sessions: 3, tokens: 50, estimatedCostUsd: 1 },
      { agent: 'codex', sessions: 4, tokens: 75, estimatedCostUsd: 2 },
      { agent: 'opencode', sessions: 5, tokens: 125, estimatedCostUsd: null },
      { agent: 'muse', sessions: 6, tokens: 150, estimatedCostUsd: null }
    ])
  })
})
