// Similar attempts and verified recoveries (FAB-73): bounded, deterministic retrieval over the
// same scoped summaries as the history contract. A recovery is labeled verified only when an
// intervention follows the failure and an equivalent check then passes on the resulting work,
// independently of the failing step; a model or producer change in between makes it confounded,
// never verified. Rankings explain themselves and break ties by attempt reference.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent
} from '../packages/plugin-sdk/trajectory'
import { publicName, refKey, scopedAttemptSummaries } from './trajectory-history'
import {
  TRAJECTORY_HISTORY_VERSION,
  type TrajectoryAttemptRef,
  type TrajectoryAttemptSummary,
  type TrajectoryHistoryCoverage,
  type TrajectoryHistoryScope,
  type TrajectorySpendGroup,
  type TrajectoryUnavailableReason
} from './trajectory-history-contract'

export const TRAJECTORY_SIMILARITY_VERSION = 1

export type TrajectoryRecoveryVerdict =
  | 'verified'
  | 'confounded'
  | 'failed-intervention'
  | 'unverified'
  | 'no-intervention'

export type TrajectoryAttemptFailure = {
  kind: 'tool' | 'check'
  name: Known<string>
  events: string[]
  stepIndex: number
}

export type TrajectoryCheckOutcome = {
  name: Known<string>
  status: string
  events: string[]
  stepIndex: number
}

export type TrajectoryRecoveryAnalysis = {
  ref: TrajectoryAttemptRef
  verdict: TrajectoryRecoveryVerdict | null
  failures: TrajectoryAttemptFailure[]
  failureTools: string[]
  interventions: string[]
  checks: TrajectoryCheckOutcome[]
  missingChecks: string[]
  elapsedSpend: TrajectorySpendGroup[]
}

export type TrajectorySimilarQuery = {
  failureTool?: string
  component?: string
  objectiveRevision?: string
  excludeRefs?: TrajectoryAttemptRef[]
  excludeSessions?: string[]
  requireVerified?: boolean
  limit?: number
  signal?: AbortSignal
}

export type TrajectorySimilarMatch = {
  ref: TrajectoryAttemptRef
  score: number
  explanations: string[]
  mismatches: string[]
  recovery: TrajectoryRecoveryVerdict | null
  failureTools: string[]
  spend: TrajectorySpendGroup[]
}

export type TrajectorySimilarResult = {
  version: typeof TRAJECTORY_HISTORY_VERSION
  scope: TrajectoryHistoryScope
  matches: TrajectorySimilarMatch[]
  searchedAttempts: number
  eligibleAttempts: number
  dedupedAttempts: number
  insufficientEvidence: boolean
  coverage: TrajectoryHistoryCoverage
}

export type TrajectorySimilarAnswer =
  | { status: 'ok'; value: TrajectorySimilarResult }
  | { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string }

const tokenPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const componentPattern = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/

function orderedEvents(
  summary: TrajectoryAttemptSummary,
  eventsById: ReadonlyMap<string, TrajectoryEvent>
): TrajectoryEvent[] {
  const seen = new Set<string>()
  const ordered: TrajectoryEvent[] = []
  for (const step of summary.steps) {
    for (const id of step.events) {
      const event = eventsById.get(id)
      if (event && !seen.has(id)) {
        seen.add(id)
        ordered.push(event)
      }
    }
  }
  return ordered
}

function publicModelId(event: TrajectoryEvent): string | null {
  if (event.type !== 'usage' || isTrajectoryUnknown(event.model)) {
    return null
  }
  const provider = publicName(event.model.provider)
  const id = publicName(event.model.id)
  return isTrajectoryUnknown(provider) || isTrajectoryUnknown(id) ? null : `${provider}/${id}`
}

function componentsOf(events: readonly TrajectoryEvent[]): Set<string> {
  const components = new Set<string>()
  for (const event of events) {
    if (event.type === 'edit' && !isTrajectoryUnknown(event.file)) {
      components.add(event.file)
    }
  }
  return components
}

function modelsBetween(events: readonly TrajectoryEvent[], from: number, to: number): Set<string> {
  const models = new Set<string>()
  for (const event of events.slice(from, to + 1)) {
    const model = publicModelId(event)
    if (model) {
      models.add(model)
    }
  }
  return models
}

/**
 * One attempt's failure → intervention → equivalent-check chain, over its first failure.
 * Verification must be fresh (after the intervention), equivalent (the failed check again, or a
 * passing check with evidence when the failure was a tool) and independent (observed, never
 * inferred). A model or producer change in between confounds it instead of verifying it.
 */
