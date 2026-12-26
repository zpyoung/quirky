import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent,
  type TrajectoryModel
} from '@quirky/plugin-sdk/trajectory'
import { canonicalDigest } from '../evidence/canonical-digest'
import { tokenSchema, type ConfigurationRef } from '../evidence/evidence-records'
import {
  analysisSnapshotSchema,
  type AnalysisSnapshot,
  type PatternRef,
  type PatternSignal,
  type RunObservation
} from './run-observation'

/** The same check failed twice; two failures then a pass is the benign countercase, not support. */
export const TRACE_REPEATED_FAILURE: PatternRef = { id: 'trace-repeated-check-failure', version: 1 }
/** Check A failed, then B failed, then A failed again: concentrated rework, not one unlucky check. */
export const TRACE_ALTERNATING_FAILURES: PatternRef = {
  id: 'trace-alternating-check-failures',
  version: 1
}

export const TRACE_PATTERNS = [TRACE_REPEATED_FAILURE, TRACE_ALTERNATING_FAILURES] as const

/** One run's sanitized trace events plus the host facts a trace cannot prove itself. */
export type TraceRunInput = {
  events: readonly TrajectoryEvent[]
  cohort: { taskClass: string | null; risk: string | null }
  /** Maintainer-recorded grouping only; absent stays null and counts as one family. */
  familyId?: string | null
  component?: string | null
  complexity?: string | null
  toolVersion?: string | null
  harnessRevision?: string | null
  inputRevision?: ConfigurationRef | null
  partition?: 'development' | 'validation' | 'holdout' | 'live'
}

export type TraceObservationGaps = {
  foreignEvents: number
  afterAsOfEvents: number
  undatedEvents: number
  inferredChecks: number
  withheldAttempts: number
  droppedAttempts: number
  ambiguousModels: number
}

export type TraceObservationsResult = {
  snapshot: AnalysisSnapshot
  gaps: TraceObservationGaps
}

const SOURCE_ID = 'pi-bolt.traces'

type Timed = { event: TrajectoryEvent; at: number }
type CostTotal = { micros: number | null; quality: RunObservation['cost']['quality'] }

function tokenOrNull(value: string | null | undefined): string | null {
  return value !== null && value !== undefined && tokenSchema.safeParse(value).success
    ? value
    : null
}

function observedAtOf(event: TrajectoryEvent): number | null {
  if (isTrajectoryUnknown(event.observedAt)) {
    return null
  }
  const parsed = Date.parse(event.observedAt)
  return Number.isFinite(parsed) ? parsed : null
}

function modelIdOf(value: Known<TrajectoryModel>): string | null {
  return isTrajectoryUnknown(value) ? null : tokenOrNull(value.id)
}

function tokenOrDigest(kind: string, value: string): string {
  return tokenSchema.safeParse(value).success
    ? value
    : `${kind}_${canonicalDigest(kind, value).slice(0, 40)}`
}

function byTime(left: Timed, right: Timed): number {
  return (
    left.at - right.at ||
    (left.event.id < right.event.id ? -1 : left.event.id > right.event.id ? 1 : 0)
  )
}

function keptDeliveries(events: readonly TrajectoryEvent[]): TrajectoryEvent[] {
  const kept = new Map<string, TrajectoryEvent>()
  for (const event of events) {
    const held = kept.get(event.id)
    if (held === undefined || event.revision >= held.revision) {
      kept.set(event.id, event)
    }
  }
  return [...kept.values()]
}

