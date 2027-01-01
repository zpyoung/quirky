// The host half of trajectory history (FAB-72/74): read-only progress, cost, similar-run,
// recovery and comparison answers for one chat. Scope always comes from the bridge call, never
// from tool parameters; every history answer re-collects through the authorized service, so a
// lost grant answers unavailable on the next call. Repeated use is bounded per chat.

import { TRAJECTORY_HISTORY_CONTRACT } from '../../../shared/harness-bridge/trajectory-history-contract'
import { MICROS_PER_USD } from '../../../shared/agent-session-spend'
import { isTrajectoryUnknown } from '../../../packages/plugin-sdk/trajectory'
import type {
  TrajectoryHistoryCaller,
  TrajectoryHistoryService
} from '../../trajectory-history/trajectory-history-service'
import type {
  TrajectoryComparisonProjection,
  TrajectoryLiveSummary,
  TrajectoryQueryToken,
  TrajectorySpendGroupView
} from '../rpc-progress-summary'
import { defineHostModule, hostRequest, type HostHarnessModule } from './host-module'

const { requests } = TRAJECTORY_HISTORY_CONTRACT

export type TrajectoryHostDeps = {
  live: (sessionId: string) => TrajectoryLiveSummary | null
  history: () => TrajectoryHistoryService | null
  /**
   * Publishes the bounded projection of a just-served history answer for the inspector
   * drilldown; null clears it when that answer came back unavailable (grant lost, history
   * gone). Absent on hosts without agent-data: tools still answer, nothing is projected.
   */
  project?: (
    sessionId: string,
    projection: TrajectoryComparisonProjection | null,
    token: TrajectoryQueryToken | null,
    scope?: string | null
  ) => void
  /** Issues host-side query authority at query start; absent, nothing is projected. */
  beginQuery?: (sessionId: string) => TrajectoryQueryToken | null
}

type SpendGroupLike = { currency: string; micros: string; requests: number }

const spendGroups = (groups: readonly SpendGroupLike[]): TrajectorySpendGroupView[] =>
  groups.slice(0, 8).map((group) => ({
    currency: group.currency,
    micros: group.micros,
    requests: group.requests
  }))

/** What one history query proved when it started: its host-side token and objective window. */
type QueryCapture = {
  token: TrajectoryQueryToken | null
  objective: number | null
  generation: string | null
  startedAt: number
}

function compareProjection(
  capture: QueryCapture,
  params: { left: { run: string; attempt: string }; right: { run: string; attempt: string } },
  ok: {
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
      sharedPrefixSteps: number
      combined: readonly SpendGroupLike[]
      left: readonly SpendGroupLike[]
      right: readonly SpendGroupLike[]
    }
    coverage: { gaps: string[]; leftGaps: string[]; rightGaps: string[] }
  }
): TrajectoryComparisonProjection {
  return {
    version: 1,
    kind: 'compare',
    generation: capture.generation,
    objective: capture.objective,
    seq: capture.token?.seq ?? 0,
    capturedAt: capture.startedAt,
    left: { run: params.left.run, attempt: params.left.attempt },
    right: { run: params.right.run, attempt: params.right.attempt },
    commonSteps: ok.commonSteps,
    firstDivergence: ok.firstDivergence,
    leftOnly: { keys: ok.leftOnly.keys.slice(0, 8), total: ok.leftOnly.total },
    rightOnly: { keys: ok.rightOnly.keys.slice(0, 8), total: ok.rightOnly.total },
    spend: {
      sharedPrefixSteps: ok.spend.sharedPrefixSteps,
      combined: spendGroups(ok.spend.combined),
      left: spendGroups(ok.spend.left),
      right: spendGroups(ok.spend.right)
    },
    coverage: {
      gaps: ok.coverage.gaps.slice(0, 16),
      leftGaps: ok.coverage.leftGaps.slice(0, 16),
      rightGaps: ok.coverage.rightGaps.slice(0, 16)
    }
  }
}

