// Bounded views for the trajectory-history harness module: digests and counts only.
/** The live progress summary the trajectory-history module reads; digests and counts only. */
export type TrajectoryLiveSummaryView = {
  version: 1
  capturedAt: number
  objective: number
  coverage: { complete: boolean; gaps: string[]; ending: string }
  totals: { calls: number; failed: number; recovered: number; redundant: number }
  attempts: {
    label: string
    calls: number
    failed: number
    succeeded: number
    unknown: number
    lastAt: number | null
    lastMeaningfulChangeAt: number | null
  }[]
  findings: {
    pattern: string
    status: 'open' | 'recovered'
    confidence: 'high' | 'medium' | 'low'
    reason: string
    evidence: string[]
    evidenceEvents: {
      id: string
      actor: string
      kind: string
      outcome: string
      at: number | null
    }[]
    evidenceTotal: number
    attempts: string[]
    count: number
  }[]
  context: {
    windowTokens: number | null
    usedTokens: number | null
    cacheReadTokens: number | null
    cacheWriteTokens: number | null
  }
  spend: { usd: number | null; unpricedMessages: boolean }
}

export type TrajectoryUnavailableView = { kind: 'unavailable'; reason: string }
export type TrajectoryProgressResult =
  | { kind: 'summary'; summary: TrajectoryLiveSummaryView }
  | TrajectoryUnavailableView
export type TrajectoryCostResult =
  | {
      kind: 'ok'
      source: 'live' | 'history'
      usd: number | null
      unpricedMessages: boolean
      context: TrajectoryLiveSummaryView['context'] | null
      tokens: {
        input: number | null
        output: number | null
        cacheRead: number | null
        cacheWrite: number | null
      } | null
    }
  | TrajectoryUnavailableView
export type TrajectorySpendGroupView = {
  currency: string
  quality: string
  micros: string
  requests: number
}
export type TrajectorySimilarParams = {
  failureTool?: string
  component?: string
  objectiveRevision?: string
  limit?: number
}
export type TrajectorySimilarResultView =
  | {
      kind: 'ok'
      matches: {
        ref: { project: string; host: string; run: string; attempt: string }
        score: number
        explanations: string[]
        mismatches: string[]
        recovery: string | null
        failureTools: string[]
        spend: TrajectorySpendGroupView[]
      }[]
      searchedAttempts: number
      eligibleAttempts: number
      dedupedAttempts: number
      insufficientEvidence: boolean
    }
  | TrajectoryUnavailableView
export type TrajectoryCompareParams = {
  left: { run: string; attempt: string }
  right: { run: string; attempt: string }
}
export type TrajectoryCompareResultView =
  | {
      kind: 'ok'
      method: 'bounded-alignment'
      commonSteps: number
      firstDivergence: {
        leftIndex: number | null
        rightIndex: number | null
        leftKey: string | null
        rightKey: string | null
      }
      leftOnly: { keys: string[]; total: number }
      rightOnly: { keys: string[]; total: number }
      spend: {
        left: TrajectorySpendGroupView[]
        right: TrajectorySpendGroupView[]
        sharedPrefixSteps: number
        combined: TrajectorySpendGroupView[]
      }
      coverage: { gaps: string[]; leftGaps: string[]; rightGaps: string[] }
    }
  | TrajectoryUnavailableView

/** The harness module entry for trajectory history, as harness-bridge messages see it. */
export type TrajectoryHistoryMessages = {
  requests: {
    progress: { params: Record<string, never>; result: TrajectoryProgressResult }
    cost: { params: Record<string, never>; result: TrajectoryCostResult }
    similar: { params: TrajectorySimilarParams; result: TrajectorySimilarResultView }
    recoveries: { params: TrajectorySimilarParams; result: TrajectorySimilarResultView }
    compare: { params: TrajectoryCompareParams; result: TrajectoryCompareResultView }
    timeline: { params: { limit?: number; cursor?: string }; result: TrajectoryTimelineResultView }
    cohort: {
      params: { groupBy: 'tool' | 'attemptOutcome' | 'model' | 'actor' | 'stepType' }
      result: TrajectoryCohortResultView
    }
  }
  events: Record<never, never>
  commands: Record<never, never>
}

export type TrajectoryTimelineResultView =
  | {
      kind: 'ok'
      attempts: {
        ref: { project: string; host: string; run: string; attempt: string }
        outcome: string | null
        steps: number
        startedAt: string | null
        spend: TrajectorySpendGroupView[]
      }[]
      totalAttempts: number
      cursor: string | null
      more: boolean
      coverageGaps: string[]
    }
  | TrajectoryUnavailableView

export type TrajectoryCohortResultView =
  | {
      kind: 'ok'
      groupBy: string
      groups: { key: string | null; attempts: number; calls: number; failures: number }[]
      totalAttempts: number
      totalCalls: number
    }
  | TrajectoryUnavailableView
