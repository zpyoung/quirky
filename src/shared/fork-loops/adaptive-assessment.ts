import type {
  AcceptanceSignal,
  AdaptiveLoopConfig,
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
  PERSON_NEEDED_PREFIX,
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
import { knownProgress } from './loop-known-progress'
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
type GroupOutcome = {
  verdict: ProgressVerdict
  advanced: boolean
  /** The verdict as far as everything that decides it was read. */
  known: ProgressVerdict
  /** Better than the best before it, by less than the objective counts. */
  nudged: boolean
}
type GroupOutcomes = Map<EvidenceGroup, GroupOutcome>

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

function needsPerson({ detail }: SignalEvidence): boolean {
  return detail?.startsWith(PERSON_NEEDED_PREFIX) ?? false
}

/**
 * Why evidence without a failure settles nothing: it could not be measured, a judge is missing that
 * another iteration gives something to judge, or a person has to look.
 */
function evidenceGap(
  evidence: readonly SignalEvidence[]
): 'unreadable' | 'unjudged' | 'person-needed' | null {
  const missing = evidence.filter(({ status }) => status === 'unavailable')
  if (missing.length === 0 || evidence.some(({ status }) => status === 'failed')) {
    return null
  }
  if (missing.some(needsPerson)) {
    return 'person-needed'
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

/** Ranks each state on its required signals, and on the constraints a caller wants counted. */
function completeOutcomes(
  groups: readonly EvidenceGroup[],
  required: readonly AcceptanceSignal[],
  constraints: readonly HardConstraint[] = []
): GroupOutcomes {
  const outcomes: GroupOutcomes = new Map()
  let previous: Set<string> | null = null
  let most = -1
  for (const group of groups) {
    const statuses = required.map(({ id }) => ({ id, status: signalEvidence(group, id).status }))
    if (statuses.every(({ status }) => status === 'unobserved')) {
      continue
    }
    const unavailable = statuses.some(({ status }) => status === 'unavailable')
    const before: Set<string> = previous ?? new Set()
    const guards = unmetConstraints(group, constraints)
    const holds = ({ id }: HardConstraint): boolean => {
      const unmet = guards.find((guard) => guard.id === id)
      // an unread constraint counts as it last did, and as held until something shows otherwise
      return unmet ? unmet.status !== 'failed' && (previous === null || before.has(id)) : true
    }
    const passing = new Set([
      ...statuses.filter(({ status }) => status === 'passed').map(({ id }) => id),
      ...constraints.filter(holds).map(({ id }) => id)
    ])
    const change = passing.size - before.size
    const verdict: ProgressVerdict =
      previous === null || (change <= 0 && unavailable)
        ? 'unknown'
        : change > 0
          ? 'progress'
          : change < 0
            ? 'regression'
            : 'no-material-change'
    outcomes.set(group, {
      verdict,
      advanced: passing.size > most,
      known: unavailable
        ? 'unknown'
        : knownProgress('complete', previous === null ? 'no-material-change' : verdict, [
            ...statuses.flatMap(({ id, status }) => unmetItem('signal', id, { status })),
            ...guards
          ]),
      nudged: false
    })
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
  const evidenceIn = (group: EvidenceGroup): SignalEvidence[] => [
    ...required.map(({ id }) => signalEvidence(group, id)),
    ...constraints.map((constraint) => constraintEvidence(group, constraint))
  ]
  const { stalled, unreadable } = recentRun(evidence, outcomes, evidenceIn)
  // whoever resumed the loop has seen it, so the work gets another turn first
  const awaitsPerson =
    evidenceGap(evidenceIn(current)) === 'person-needed' &&
    (settled.at(-1)?.endedAt ?? 0) > evidence.attemptsSince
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
            : unreadable || awaitsPerson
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

/** Trade-offs whose limit a state misses, or was not read often enough to meet. */
function unmetLimits(group: EvidenceGroup, objective: ImproveObjective): UnmetItem[] {
  return tradeoffMetrics(objective).flatMap((tradeoff) =>
    unmetItem('constraint', tradeoff.id, limitEvidence(group, tradeoff))
  )
}

function unmetGuards(
  group: EvidenceGroup,
  objective: ImproveObjective,
  constraints: readonly HardConstraint[]
): UnmetItem[] {
  return [...unmetConstraints(group, constraints), ...unmetLimits(group, objective)]
}

function isSound(
  group: EvidenceGroup,
  objective: ImproveObjective,
  constraints: readonly HardConstraint[]
): boolean {
  return constraintsHold(group, constraints) && unmetLimits(group, objective).length === 0
}

/** Ranks each state against the best before it, the first confirmed one being the baseline. */
function improveOutcomes(
  objective: ImproveObjective,
  constraints: readonly HardConstraint[],
  groups: readonly EvidenceGroup[]
): {
  outcomes: GroupOutcomes
  baseline: EvidenceGroup | null
  best: EvidenceGroup | null
  /** What the last state was compared with, when its metric could not tell them apart. */
  rival: EvidenceGroup | null
  /** The best before the last state, or the baseline while there is none. */
  reference: EvidenceGroup | null
  worthConfirming: boolean
} {
  const { metric } = objective
  const confirm = metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS
  const valueOf = (group: EvidenceGroup): number =>
    objectiveReading(group, metric.unit)?.value ?? Number.NaN
  const outcomes: GroupOutcomes = new Map()
  let baseline: EvidenceGroup | null = null
  let best: EvidenceGroup | null = null
  // the metric is always read against `best`, so preferences can't add up to a worse reading
  let preferred: EvidenceGroup | null = null
  let rival: EvidenceGroup | null = null
  let reference: EvidenceGroup | null = null
  let worthConfirming = true
  for (const group of groups) {
    rival = null
    const readings = metricReadings(group)
    const confirmed = readings.length >= confirm
    const sound = isSound(group, objective, constraints)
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
    const seen = compareReadings(objective, readings, valueOf(reference))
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
      const gain =
        (valueOf(group) - valueOf(reference)) * (objective.direction === 'increase' ? 1 : -1)
      outcomes.set(group, {
        verdict,
        advanced: advanced || (rival !== null && verdict === 'progress'),
        known: knownProgress('improve', verdict, unmetGuards(group, objective, constraints)),
        nudged: verdict === 'no-material-change' && gain > 0
      })
    }
    if (advanced) {
      best = group
    }
    if (advanced || (rival !== null && verdict === 'progress')) {
      preferred = group
    }
  }
  return { outcomes, baseline, best, rival, reference, worthConfirming }
}

/** How each measured state compares with the ones before it, by the objective's own rules. */
export function groupOutcomes(
  { objective, constraints = [] }: AdaptiveLoopConfig,
  { groups }: ScopeEvidence
): ReadonlyMap<EvidenceGroup, GroupOutcome> {
  switch (objective.kind) {
    case 'complete':
      return completeOutcomes(
        groups,
        objective.signals.filter((signal) => signal.required),
        constraints
      )
    case 'improve':
      return improveOutcomes(objective, constraints, groups).outcomes
    case 'maintain':
      return new Map()
  }
}

/** What an outcome counts for: a state that looks better but is no new best adds nothing. */
export function countedProgress({ known, advanced }: GroupOutcome): ProgressVerdict {
  return known === 'progress' && !advanced ? 'no-material-change' : known
}

/** A critic only reads work that passes every check, so nothing else shows that a finding is fixed. */
export function withClosedFinding(
  progress: ProgressVerdict,
  closedFinding: boolean
): ProgressVerdict {
  return closedFinding && progress === 'no-material-change' ? 'progress' : progress
}

export function assessImprove(
  objective: ImproveObjective,
  constraints: readonly HardConstraint[],
  evidence: ScopeEvidence
): ObjectiveAssessment & ImproveStanding {
  const { metric } = objective
  const { current, settled } = evidence
  const confirm = metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS
  const { outcomes, baseline, best, rival, reference, worthConfirming } = improveOutcomes(
    objective,
    constraints,
    evidence.groups
  )

  const readings = metricReadings(current)
  const confirmed = readings.length >= confirm
  const tradeoffs = tradeoffMetrics(objective)
  // a tie on the goal's own number can still win on a trade-off, so it is confirmed too
  const metricPending =
    !confirmed &&
    (readings.length === 0 || worthConfirming || tradeoffs.length > 0) &&
    canRetry(evidence, OBJECTIVE_METRIC_ID)
  const guards = unmetGuards(current, objective, constraints)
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
  const sound = isSound(current, objective, constraints)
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