function similarProjection(
  capture: QueryCapture,
  mode: 'similar' | 'recoveries',
  ok: {
    searchedAttempts: number
    eligibleAttempts: number
    dedupedAttempts: number
    insufficientEvidence: boolean
    matches: {
      ref: { run: string; attempt: string }
      score: number
      recovery: string | null
      explanations: string[]
      mismatches: string[]
      spend: readonly SpendGroupLike[]
    }[]
  }
): TrajectoryComparisonProjection {
  return {
    version: 1,
    kind: 'similar',
    mode,
    generation: capture.generation,
    objective: capture.objective,
    seq: capture.token?.seq ?? 0,
    capturedAt: capture.startedAt,
    searchedAttempts: ok.searchedAttempts,
    eligibleAttempts: ok.eligibleAttempts,
    dedupedAttempts: ok.dedupedAttempts,
    insufficientEvidence: ok.insufficientEvidence,
    matches: ok.matches.slice(0, 8).map((match) => ({
      handle: { run: match.ref.run, attempt: match.ref.attempt },
      score: match.score,
      recovery: match.recovery,
      explanations: match.explanations.slice(0, 8),
      mismatches: match.mismatches.slice(0, 8),
      spend: spendGroups(match.spend)
    }))
  }
}

const MAX_CALLS_PER_MINUTE = 20
const WINDOW_MS = 60_000

const unavailable = (reason: string) => ({ kind: 'unavailable' as const, reason })