export function analyzeAttemptRecovery(
  summary: TrajectoryAttemptSummary,
  eventsById: ReadonlyMap<string, TrajectoryEvent>
): TrajectoryRecoveryAnalysis {
  const events = orderedEvents(summary, eventsById)
  const failures: TrajectoryAttemptFailure[] = []
  const checks: TrajectoryCheckOutcome[] = []
  const interventions: string[] = []
  let firstFailureAt = -1
  events.forEach((event, index) => {
    if (event.type === 'tool' && event.phase === 'ended' && event.outcome === 'failure') {
      if (firstFailureAt === -1) {
        firstFailureAt = index
      }
      failures.push({
        kind: 'tool',
        name: publicName(event.name),
        events: [event.id],
        stepIndex: index
      })
    }
    if (event.type === 'check') {
      checks.push({
        name: publicName(event.check),
        status: event.status,
        events: [event.id],
        stepIndex: index
      })
      if (event.status === 'failed') {
        if (firstFailureAt === -1) {
          firstFailureAt = index
        }
        failures.push({
          kind: 'check',
          name: publicName(event.check),
          events: [event.id],
          stepIndex: index
        })
      }
    }
    if (index > firstFailureAt && (event.type === 'edit' || event.type === 'intervention')) {
      interventions.push(event.id)
    }
  })
  const failureTools = [
    ...new Set(
      failures.flatMap((failure) =>
        failure.kind === 'tool' && !isTrajectoryUnknown(failure.name) ? [failure.name] : []
      )
    )
  ].sort()
  const missingChecks = [
    ...new Set(
      checks
        .filter((check) => check.status === 'failed')
        .filter(
          (check) =>
            !checks.some(
              (later) =>
                later.stepIndex > check.stepIndex &&
                later.status === 'passed' &&
                later.name === check.name
            )
        )
        .flatMap((check) => (!isTrajectoryUnknown(check.name) ? [check.name] : []))
    )
  ].sort()
  if (firstFailureAt === -1) {
    return {
      ref: summary.ref,
      verdict: null,
      failures,
      failureTools,
      interventions,
      checks,
      missingChecks,
      elapsedSpend: summary.spend
    }
  }
  const interventionAfter = events.findIndex(
    (event, index) =>
      index > firstFailureAt && (event.type === 'edit' || event.type === 'intervention')
  )
  const failedCheck = failures.find((failure) => failure.kind === 'check')
  const equivalentPass = checks.find((check) => {
    if (check.status !== 'passed') {
      return false
    }
    if (interventionAfter === -1 || check.stepIndex <= interventionAfter) {
      return false
    }
    const event = events[check.stepIndex]
    if (!event || event.provenance.basis === 'inferred') {
      return false
    }
    if (failedCheck) {
      return check.name === failedCheck.name
    }
    return event.type === 'check' && event.evidence.length > 0
  })
  let verdict: TrajectoryRecoveryVerdict
  if (interventionAfter === -1) {
    verdict = 'no-intervention'
  } else if (equivalentPass) {
    const models = modelsBetween(events, firstFailureAt, equivalentPass.stepIndex)
    const producers = new Set(
      events
        .slice(firstFailureAt, equivalentPass.stepIndex + 1)
        .map((event) =>
          isTrajectoryUnknown(event.provenance.producerVersion)
            ? ''
            : event.provenance.producerVersion
        )
        .filter((value) => value !== '')
    )
    verdict = models.size > 1 || producers.size > 1 ? 'confounded' : 'verified'
  } else if (
    checks.some((check) => check.stepIndex > interventionAfter && check.status === 'failed')
  ) {
    verdict = 'failed-intervention'
  } else {
    verdict = 'unverified'
  }
  return {
    ref: summary.ref,
    verdict,
    failures,
    failureTools,
    interventions,
    checks,
    missingChecks,
    elapsedSpend: summary.spend
  }
}

function unavailable(reason: TrajectoryUnavailableReason, detail: string): TrajectorySimilarAnswer {
  return { status: 'unavailable', reason, detail }
}

function readQuery(value: TrajectorySimilarQuery):
  | {
      query: Required<Pick<TrajectorySimilarQuery, 'excludeRefs' | 'excludeSessions'>> &
        TrajectorySimilarQuery
    }
  | TrajectorySimilarAnswer {
  const failureTool = value.failureTool
  if (
    failureTool !== undefined &&
    (typeof failureTool !== 'string' || !tokenPattern.test(failureTool))
  ) {
    return unavailable('invalid_filter', 'A failure tool filter is one public tool name.')
  }
  if (
    value.component !== undefined &&
    (typeof value.component !== 'string' || !componentPattern.test(value.component))
  ) {
    return unavailable('invalid_filter', 'A component filter is one opaque token.')
  }
  if (
    value.objectiveRevision !== undefined &&
    (typeof value.objectiveRevision !== 'string' || !componentPattern.test(value.objectiveRevision))
  ) {
    return unavailable('invalid_filter', 'An objective revision filter is one opaque token.')
  }
  return {
    query: {
      ...value,
      excludeRefs: value.excludeRefs ?? [],
      excludeSessions: value.excludeSessions ?? []
    }
  }
}

