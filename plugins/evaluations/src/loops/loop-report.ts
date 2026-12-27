import { median } from '../overview/run-overview'
import { compareLoops } from './loop-cohorts'
import type { JudgedLoop } from './loop-outcomes'
import { revalidateLoopRecommendation, type LoopRecommendation } from './loop-recommendation'
import type { LoopSyncState } from './loop-store'

/** How long a finished read stays current: the job lists loops every five minutes. */
export const LOOP_HISTORY_FRESH_MS = 10 * 60_000

/**
 * The cohort claims completeness only on a finished, unbroken, recent read with
 * nothing unread. A refusal or withdrawal after that read ends the claim.
 */
export function isLoopHistoryComplete(
  judged: readonly JudgedLoop[],
  sync: LoopSyncState | null,
  isObserving: boolean,
  now: number = Date.now()
): boolean {
  return (
    isObserving &&
    sync !== null &&
    sync.completeAt !== null &&
    !sync.isPartial &&
    sync.problem === null &&
    sync.waiting === 0 &&
    sync.checkedAt <= now &&
    now - sync.checkedAt <= LOOP_HISTORY_FRESH_MS &&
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
    withdrawnDigests = [],
    policyChoiceDigest = null,
    familyOf = new Map(),
    familyDigest = null,
    ruleDigest = null,
    now = Date.now()
  }: {
    sync: LoopSyncState | null
    isObserving: boolean
    hasRule: boolean
    recommendations?: readonly LoopRecommendation[]
    withdrawnDigests?: readonly string[]
    /** The owner's stored choice. A stored hypothesis records the choice it kept. */
    policyChoiceDigest?: string | null
    familyOf?: ReadonlyMap<string, string>
    familyDigest?: string | null
    ruleDigest?: string | null
    now?: number
  },
  offset: number
) {
  const { groups, ...comparison } = compareLoops(judged)
  const complete = isLoopHistoryComplete(judged, sync, isObserving, now)
  return {
    ...countLoops(judged, sync),
    isObserving,
    hasRule,
    // A withdrawn setup's record is erased at withdrawal; this filter keeps any
    // stale copy a reader still holds from being shown or used again.
    recommendations: recommendations
      .filter(({ policyDigest }) => !withdrawnDigests.includes(policyDigest))
      .map((recommendation) => {
        const standing = revalidateLoopRecommendation(recommendation, {
          loops: judged,
          isHistoryComplete: complete,
          familyOf,
          familyDigest,
          ruleDigest,
          withdrawnDigests,
          selectedPolicyDigest: policyChoiceDigest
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