export function trajectoryHistoryModule(deps: TrajectoryHostDeps): HostHarnessModule {
  const calls = new Map<string, number[]>()
  let prunedAt = 0
  // The bound is per calling chat: one chat exhausting its budget never starves another.
  // No disconnect lifecycle reaches this module, so expired buckets are pruned on activity
  // (at most once per window) instead of accumulating one entry per chat forever.
  const admitted = (session: string, name: string): boolean => {
    const key = `${session}:${name}`
    const now = Date.now()
    if (now - prunedAt >= WINDOW_MS) {
      prunedAt = now
      for (const [bucket, stamps] of calls) {
        if (stamps.every((at) => now - at >= WINDOW_MS)) {
          calls.delete(bucket)
        }
      }
    }
    const kept = (calls.get(key) ?? []).filter((at) => now - at < WINDOW_MS)
    if (kept.length >= MAX_CALLS_PER_MINUTE) {
      calls.set(key, kept)
      return false
    }
    kept.push(now)
    calls.set(key, kept)
    return true
  }
  const callerOf = (sessionId: string): TrajectoryHistoryCaller => ({
    kind: 'session',
    sessionId,
    bridgeProved: true
  })
  const captureOf = (sessionId: string): QueryCapture => {
    const live = deps.live(sessionId)
    return {
      token: deps.beginQuery?.(sessionId) ?? null,
      objective: live?.objective ?? null,
      generation: live?.generation ?? null,
      startedAt: Date.now()
    }
  }
  return defineHostModule(TRAJECTORY_HISTORY_CONTRACT, {
    requests: {
      progress: hostRequest(requests.progress, (_params, call) => {
        if (!admitted(call.scope.session, 'progress')) {
          return unavailable('rate_limited')
        }
        const live = deps.live(call.scope.session)
        return live
          ? { kind: 'summary' as const, summary: live }
          : unavailable('capability-unavailable')
      }),
      cost: hostRequest(requests.cost, async (_params, call) => {
        if (!admitted(call.scope.session, 'cost')) {
          return unavailable('rate_limited')
        }
        const live = deps.live(call.scope.session)
        if (live) {
          return {
            kind: 'ok' as const,
            source: 'live' as const,
            usd: live.spend.usd,
            unpricedMessages: live.spend.unpricedMessages,
            context: live.context,
            tokens: {
              input: null,
              output: null,
              cacheRead: live.context.cacheReadTokens,
              cacheWrite: live.context.cacheWriteTokens
            }
          }
        }
        const history = deps.history()
        if (!history) {
          return unavailable('capability-unavailable')
        }
        const cost = await history.cost(callerOf(call.scope.session), call.signal)
        if (cost.status === 'unavailable') {
          return unavailable(cost.reason)
        }
        const usdMicros = cost.spend.prices
          .filter((price) => price.currency === 'USD')
          .reduce((sum, price) => sum + price.micros, 0)
        const hasUsd = cost.spend.prices.some((price) => price.currency === 'USD')
        return {
          kind: 'ok' as const,
          source: 'history' as const,
          usd: hasUsd ? usdMicros / MICROS_PER_USD : null,
          unpricedMessages: cost.spend.unpriced.requests > 0,
          context: null,
          tokens: {
            input: cost.spend.tokens.input.tokens,
            output: cost.spend.tokens.output.tokens,
            cacheRead: cost.spend.tokens.cacheRead.tokens,
            cacheWrite: cost.spend.tokens.cacheWrite.tokens
          }
        }
      }),
      similar: hostRequest(requests.similar, async (params, call) => {
        if (!admitted(call.scope.session, 'similar')) {
          return unavailable('rate_limited')
        }
        const capture = captureOf(call.scope.session)
        const history = deps.history()
        if (!history) {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable('history_disabled')
        }
        const caller = callerOf(call.scope.session)
        const result = await history.similar(caller, {
          ...params,
          signal: call.signal
        })
        if (result.status === 'unavailable') {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable(result.reason)
        }
        const { scope, ...rest } = result.value
        const view = { kind: 'ok' as const, ...rest }
        deps.project?.(
          call.scope.session,
          similarProjection(capture, 'similar', view),
          capture.token,
          scope.project
        )
        return view
      }),
      recoveries: hostRequest(requests.recoveries, async (params, call) => {
        if (!admitted(call.scope.session, 'recoveries')) {
          return unavailable('rate_limited')
        }
        const capture = captureOf(call.scope.session)
        const history = deps.history()
        if (!history) {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable('history_disabled')
        }
        const caller = callerOf(call.scope.session)
        const result = await history.recoveries(caller, {
          ...params,
          signal: call.signal
        })
        if (result.status === 'unavailable') {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable(result.reason)
        }
        const { scope, ...rest } = result.value
        const view = { kind: 'ok' as const, ...rest }
        deps.project?.(
          call.scope.session,
          similarProjection(capture, 'recoveries', view),
          capture.token,
          scope.project
        )
        return view
      }),
      compare: hostRequest(requests.compare, async (params, call) => {
        if (!admitted(call.scope.session, 'compare')) {
          return unavailable('rate_limited')
        }
        const capture = captureOf(call.scope.session)
        const history = deps.history()
        if (!history) {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable('history_disabled')
        }
        const result = await history.compare(
          callerOf(call.scope.session),
          params.left,
          params.right,
          call.signal
        )
        if (result.status === 'unavailable') {
          deps.project?.(call.scope.session, null, capture.token)
          return unavailable(result.reason)
        }
        const { coverage, scope, ...comparison } = result.value
        const view = {
          kind: 'ok' as const,
          ...comparison,
          coverage: {
            gaps: coverage.gaps,
            leftGaps: coverage.leftGaps,
            rightGaps: coverage.rightGaps
          }
        }
        deps.project?.(
          call.scope.session,
          compareProjection(capture, params, view),
          capture.token,
          scope.project
        )
        return view
      }),
      timeline: hostRequest(requests.timeline, async (params, call) => {
        if (!admitted(call.scope.session, 'timeline')) {
          return unavailable('rate_limited')
        }
        const history = deps.history()
        if (!history) {
          return unavailable('history_disabled')
        }
        const result = await history.timeline(callerOf(call.scope.session), {
          limit: params.limit,
          cursor: params.cursor,
          signal: call.signal
        })
        if (result.status === 'unavailable') {
          return unavailable(result.reason)
        }
        return {
          kind: 'ok' as const,
          attempts: result.value.attempts.map((attempt) => ({
            ref: attempt.ref,
            outcome: isTrajectoryUnknown(attempt.outcome) ? null : attempt.outcome,
            steps: attempt.stepsTotal,
            startedAt: isTrajectoryUnknown(attempt.startedAt) ? null : attempt.startedAt,
            spend: attempt.spend
          })),
          totalAttempts: result.value.totalAttempts,
          cursor: result.value.cursor,
          more: result.value.more,
          coverageGaps: result.value.coverage.gaps
        }
      }),
      cohort: hostRequest(requests.cohort, async (params, call) => {
        if (!admitted(call.scope.session, 'cohort')) {
          return unavailable('rate_limited')
        }
        const history = deps.history()
        if (!history) {
          return unavailable('history_disabled')
        }
        const result = await history.cohort(
          callerOf(call.scope.session),
          params.groupBy,
          call.signal
        )
        if (result.status === 'unavailable') {
          return unavailable(result.reason)
        }
        return {
          kind: 'ok' as const,
          groupBy: result.value.groupBy,
          groups: result.value.groups.map((group) => ({
            key: isTrajectoryUnknown(group.key) ? null : group.key,
            attempts: group.attempts,
            calls: group.calls,
            failures: group.failures
          })),
          totalAttempts: result.value.totalAttempts,
          totalCalls: result.value.totalCalls
        }
      })
    },
    events: {}
  })
}
