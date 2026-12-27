import { median } from '../overview/run-overview'
import { compareLoops } from './loop-cohorts'
import type { JudgedLoop } from './loop-outcomes'
import { revalidateLoopRecommendation, type LoopRecommendation } from './loop-recommendation'
import type { LoopSyncState } from './loop-store'

/** The cohort claims completeness only on a finished, unbroken read with nothing unread. */
export function isLoopHistoryComplete(
  judged: readonly JudgedLoop[],
  sync: LoopSyncState | null,
  isObserving: boolean
): boolean {
  return (
    isObserving &&
    sync !== null &&
    sync.completeAt !== null &&
    !sync.isPartial &&
    sync.problem === null &&
    sync.waiting === 0 &&
    !judged.some(({ isUnreadable }) => isUnreadable)
  )
}

const LOOP_PAGE = 25
const GROUPS_SHOWN = 6
const POLICIES_SHOWN = 6
const GAPS_SHOWN = 3

function rowOf({ loopId, summary, outcome, issueId, isUnreadable }: JudgedLoop) {
  return {
    loopId,
    isUnreadable,
    outcome,
    issueId,
    startedAt: summary?.startedAt ?? null,
    state: summary?.state ?? null,
    ended: summary?.outcome ?? null,
    agent: summary?.roles.worker.agent ?? null,
    otherWorkers: summary?.roles.otherWorkers ?? null,
    criticAgent: summary?.policy.agents?.critic?.agent ?? null,
    races: summary?.races.total ?? null,
    cost: summary?.total.cost ?? null
  }
}

function countsOf(judged: readonly JudgedLoop[]) {
  const outcomes = { confirmed: 0, failed: 0, pending: 0, unknown: 0 }
  for (const { outcome } of judged) {
    outcomes[outcome.state] += 1
  }
  return { loops: judged.length, outcomes }
}

function historyOf(judged: readonly JudgedLoop[], sync: LoopSyncState | null) {
  return {
    completeAt: sync?.completeAt ?? null,
    problem: sync?.problem ?? null,
    isPartial: sync?.isPartial ?? false,
    waiting: sync?.waiting ?? 0,
    gaps: sync?.gaps.slice(-GAPS_SHOWN) ?? [],
    unreadable: judged.filter(({ isUnreadable }) => isUnreadable).length
  }
}

/** All that a paired device gets: counts, and whether they lack anything. */
export function countLoops(judged: readonly JudgedLoop[], sync: LoopSyncState | null) {
  return { counts: countsOf(judged), history: historyOf(judged, sync) }
}

export function describeLoops(
  judged: readonly JudgedLoop[],
  {
    sync,
    isObserving,
    hasRule,
    recommendations = [],
    withdrawnDigests = []
  }: {
    sync: LoopSyncState | null
    isObserving: boolean
    hasRule: boolean
    recommendations?: readonly LoopRecommendation[]
    withdrawnDigests?: readonly string[]
  },
  offset: number
) {
  const { groups, ...comparison } = compareLoops(judged)
  const complete = isLoopHistoryComplete(judged, sync, isObserving)
  return {
    ...countLoops(judged, sync),
    isObserving,
    hasRule,
    recommendations: recommendations.map((recommendation) => {
      const standing = revalidateLoopRecommendation(recommendation, {
        loops: judged,
        isHistoryComplete: complete,
        withdrawnDigests,
        selectedPolicyDigest: recommendation.keptPolicyDigest
      })
      return standing.ok
        ? { ...recommendation, isIntact: true, invalidReasons: [] }
        : {
            ...recommendation,
            isIntact: false,
            fallbackDigest: standing.fallbackDigest,
            invalidReasons: standing.reasons
          }
    }),
    withdrawnPolicyDigests: [...withdrawnDigests],
    comparison: {
      ...comparison,
      groupCount: groups.length,
      groups: groups.slice(0, GROUPS_SHOWN).map(({ policies, ...group }) => ({
        ...group,
        policyCount: policies.length,
        policies: policies.slice(0, POLICIES_SHOWN)
      }))
    },
    offset,
    pageSize: LOOP_PAGE,
    loops: judged.slice(offset, offset + LOOP_PAGE).map(rowOf)
  }
}

export function describeLoop(loop: JudgedLoop, { hasRule }: { hasRule: boolean }) {
  const { summary, link, links, laterProblem, taskClass, risk } = loop
  const waits = summary?.answerWaitsMs ?? []
  return {
    ...rowOf(loop),
    issueKey: link?.issueKey ?? null,
    /** An issue has no page without a success rule. */
    hasIssuePage: hasRule && loop.issueId !== null,
    laterProblem,
    taskClass,
    risk,
    links,
    details: summary,
    answers: {
      median: median(waits),
      count: waits.length,
      unknown: Math.max(0, (summary?.questions ?? waits.length) - waits.length),
      totalMs:
        summary !== null &&
        summary !== undefined &&
        summary.questions === waits.length &&
        summary.omitted.ownerDecisions === 0
          ? waits.reduce((sum, value) => sum + value, 0)
          : null
    }
  }
}