function costTotals(timed: readonly Timed[]): {
  total: CostTotal
  after: (at: number) => CostTotal
} {
  let micros = 0
  let knownCount = 0
  let unknownCount = 0
  let currency: string | null = null
  let mixedCurrency = false
  let sawReported = false
  let sawEstimated = false
  let sawPartial = false
  const read = (entry: Timed): void => {
    const { event } = entry
    if (event.type !== 'usage') {
      return
    }
    if (isTrajectoryUnknown(event.cost)) {
      unknownCount += 1
      return
    }
    const amount = Number(event.cost.micros)
    if (!Number.isSafeInteger(amount) || amount < 0) {
      unknownCount += 1
      return
    }
    if (currency === null) {
      currency = event.cost.currency
    } else if (currency !== event.cost.currency) {
      mixedCurrency = true
    }
    micros += amount
    knownCount += 1
    if (event.cost.quality === 'reported') {
      sawReported = true
    } else if (event.cost.quality === 'estimated') {
      sawEstimated = true
    } else {
      sawPartial = true
    }
  }
  for (const entry of timed) {
    read(entry)
  }
  const finish = (sum: number, count: number, unknown: number): CostTotal => {
    if (mixedCurrency || count === 0) {
      return { micros: null, quality: 'unavailable' }
    }
    if (unknown > 0 || sawPartial) {
      return { micros: sum, quality: 'partial' }
    }
    if (sawEstimated) {
      return { micros: sum, quality: 'estimated' }
    }
    return { micros: sum, quality: sawReported ? 'reported' : 'unavailable' }
  }
  const total = finish(micros, knownCount, unknownCount)
  return {
    total,
    after: (at) => {
      const later = timed.filter((entry) => entry.at > at)
      const sub = costTotals(later)
      return sub.total.quality === 'unavailable' && sub.total.micros === null
        ? { micros: null, quality: 'unavailable' }
        : sub.total
    }
  }
}

function responseAfter(
  timed: readonly Timed[],
  launches: readonly Timed[],
  scopeAttempt: string,
  run: string,
  at: number,
  retryCheck: string | null
): string | null {
  for (const entry of timed) {
    if (entry.at <= at) {
      continue
    }
    const { event } = entry
    if (
      event.type === 'compaction' &&
      !isTrajectoryUnknown(event.outcome) &&
      event.outcome === 'success'
    ) {
      return 'context-reset'
    }
    if (event.type === 'intervention' && event.action === 'steer') {
      return 'steered'
    }
    if (event.type === 'check') {
      return retryCheck !== null && event.check === retryCheck ? 'retry' : 'different-check'
    }
    if (event.type === 'settlement' && (event.target === 'attempt' || event.target === 'run')) {
      return null
    }
  }
  let token: string | null = null
  let earliest = Infinity
  for (const entry of launches) {
    const { event, at: launchAt } = entry
    if (event.type !== 'launch' || launchAt <= at || entry.event.scope.attempt === scopeAttempt) {
      continue
    }
    const { origin } = event
    if (
      (origin.kind === 'retry' || origin.kind === 'reset' || origin.kind === 'fork') &&
      origin.parent.run === run &&
      origin.parent.attempt === scopeAttempt &&
      launchAt < earliest
    ) {
      earliest = launchAt
      token = origin.kind
    }
  }
  return token
}

type Found = { at: number; retryCheck: string }

function repeatedFound(failures: readonly Timed[]): Found | null {
  const byCheck = new Map<string, Timed[]>()
  for (const failure of failures) {
    if (failure.event.type !== 'check') {
      continue
    }
    const held = byCheck.get(failure.event.check) ?? []
    held.push(failure)
    byCheck.set(failure.event.check, held)
  }
  let found: Found | null = null
  for (const [check, list] of byCheck) {
    const second = list[1]
    if (second && (found === null || second.at < found.at)) {
      found = { at: second.at, retryCheck: check }
    }
  }
  return found
}

function alternatingFound(failures: readonly Timed[]): Found | null {
  const sequence = failures.filter((entry) => entry.event.type === 'check')
  for (let k = 2; k < sequence.length; k += 1) {
    const kth = sequence[k]
    if (!kth || kth.event.type !== 'check') {
      continue
    }
    const kthCheck = kth.event.check
    for (let j = 1; j < k; j += 1) {
      const middle = sequence[j]
      if (!middle || middle.event.type !== 'check' || middle.event.check === kthCheck) {
        continue
      }
      const earlier = sequence
        .slice(0, j)
        .some((entry) => entry.event.type === 'check' && entry.event.check === kthCheck)
      if (earlier) {
        return { at: kth.at, retryCheck: kthCheck }
      }
    }
  }
  return null
}

