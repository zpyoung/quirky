import type {
  AcceptanceSignal,
  CompleteObjective,
  HardConstraint,
  ImproveObjective
} from './adaptive-objective'
import {
  DEFAULT_CONFIRM_READINGS,
  OBJECTIVE_COMPARISON_ID,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics
} from './adaptive-objective'
import {
  JUDGED_WORKSPACE_CHANGED,
  type ObjectiveReading,
  type ProgressVerdict,
  type UnmetItem
} from './adaptive-observation'
import {
  canRetry,
  constraintEvidence,
  constraintsHold,
  latestIterationGroups,
  limitEvidence,
  metricReadings,
  needsObservation,
  objectiveReading,
  signalEvidence,
  type EvidenceGroup,
  type EvidenceStatus,
  type ScopeEvidence
} from './adaptive-evidence-groups'
import {
  comparisonResult,
  describeComparison,
  pendingComparison,
  preferredVerdict,
  type VersionComparison
} from './adaptive-version-comparison'
import type { ObservationReason } from './loop-decision-rules'
import { isNoProgress } from './loop-progress'
import { LOOP_NO_PROGRESS_ITERATIONS, type PauseReason } from './loop-types'

/** What the evidence says, before caps, approvals and pacing have their say. */
export type ObjectiveAssessment = {
  next:
    | {
        kind: 'observe'
        signals: string[]
        reason: ObservationReason
        compare?: VersionComparison
      }
    | { kind: 'accept' }
    | { kind: 'watch'; until: number }
    | { kind: 'unmeasurable' }
    | { kind: 'work' }
    /** A person has to act; `detail` is a code. */
    | { kind: 'pause'; reason: PauseReason; detail: string }
  detail: string
  progress: ProgressVerdict | null
  /** The last iterations all produced readings and none beat what came before. */
  stalled: boolean
  unmet: UnmetItem[]
  baseline: ObjectiveReading | null
  current: ObjectiveReading | null
  best: ObjectiveReading | null
}

/** How one workspace state compares with the ones before it. */
type GroupOutcome = { verdict: ProgressVerdict; advanced: boolean }

/** What the current state was read against, and whether it became the preferred version. */
type ImproveStanding = { reference: ObjectiveReading | null; advanced: boolean }

const FLOAT_TOLERANCE = 1e-9

export function unmetItem(
  kind: UnmetItem['kind'],
  id: string,
  evidence: { status: UnmetItem['status'] | 'passed'; detail?: string }
): UnmetItem[] {
  return evidence.status === 'passed'
    ? []
    : [
        {
          kind,
          id,
          status: evidence.status,
          ...(evidence.detail === undefined ? {} : { detail: evidence.detail })
        }
      ]
}

export function unmetConstraints(group: EvidenceGroup, constraints: readonly HardConstraint[]) {
  return constraints.flatMap((constraint) =>
    unmetItem('constraint', constraint.id, constraintEvidence(group, constraint))
  )
}

export function describeUnmet(unmet: readonly UnmetItem[]): string {
  return unmet
    .map(({ id, status, detail }) => `${id} ${status}${detail ? ` (${detail})` : ''}`)
    .join('; ')
}

type SignalEvidence = { status: EvidenceStatus; detail?: string }

/**
 * Why evidence without a failure settles nothing: it could not be measured, or only an evaluator is
 * missing and another iteration gives it something to judge.
 */
function evidenceGap(evidence: readonly SignalEvidence[]): 'unreadable' | 'unjudged' | null {
  const missing = evidence.filter(({ status }) => status === 'unavailable')
  if (missing.length === 0 || evidence.some(({ status }) => status === 'failed')) {
    return null
  }
  return missing.every(({ detail }) => detail === JUDGED_WORKSPACE_CHANGED)
    ? 'unjudged'
    : 'unreadable'
}

/**
 * Reads the last iterations' outcomes: did all of them fail to advance, or fail to be readable?
 * Iterations nobody measured, such as ones an `on-claim` signal still waits for, stall like a
 * Standard loop's: only when they changed nothing.
 */
