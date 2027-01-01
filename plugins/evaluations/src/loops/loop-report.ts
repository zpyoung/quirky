import { median } from '../overview/run-overview'
import { compareLoops } from './loop-cohorts'
import type { JudgedLoop } from './loop-outcomes'
import {
  duplicateLoopIdOf,
  loopChoiceScope,
  loopConditionsKey,
  loopConditionsOf,
  loopRecommendationScope,
  revalidateLoopRecommendation,
  type LoopRecommendation
} from './loop-recommendation'
import type { LoopSyncState } from './loop-store'
import {
  candidateHypothesisReasons,
  loopCandidateScope,
  loopPolicyCandidateDigest,
  type LoopPolicyCandidate
} from './loop-policy-candidate'
import {
  loopArmBindingDrift,
  type LoopOpenFolder,
  type LoopPairedComparison,
  type LoopPairedRun
} from './loop-paired-run'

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
const RECOMMENDATIONS_SHOWN = 6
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
    candidates = [],
    pairedRuns = [],
    comparisons = [],
    openFoldersByRun = {},
    withdrawnScopes = [],
    policyChoices = new Map(),
    familyOf = new Map(),
    familyDigest = null,
    ruleDigest = null,
    now = Date.now()
  }: {
    sync: LoopSyncState | null
    isObserving: boolean
    hasRule: boolean
    recommendations?: readonly LoopRecommendation[]
    /** Pinned native candidates awaiting owner-requested paired execution. */
    candidates?: readonly LoopPolicyCandidate[]
    /** Frozen paired runs pinned to candidates, annotated with live intactness on read. */
    pairedRuns?: readonly LoopPairedRun[]
    /** Open attempt folders per run, for exact resume after reload or restart. */
    openFoldersByRun?: Record<string, LoopOpenFolder[]>
    /** Comparisons already derived from those runs' recorded pairs. */
    comparisons?: readonly LoopPairedComparison[]
    /** Scopes (conditions + policy) the owner withdrew. */
    withdrawnScopes?: readonly string[]
    /** The owner's stored choices, keyed by cohort choice scope. */
    policyChoices?: ReadonlyMap<string, string>
    familyOf?: ReadonlyMap<string, string>
    familyDigest?: string | null
    ruleDigest?: string | null
    now?: number
  },
  offset: number
) {
  const { groups, ...comparison } = compareLoops(judged)
  const complete = isLoopHistoryComplete(judged, sync, isObserving, now)
  // Group the history once, so each stored hypothesis revalidates against its own
  // cohort instead of rescanning every loop.
  const cohorts = new Map<string, JudgedLoop[]>()
  for (const loop of judged) {
    const conditions = loopConditionsOf(loop)
    if (conditions === null) {
      continue
    }
    const key = loopConditionsKey(conditions)
    const cohort = cohorts.get(key) ?? []
    cohort.push(loop)
    cohorts.set(key, cohort)
  }
  const duplicatedLoopId = duplicateLoopIdOf(judged)
  const standing = recommendations
    // A withdrawn scope's record is erased at withdrawal; this filter keeps any
    // stale copy a reader still holds from being shown or used again.
    .filter(
      ({ conditions, policyDigest }) =>
        !withdrawnScopes.includes(loopRecommendationScope(conditions, policyDigest))
    )
    .toSorted((a, b) => b.decidedAt - a.decidedAt)
    .map((recommendation) => {
      const { conditions } = recommendation
      const choiceDigest = policyChoices.get(loopChoiceScope(conditions)) ?? null
      const verdict = revalidateLoopRecommendation(recommendation, {
        loops: judged,
        isHistoryComplete: complete,
        familyOf,
        familyDigest,
        ruleDigest,
        withdrawnScopes,
        selectedPolicyDigest: choiceDigest,
        cohortLoops: cohorts.get(loopConditionsKey(conditions)) ?? [],
        duplicatedLoopId
      })
      const identity = {
        scopeDigest: loopRecommendationScope(conditions, recommendation.policyDigest),
        choiceDigest
      }
      return verdict.ok
        ? { ...recommendation, ...identity, isIntact: true, invalidReasons: [] }
        : {
            ...recommendation,
            ...identity,
            isIntact: false,
            fallbackDigest: verdict.fallbackDigest,
            invalidReasons: verdict.reasons
          }
    })
  const overRunIds = new Set(comparisons.map(({ runId }) => runId))
  const policyCandidates = candidates
    .filter((candidate) => !withdrawnScopes.includes(loopCandidateScope(candidate)))
    .toSorted((a, b) => b.preparedAt - a.preparedAt)
    .map((candidate) => {
      const hypothesis = standing.find(
        (rec) =>
          loopRecommendationScope(rec.conditions, rec.policyDigest) ===
          loopCandidateScope(candidate)
      )
      const invalidReasons = candidateHypothesisReasons(candidate, hypothesis)
      const candidateDigest = loopPolicyCandidateDigest(candidate)
      return {
        ...candidate,
        candidateDigest,
        isIntact: invalidReasons.length === 0,
        invalidReasons,
        hasOpenRun: pairedRuns.some(
          (run) => run.candidateDigest === candidateDigest && !overRunIds.has(run.runId)
        )
      }
    })
  return {
    ...countLoops(judged, sync),
    isObserving,
    hasRule,
    recommendations: standing.slice(0, RECOMMENDATIONS_SHOWN),
    recommendationCount: standing.length,
    policyCandidates: policyCandidates.slice(0, RECOMMENDATIONS_SHOWN),
    policyCandidateCount: policyCandidates.length,
    pairedRuns: pairedRuns
      .toSorted((a, b) => b.createdAt - a.createdAt)
      // Only this list resumes a run and closes its folders, so one that needs either is never cut off.
      .filter(
        ({ runId }, index) =>
          index < RECOMMENDATIONS_SHOWN ||
          !overRunIds.has(runId) ||
          (openFoldersByRun[runId]?.length ?? 0) > 0
      )
      .map((run) => {
        const candidate = policyCandidates.find(
          (item) => item.candidateDigest === run.candidateDigest
        )
        const invalidReasons = [
          ...(candidate === undefined || !candidate.isIntact
            ? candidate === undefined
              ? [
                  {
                    code: 'loop_candidate_not_intact',
                    subject: run.candidateDigest,
                    evidenceIds: []
                  }
                ]
              : candidate.invalidReasons
            : []),
          ...loopArmBindingDrift(run).map((code) => ({
            code,
            subject: run.runId,
            evidenceIds: []
          })),
          ...(now > run.approvalExpiresAt
            ? [
                {
                  code: 'loop_candidate_approval_expired',
                  subject: run.candidateDigest,
                  evidenceIds: []
                }
              ]
            : [])
        ]
        return {
          ...run,
          isIntact: invalidReasons.length === 0,
          invalidReasons,
          isOver: overRunIds.has(run.runId),
          openFolders: invalidReasons.length === 0 ? (openFoldersByRun[run.runId] ?? []) : []
        }
      }),
    pairedRunCount: pairedRuns.length,
    comparisons: comparisons
      .toSorted((a, b) => b.derivedAt - a.derivedAt)
      .slice(0, RECOMMENDATIONS_SHOWN)
      .map((comparison) => {
        const run = pairedRuns.find((item) => item.runId === comparison.runId)
        const candidate =
          run === undefined
            ? undefined
            : policyCandidates.find((item) => item.candidateDigest === run.candidateDigest)
        const driftReasons =
          run === undefined
            ? []
            : loopArmBindingDrift(run).map((code) => ({
                code,
                subject: run.runId,
                evidenceIds: []
              }))
        const isIntact =
          run !== undefined &&
          candidate !== undefined &&
          candidate.isIntact &&
          !(now > run.approvalExpiresAt) &&
          driftReasons.length === 0
        return {
          ...comparison,
          isIntact,
          invalidReasons: isIntact
            ? []
            : driftReasons.length > 0
              ? driftReasons
              : [
                  {
                    code: 'loop_candidate_not_intact',
                    subject: comparison.candidateDigest,
                    evidenceIds: []
                  }
                ]
        }
      }),
    comparisonCount: comparisons.length,
    withdrawnScopes: [...withdrawnScopes],
    comparison: {
      ...comparison,
      groupCount: groups.length,
      groups: groups.slice(0, GROUPS_SHOWN).map(({ policies, ...group }) => ({
        ...group,
        scopeDigest: loopConditionsKey(group.conditions),
        choiceDigest: policyChoices.get(loopChoiceScope(group.conditions)) ?? null,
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