function signalOf(
  pattern: PatternRef,
  found: Found | null,
  isAbsent: boolean,
  timed: readonly Timed[],
  launches: readonly Timed[],
  scopeAttempt: string,
  run: string,
  costs: ReturnType<typeof costTotals>,
  attemptEnd: number
): PatternSignal {
  if (found === null) {
    return {
      pattern,
      presence: isAbsent ? 'absent' : 'unknown',
      actionableAt: null,
      costAfterMicros: null,
      timeAfterMs: null,
      intervention: null
    }
  }
  return {
    pattern,
    presence: 'present',
    actionableAt: found.at,
    costAfterMicros: costs.after(found.at).micros,
    timeAfterMs: Math.max(0, attemptEnd - found.at),
    intervention: responseAfter(timed, launches, scopeAttempt, run, found.at, found.retryCheck)
  }
}

export type TraceObservationOptions = {
  projectKey: string
  asOf: number
  /** Run IDs a trace may never surface, such as holdouts held elsewhere. They are counted, not named. */
  withheldRuns?: ReadonlySet<string>
}

/**
 * The read-only trace source for the proposal workflow. Only host-observed check outcomes, usage
 * charges, compaction and user steering in the trace itself become signals; a gap makes a pattern
 * unknown, never absent, and a foreign project or withheld run never reaches the snapshot.
 */