function recentRun(
  evidence: ScopeEvidence,
  outcomes: ReadonlyMap<EvidenceGroup, GroupOutcome>,
  evidenceIn: (group: EvidenceGroup) => SignalEvidence[]
): { stalled: boolean; unreadable: boolean } {
  const recent = latestIterationGroups(evidence, LOOP_NO_PROGRESS_ITERATIONS).map((group) => ({
    outcome: group ? outcomes.get(group) : undefined,
    gap: group && evidenceGap(evidenceIn(group))
  }))
  const full = recent.length === LOOP_NO_PROGRESS_ITERATIONS
  return {
    stalled:
      (full && recent.every(({ outcome, gap }) => outcome?.advanced === false && gap === null)) ||
      (recent.every(({ outcome }) => outcome === undefined) &&
        isNoProgress(evidence.settled, null)),
    unreadable: full && recent.every(({ gap }) => gap === 'unreadable')
  }
}

function completeOutcomes(
  groups: readonly EvidenceGroup[],
  required: readonly AcceptanceSignal[]
): Map<EvidenceGroup, GroupOutcome> {
  const outcomes = new Map<EvidenceGroup, GroupOutcome>()
  let previous: Set<string> | null = null
  let most = -1
  for (const group of groups) {
    const statuses = required.map(({ id }) => ({ id, status: signalEvidence(group, id).status }))
    if (statuses.every(({ status }) => status === 'unobserved')) {
      continue
    }
    const passing = new Set(statuses.filter((s) => s.status === 'passed').map((s) => s.id))
    const unavailable = statuses.some(({ status }) => status === 'unavailable')
    const before: Set<string> = previous ?? new Set()
    const change = passing.size - before.size
    const verdict: ProgressVerdict =
      previous === null || (change <= 0 && unavailable)
        ? 'unknown'
        : change > 0
          ? 'progress'
          : change < 0
            ? 'regression'
            : 'no-material-change'
    outcomes.set(group, { verdict, advanced: passing.size > most })
    previous = passing
    most = Math.max(most, passing.size)
  }
  return outcomes
}

/** Requirement ids whose mapped signals do not all pass, with why. */
function unmetRequirements(objective: CompleteObjective, unmetSignals: UnmetItem[]): UnmetItem[] {
  return (objective.requirements?.required ?? []).flatMap(({ id }) => {
    const missing = objective.signals
      .filter((signal) => signal.required && signal.requirementIds?.includes(id))
      .flatMap((signal) => unmetSignals.filter((item) => item.id === signal.id))
    const worst = missing.find((item) => item.status === 'failed') ?? missing[0]
    return worst ? unmetItem('requirement', id, worst) : []
  })
}

export function assessComplete(
  objective: CompleteObjective,
  constraints: readonly HardConstraint[],
  evidence: ScopeEvidence
): ObjectiveAssessment {
  const { current, settled } = evidence
  const required = objective.signals.filter((signal) => signal.required)
  const claimed = settled.at(-1)?.markers.some((marker) => marker.kind === 'done') ?? false
  const waitsForClaim = (signal: AcceptanceSignal): boolean =>
    signal.runWhen === 'on-claim' && !claimed
  const unmetSignals = required.flatMap((signal) => {
    const found = signalEvidence(current, signal.id)
    const unclaimed = found.status === 'unobserved' && waitsForClaim(signal)
    return unmetItem('signal', signal.id, unclaimed ? { status: 'unclaimed' } : found)
  })
  const unmet = [
    ...unmetRequirements(objective, unmetSignals),
    ...unmetSignals,
    ...unmetConstraints(current, constraints)
  ]
  const outcomes = completeOutcomes(evidence.groups, required)
  const { stalled, unreadable } = recentRun(evidence, outcomes, (group) => [
    ...required.map(({ id }) => signalEvidence(group, id)),
    ...constraints.map((constraint) => constraintEvidence(group, constraint))
  ])
  const passing = required.length - unmetSignals.length
  const summary = `${passing} of ${required.length} required signals pass`
  const pending = [
    ...objective.signals.filter((signal) => !waitsForClaim(signal)),
    ...constraints
  ].flatMap(({ id }) => (needsObservation(evidence, id) ? [id] : []))
  return {
    // a pass from before any work proves the signal is weak, not that the goal was met
    next:
      settled.length === 0
        ? { kind: 'work' }
        : pending.length > 0
          ? { kind: 'observe', signals: pending, reason: 'verify' }
          : unmet.length === 0
            ? { kind: 'accept' }
            : unreadable
              ? { kind: 'unmeasurable' }
              : { kind: 'work' },
    detail: unmet.length === 0 ? summary : `${summary}; missing ${describeUnmet(unmet)}`,
    progress: outcomes.get(current)?.verdict ?? null,
    stalled,
    unmet,
    baseline: null,
    current: null,
    best: null
  }
}