/**
 * Bounded retrieval with deterministic ranking: structured filters first, then scored
 * explanations. The current attempt, excluded sessions and deduped restarts never rank; a
 * verified recovery outranks a superficial retry, and a failed intervention stays visible as a
 * contradictory case instead of being hidden. Insufficient evidence is an empty, labeled answer.
 */
export function findSimilarAttempts(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope,
  value: TrajectorySimilarQuery
): TrajectorySimilarAnswer {
  const read = readQuery(value)
  if ('status' in read) {
    return read
  }
  const { query } = read
  if (query.signal?.aborted) {
    return unavailable('cancelled', 'The caller cancelled this query.')
  }
  const { summaries, eventsById, coverage } = scopedAttemptSummaries(events, scope)
  const excluded = new Set(query.excludeRefs.map((ref) => refKey(ref)))
  const excludedSessions = new Set(query.excludeSessions)
  const eligible = summaries.filter(
    (summary) =>
      !excluded.has(refKey(summary.ref)) &&
      !summary.sessions.some((session) => excludedSessions.has(session))
  )
  type Scored = { match: TrajectorySimilarMatch; signature: string; startedAt: string }
  const scored: Scored[] = []
  for (const summary of eligible) {
    if (query.signal?.aborted) {
      return unavailable('cancelled', 'The caller cancelled this query.')
    }
    const analysis = analyzeAttemptRecovery(summary, eventsById)
    const ordered = orderedEvents(summary, eventsById)
    const components = componentsOf(ordered)
    const explanations: string[] = []
    const mismatches: string[] = []
    let score = 0
    if (query.failureTool) {
      if (analysis.failureTools.includes(query.failureTool)) {
        score += 40
        explanations.push('same failing tool')
      } else if (
        summary.steps.some((step) => step.type === 'tool' && step.name === query.failureTool)
      ) {
        score += 10
        explanations.push('used the same tool without that failure')
      } else {
        mismatches.push('different tool')
      }
    }
    if (analysis.verdict === 'verified') {
      score += 35
      explanations.push('independently verified recovery')
    } else if (
      analysis.verdict === 'failed-intervention' &&
      query.failureTool &&
      analysis.failureTools.includes(query.failureTool)
    ) {
      score -= 20
      explanations.push('same approach failed here')
    } else if (analysis.verdict === 'confounded') {
      score += 5
      explanations.push('recovery confounded by a model or producer change')
    }
    if (query.component) {
      if (components.has(query.component)) {
        score += 15
        explanations.push('same affected component')
      } else {
        mismatches.push('different component')
      }
    }
    if (query.objectiveRevision) {
      if (summary.objectiveRevision === query.objectiveRevision) {
        score += 10
        explanations.push('same objective revision')
      } else {
        mismatches.push('different objective revision')
      }
    }
    const models = new Set(
      ordered.flatMap((event) => {
        const model = publicModelId(event)
        return model ? [model] : []
      })
    )
    if (models.size > 0) {
      score += 5
      explanations.push('comparable model')
    }
    if (query.requireVerified && analysis.verdict !== 'verified') {
      continue
    }
    if (
      query.failureTool &&
      query.requireVerified &&
      !analysis.failureTools.includes(query.failureTool)
    ) {
      continue
    }
    if (score <= 0) {
      continue
    }
    const signature = JSON.stringify([
      analysis.failureTools,
      [...components].sort(),
      summary.steps.slice(0, 3).map((step) => step.key)
    ])
    scored.push({
      match: {
        ref: summary.ref,
        score,
        explanations,
        mismatches,
        recovery: analysis.verdict,
        failureTools: analysis.failureTools,
        spend: analysis.elapsedSpend
      },
      signature,
      startedAt: typeof summary.startedAt === 'string' ? summary.startedAt : ''
    })
  }
  const bySignature = new Map<string, Scored[]>()
  for (const entry of scored) {
    const group = bySignature.get(entry.signature) ?? []
    group.push(entry)
    bySignature.set(entry.signature, group)
  }
  const winners: Scored[] = []
  let dedupedAttempts = 0
  for (const group of bySignature.values()) {
    group.sort(
      (left, right) =>
        right.match.score - left.match.score ||
        left.startedAt.localeCompare(right.startedAt) ||
        refKey(left.match.ref).localeCompare(refKey(right.match.ref))
    )
    const winner = group[0]
    if (winner) {
      winners.push(winner)
      dedupedAttempts += group.length - 1
    }
  }
  winners.sort(
    (left, right) =>
      right.match.score - left.match.score ||
      refKey(left.match.ref).localeCompare(refKey(right.match.ref))
  )
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 10) || 10, 1), 50)
  const matches = winners.slice(0, limit).map((entry) => entry.match)
  return {
    status: 'ok',
    value: {
      version: TRAJECTORY_HISTORY_VERSION,
      scope,
      matches,
      searchedAttempts: summaries.length,
      eligibleAttempts: eligible.length,
      dedupedAttempts,
      insufficientEvidence: query.requireVerified === true && matches.length === 0,
      coverage
    }
  }
}