export function traceObservations(
  runs: readonly TraceRunInput[],
  { projectKey, asOf, withheldRuns = new Set() }: TraceObservationOptions
): TraceObservationsResult {
  const gaps: TraceObservationGaps = {
    foreignEvents: 0,
    afterAsOfEvents: 0,
    undatedEvents: 0,
    inferredChecks: 0,
    withheldAttempts: 0,
    droppedAttempts: 0,
    ambiguousModels: 0
  }
  const observations: RunObservation[] = []
  for (const input of runs) {
    const inProject = input.events.filter((event) => {
      const ok = event.scope.project === projectKey
      if (!ok) {
        gaps.foreignEvents += 1
      }
      return ok
    })
    const runCounts = new Map<string, number>()
    for (const event of inProject) {
      runCounts.set(event.scope.run, (runCounts.get(event.scope.run) ?? 0) + 1)
    }
    const targetRun = [...runCounts.entries()].sort(
      (left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1)
    )[0]?.[0]
    if (targetRun === undefined) {
      gaps.droppedAttempts += 1
      continue
    }
    gaps.foreignEvents += inProject.filter((event) => event.scope.run !== targetRun).length
    const own = inProject.filter((event) => event.scope.run === targetRun)
    if (withheldRuns.has(targetRun)) {
      gaps.withheldAttempts += new Set(own.map((event) => event.scope.attempt)).size
      continue
    }
    const tainted = new Set<string>()
    const timed: Timed[] = []
    for (const event of keptDeliveries(own)) {
      const at = observedAtOf(event)
      if (event.coverage.status !== 'complete') {
        tainted.add(event.scope.attempt)
      }
      if (at === null) {
        gaps.undatedEvents += 1
        tainted.add(event.scope.attempt)
        continue
      }
      if (at > asOf) {
        gaps.afterAsOfEvents += 1
        tainted.add(event.scope.attempt)
        continue
      }
      if (event.type === 'check' && event.provenance.basis === 'inferred') {
        gaps.inferredChecks += 1
        tainted.add(event.scope.attempt)
        continue
      }
      timed.push({ event, at })
    }
    timed.sort(byTime)
    const launches = timed.filter((entry) => entry.event.type === 'launch')
    const attempts = new Map<string, Timed[]>()
    for (const entry of timed) {
      const held = attempts.get(entry.event.scope.attempt) ?? []
      held.push(entry)
      attempts.set(entry.event.scope.attempt, held)
    }
    const ordered = [...attempts.entries()].sort((left, right) => {
      const firstLeft = Math.min(...left[1].map((entry) => entry.at))
      const firstRight = Math.min(...right[1].map((entry) => entry.at))
      return firstLeft - firstRight || (left[0] < right[0] ? -1 : 1)
    })
    if (ordered.length === 0) {
      gaps.droppedAttempts += 1
      continue
    }
    ordered.forEach(([scopeAttempt, attemptTimed], index) => {
      const sorted = [...attemptTimed].sort(byTime)
      const startedAt = sorted[0]?.at ?? asOf
      const attemptEnd = Math.max(...sorted.map((entry) => entry.at))
      const checks = sorted.filter((entry) => entry.event.type === 'check')
      const failures = checks.filter(
        (entry) => entry.event.type === 'check' && entry.event.status === 'failed'
      )
      const lastCheck = checks.at(-1)
      const outcome =
        lastCheck?.event.type === 'check' && lastCheck.event.status === 'passed'
          ? { status: 'succeeded' as const, observedAt: lastCheck.at }
          : lastCheck?.event.type === 'check' && lastCheck.event.status === 'failed'
            ? { status: 'failed' as const, observedAt: lastCheck.at }
            : { status: 'unknown' as const, observedAt: null }
      const settlement = sorted.findLast(
        (entry) =>
          entry.event.type === 'settlement' &&
          (entry.event.target === 'attempt' || entry.event.target === 'run')
      )
      const endedAt =
        settlement?.at ?? (outcome.status === 'unknown' ? null : (outcome.observedAt ?? null))
      const costs = costTotals(sorted)
      const isComplete = !tainted.has(scopeAttempt) && checks.length > 0
      const signals = TRACE_PATTERNS.map((pattern) =>
        signalOf(
          pattern,
          pattern.id === TRACE_REPEATED_FAILURE.id
            ? repeatedFound(failures)
            : alternatingFound(failures),
          isComplete,
          sorted,
          launches,
          scopeAttempt,
          targetRun,
          costs,
          attemptEnd
        )
      )
      const models = new Set(
        sorted.flatMap((entry) => {
          if (entry.event.type !== 'launch' && entry.event.type !== 'usage') {
            return []
          }
          const id = modelIdOf(entry.event.model)
          return id === null ? [] : [id]
        })
      )
      if (models.size > 1) {
        gaps.ambiguousModels += 1
      }
      const observationDigest = canonicalDigest('trace-observation', [
        projectKey,
        targetRun,
        scopeAttempt,
        sorted.map((entry) => [entry.event.id, entry.event.revision])
      ])
      observations.push({
        observationId: `trace_observation_${observationDigest.slice(0, 40)}`,
        runId: tokenOrDigest('trace_run', `${projectKey}:${targetRun}:${scopeAttempt}`),
        taskId: tokenOrDigest('trace_task', `${projectKey}:${targetRun}`),
        familyId: tokenOrNull(input.familyId),
        attempt: index + 1,
        cohort: {
          projectKey,
          taskClass: tokenOrNull(input.cohort.taskClass),
          risk: tokenOrNull(input.cohort.risk)
        },
        inputRevision: input.inputRevision ?? null,
        component: tokenOrNull(input.component),
        complexity: tokenOrNull(input.complexity),
        model: models.size === 1 ? ([...models][0] ?? null) : null,
        toolVersion: tokenOrNull(input.toolVersion),
        harnessRevision: tokenOrNull(input.harnessRevision),
        startedAt,
        endedAt,
        outcome,
        signals,
        cost: costs.total,
        durationMs: endedAt === null ? null : Math.max(0, endedAt - startedAt),
        humanMs: null,
        coverage: isComplete ? 'complete' : 'partial',
        evidence: {
          id: `trace_evidence_${canonicalDigest('trace-evidence', [projectKey, targetRun, scopeAttempt]).slice(0, 40)}`,
          digest: null,
          quality: isComplete ? 'reported' : 'partial',
          partition: input.partition ?? 'live',
          nature: 'measured',
          origin: 'independent',
          observedAt: endedAt ?? attemptEnd
        }
      })
    })
  }
  observations.sort(
    (left, right) =>
      left.startedAt - right.startedAt ||
      (left.observationId < right.observationId
        ? -1
        : left.observationId > right.observationId
          ? 1
          : 0)
  )
  const hasGaps = Object.values(gaps).some((count) => count > 0)
  const snapshot = analysisSnapshotSchema.parse({
    version: 1,
    asOf,
    observations,
    sources: [{ id: SOURCE_ID, coverage: runs.length > 0 && !hasGaps ? 'complete' : 'partial' }]
  })
  return { snapshot, gaps }
}