/** Every reading must agree, so one lucky sample in a noisy set is not a gain. */
export function compareReadings(
  objective: ImproveObjective,
  readings: readonly number[],
  reference: number
): ProgressVerdict {
  if (readings.length === 0) {
    return 'unknown'
  }
  const sign = objective.direction === 'increase' ? 1 : -1
  const least = objective.minimumChange * (1 - FLOAT_TOLERANCE)
  const gains = readings.map((reading) => (reading - reference) * sign)
  if (gains.every((gain) => gain >= least)) {
    return 'progress'
  }
  return gains.every((gain) => gain <= -least) ? 'regression' : 'no-material-change'
}

function meetsTarget(objective: ImproveObjective, readings: readonly number[]): boolean {
  const { target, direction } = objective
  return (
    target !== undefined &&
    readings.length > 0 &&
    readings.every((reading) => (direction === 'increase' ? reading >= target : reading <= target))
  )
}

export function assessImprove(
  objective: ImproveObjective,
  constraints: readonly HardConstraint[],
  evidence: ScopeEvidence
): ObjectiveAssessment & ImproveStanding {
  const { metric } = objective
  const { current, settled } = evidence
  const confirm = metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS
  const tradeoffs = tradeoffMetrics(objective)
  const unmetLimits = (group: EvidenceGroup): UnmetItem[] =>
    tradeoffs.flatMap((tradeoff) =>
      unmetItem('constraint', tradeoff.id, limitEvidence(group, tradeoff))
    )
  const isSound = (group: EvidenceGroup): boolean =>
    constraintsHold(group, constraints) && unmetLimits(group).length === 0
  const outcomes = new Map<EvidenceGroup, GroupOutcome>()
  let baseline: EvidenceGroup | null = null
  let best: EvidenceGroup | null = null
  // the metric is always read against `best`, so preferences can't add up to a worse reading
  let preferred: EvidenceGroup | null = null
  let rival: EvidenceGroup | null = null
  let reference: EvidenceGroup | null = null
  let worthConfirming = true
  for (const group of evidence.groups) {
    rival = null
    const readings = metricReadings(group)
    const confirmed = readings.length >= confirm
    const sound = isSound(group)
    // before any iteration a later reading is a fresher starting point, not a gain
    reference = baseline && group.iteration !== null ? (best ?? baseline) : null
    if (reference === null) {
      if (confirmed) {
        baseline = group
        best = sound ? group : null
        preferred = best
      }
      continue
    }
    const seen = compareReadings(
      objective,
      readings,
      objectiveReading(reference, metric.unit)?.value ?? Number.NaN
    )
    const measured = seen !== 'no-material-change' && !confirmed ? 'unknown' : seen
    const advanced = confirmed && sound && (best === null || measured === 'progress')
    if (
      objective.comparison &&
      sound &&
      !advanced &&
      measured === 'no-material-change' &&
      preferred?.input !== group.input
    ) {
      rival = preferred
    }
    const verdict = rival ? preferredVerdict(comparisonResult(group, rival)) : measured
    worthConfirming =
      seen !== 'no-material-change' || (best === null && sound) || meetsTarget(objective, readings)
    if (readings.length > 0 || group.observations.length > 0) {
      outcomes.set(group, {
        verdict,
        advanced: advanced || (rival !== null && verdict === 'progress')
      })
    }
    if (advanced) {
      best = group
    }
    if (advanced || (rival !== null && verdict === 'progress')) {
      preferred = group
    }
  }

  const readings = metricReadings(current)
  const confirmed = readings.length >= confirm
  // a tie on the goal's own number can still win on a trade-off, so it is confirmed too
  const metricPending =
    !confirmed &&
    (readings.length === 0 || worthConfirming || tradeoffs.length > 0) &&
    canRetry(evidence, OBJECTIVE_METRIC_ID)
  const guards = [...unmetConstraints(current, constraints), ...unmetLimits(current)]
  const alreadyFailed = guards.some(({ status }) => status === 'failed')
  const pendingTradeoffs = tradeoffs.filter(({ id, confirmReadings }) => {
    const needed = alreadyFailed ? 1 : (confirmReadings ?? DEFAULT_CONFIRM_READINGS)
    return metricReadings(current, id).length < needed && canRetry(evidence, id)
  })
  const pending = [
    ...(metricPending ? [OBJECTIVE_METRIC_ID] : []),
    ...pendingTradeoffs.map(({ id }) => id),
    ...constraints.flatMap(({ id }) => (needsObservation(evidence, id) ? [id] : []))
  ]
  const unit = metric.unit
  const baselineReading = objectiveReading(baseline, unit)
  const bestReading = objectiveReading(best, unit)
  const sound = isSound(current)
  const reached = confirmed && meetsTarget(objective, readings)
  const metricEvidence = signalEvidence(current, OBJECTIVE_METRIC_ID)
  const unmet = [
    ...(objective.target === undefined || reached
      ? []
      : unmetItem('target', OBJECTIVE_METRIC_ID, {
          status: metricEvidence.status,
          detail: `target ${objective.target} ${unit}${metricEvidence.detail ? `, last ${metricEvidence.detail}` : ''}`
        })),
    ...guards
  ]
  const { stalled, unreadable } = recentRun(evidence, outcomes, (group) => [
    ...(outcomes.get(group)?.verdict === 'unknown' ? [{ status: 'unavailable' as const }] : []),
    ...constraints.map((constraint) => constraintEvidence(group, constraint))
  ])
  const compare = pendingComparison(evidence, rival, baseline)
  const describe = (name: string, reading: ObjectiveReading | null): string =>
    reading ? `${name} ${reading.value} ${unit}` : `${name} unknown`
  return {
    next:
      pending.length > 0
        ? {
            kind: 'observe',
            signals: pending,
            reason: baseline === null ? 'baseline' : readings.length > 0 ? 'confirm' : 'verify'
          }
        : baseline === null
          ? { kind: 'unmeasurable' }
          : reached && sound && settled.length > 0
            ? { kind: 'accept' }
            : compare
              ? { kind: 'observe', signals: [OBJECTIVE_COMPARISON_ID], reason: 'compare', compare }
              : unreadable
                ? { kind: 'unmeasurable' }
                : { kind: 'work' },
    detail: [
      describe('baseline', baselineReading),
      describe('best verified', bestReading),
      ...describeComparison(current, rival),
      // with a target, the unmet target below already says why
      ...(objective.target === undefined && metricEvidence.status === 'unavailable'
        ? [`could not measure (${metricEvidence.detail ?? 'workspace unknown'})`]
        : []),
      ...(unmet.length === 0 ? [] : [`missing ${describeUnmet(unmet)}`])
    ].join('; '),
    progress: outcomes.get(current)?.verdict ?? null,
    stalled,
    unmet,
    baseline: baselineReading,
    current: objectiveReading(current, unit),
    best: bestReading,
    reference: objectiveReading(reference, unit),
    advanced: outcomes.get(current)?.advanced ?? false
  }
}
