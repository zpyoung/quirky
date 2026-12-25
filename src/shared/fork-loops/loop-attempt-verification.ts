import { assessImprove, groupOutcomes } from './adaptive-assessment'
import {
  DEFAULT_CONFIRM_READINGS,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AdaptiveLoopConfig
} from './adaptive-objective'
import {
  limitEvidence,
  median,
  withinBounds,
  type EvidenceGroup,
  type ScopeEvidence
} from './adaptive-evidence-groups'
import type { LoopObservation } from './adaptive-observation'
import {
  checkFailureSignature,
  type LoopAttempt,
  type LoopAttemptMeasurement,
  type LoopAttemptObservation
} from './loop-attempt'
import { hasUnreadGuard } from './loop-known-progress'

type Verified = Pick<
  LoopAttempt['verified'],
  'observations' | 'measurement' | 'delta' | 'failureSignature'
>

type LoopAttemptVerification = {
  verified: Verified
  disposition: Extract<
    LoopAttempt['disposition'],
    'advanced' | 'unchanged' | 'regressed' | 'unverified'
  >
}

/** Names what is measured, so results from before a changed command are never compared. */
export function measureDefinitionOf({ objective, constraints }: AdaptiveLoopConfig): string {
  return JSON.stringify([
    objective.kind === 'complete'
      ? objective.signals.map(({ id, probe }) => [id, probe])
      : [objective.kind, objective.metric],
    (constraints ?? []).map(({ id, probe }) => [id, probe])
  ])
}

function measurementOf(
  { objective }: AdaptiveLoopConfig,
  observations: readonly LoopObservation[]
): LoopAttemptMeasurement | null {
  if (objective.kind !== 'improve') {
    return null
  }
  const readings = observations.flatMap(({ signalId, value }) =>
    signalId === OBJECTIVE_METRIC_ID && value.kind === 'reading' ? [value.value] : []
  )
  const { metric, direction, minimumChange, target } = objective
  return readings.length === 0
    ? null
    : {
        value: median(readings),
        unit: metric.unit,
        reliability:
          readings.length >= (metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS)
            ? 'stable'
            : 'noisy',
        better: direction === 'increase' ? 'up' : 'down',
        minimumChange,
        target: target ?? null
      }
}

function outcomeOfReading(
  { objective, constraints }: AdaptiveLoopConfig,
  signalId: string,
  reading: number,
  current: EvidenceGroup
): LoopAttemptObservation['outcome'] {
  const tradeoff = tradeoffMetrics(objective).find(({ id }) => id === signalId)
  if (tradeoff) {
    const status = tradeoff.limit === undefined ? null : limitEvidence(current, tradeoff).status
    return status === 'passed' || status === 'failed' ? status : 'unknown'
  }
  const probe = constraints?.find(({ id }) => id === signalId)?.probe
  if (probe?.kind === 'metric') {
    return withinBounds(reading, probe.bounds) ? 'passed' : 'failed'
  }
  if (objective.kind === 'maintain') {
    // an attempt only follows drift, which ends at the recovery bounds
    const bounds = objective.recovery.bounds ?? objective.healthy
    return withinBounds(reading, bounds) ? 'passed' : 'failed'
  }
  if (objective.kind === 'improve' && objective.target !== undefined) {
    const reached =
      objective.direction === 'increase' ? reading >= objective.target : reading <= objective.target
    return reached ? 'passed' : 'failed'
  }
  // an open-ended metric has no pass; its value is in the measurement
  return 'unknown'
}

function observationOf(
  adaptive: AdaptiveLoopConfig,
  { signalId, value, reliability, source }: LoopObservation,
  current: EvidenceGroup
): LoopAttemptObservation {
  const isConstraint =
    adaptive.constraints?.some(({ id }) => id === signalId) ||
    tradeoffMetrics(adaptive.objective).some(
      ({ id, limit }) => id === signalId && limit !== undefined
    )
  return {
    id: signalId,
    source: isConstraint
      ? 'constraint'
      : source.kind === 'command'
        ? 'check'
        : source.kind === 'metric'
          ? 'measure'
          : 'evaluator',
    outcome:
      value.kind === 'pass'
        ? 'passed'
        : value.kind === 'fail'
          ? 'failed'
          : value.kind === 'reading'
            ? outcomeOfReading(adaptive, signalId, value.value, current)
            : value.kind === 'comparison' && value.result === 'candidate'
              ? 'passed'
              : value.kind === 'comparison' && value.result === 'incumbent'
                ? 'failed'
                : 'unknown',
    reliability: reliability === 'deterministic' ? 'stable' : 'noisy',
    summary:
      value.kind === 'reading'
        ? `${value.value} ${value.unit}`
        : value.kind === 'fail'
          ? (value.detail ?? null)
          : value.kind === 'unknown'
            ? value.reason
            : value.kind === 'comparison'
              ? `compared with the best earlier version: ${value.result}`
              : null
  }
}

/** The last observation of each signal, or the worst reading of a number with a limit. */
function decisiveObservations(
  { objective }: AdaptiveLoopConfig,
  observations: readonly LoopObservation[]
): LoopObservation[] {
  const decisive = new Map(observations.map((observation) => [observation.signalId, observation]))
  for (const { id, direction, limit } of tradeoffMetrics(objective)) {
    let worst: { value: number; observation: LoopObservation } | null = null
    for (const observation of limit === undefined ? [] : observations) {
      if (observation.signalId !== id || observation.value.kind !== 'reading') {
        continue
      }
      const { value } = observation.value
      if (!worst || (direction === 'increase' ? value < worst.value : value > worst.value)) {
        worst = { value, observation }
      }
    }
    if (worst) {
      decisive.set(id, worst.observation)
    }
  }
  return [...decisive.values()]
}

function failureSignatureOf(observations: readonly LoopObservation[]): string | null {
  const failed = observations.filter(
    ({ source, value }) => source.kind === 'command' && value.kind === 'fail'
  )
  return failed.length === 0 || failed.some(({ outputTail }) => !outputTail?.trim())
    ? null
    : checkFailureSignature({
        ran: true,
        pass: false,
        exitCode: null,
        timedOut: false,
        stdoutTail: failed
          .map(({ signalId, outputTail }) => `${signalId}\n${outputTail}`)
          .join('\n'),
        stderrTail: '',
        durationMs: 0
      })
}

function passes(observations: readonly LoopAttemptObservation[]): number {
  return observations.filter(({ outcome }) => outcome === 'passed').length
}

/** The decision's own verdict, so an attempt is never called a gain that the loop did not count. */
function improveDisposition({
  advanced,
  next,
  progress,
  unmet
}: ReturnType<typeof assessImprove>): LoopAttemptVerification['disposition'] {
  if (hasUnreadGuard(unmet)) {
    return 'unverified'
  }
  if (advanced) {
    return 'advanced'
  }
  if (progress === 'regression') {
    return 'regressed'
  }
  if (next.kind === 'accept') {
    return 'advanced'
  }
  return progress === null || progress === 'unknown' ? 'unverified' : 'unchanged'
}

function outcomeDisposition(
  adaptive: AdaptiveLoopConfig,
  evidence: ScopeEvidence,
  seen: readonly LoopAttemptObservation[],
  startedFrom: LoopAttempt | null
): LoopAttemptVerification['disposition'] {
  const { objective } = adaptive
  // an optional signal never decides whether the loop is done
  const optional = new Set(
    objective.kind === 'complete'
      ? objective.signals.filter(({ required }) => !required).map(({ id }) => id)
      : []
  )
  const judged = (all: readonly LoopAttemptObservation[]) =>
    all.filter(({ id }) => !optional.has(id))
  const observations = judged(seen)
  if (observations.length === 0 || observations.some(({ outcome }) => outcome === 'unknown')) {
    return 'unverified'
  }
  const passed = passes(observations)
  if (!startedFrom) {
    // nothing to compare this result with, so only reaching the goal counts as a gain
    return passed === observations.length ? 'advanced' : 'unchanged'
  }
  const before = passes(judged(startedFrom.verified.observations))
  if (passed > before) {
    // checks that come and go would otherwise count as a gain each time they come back
    const outcome = groupOutcomes(adaptive, evidence).get(evidence.current)
    return outcome?.advanced === false ? 'unchanged' : 'advanced'
  }
  return passed < before ? 'regressed' : 'unchanged'
}

/**
 * What the host's own measurements say about an attempt. `evidence` is what the loop decides from,
 * with the attempt's result as its current state. `startedFrom` left behind the files the attempt
 * began with, null when none did.
 */
export function verifyLoopAttempt(args: {
  adaptive: AdaptiveLoopConfig
  observations: readonly LoopObservation[]
  evidence: ScopeEvidence
  startedFrom: LoopAttempt | null
}): LoopAttemptVerification {
  const { adaptive, observations, evidence, startedFrom } = args
  const { objective, constraints = [] } = adaptive
  const decisive = decisiveObservations(adaptive, observations)
  const measurement = measurementOf(adaptive, observations)
  const improved =
    objective.kind === 'improve' ? assessImprove(objective, constraints, evidence) : null
  const reference = improved?.reference
  const seen = decisive.map((observation) => observationOf(adaptive, observation, evidence.current))
  return {
    verified: {
      observations: seen,
      measurement,
      delta:
        measurement && reference
          ? {
              value: measurement.value - reference.value,
              unit: measurement.unit,
              reliability: measurement.reliability
            }
          : null,
      failureSignature: failureSignatureOf(decisive)
    },
    disposition: improved
      ? improveDisposition(improved)
      : // a repair answers new drift, so an earlier repair is nothing to compare it with
        outcomeDisposition(
          adaptive,
          evidence,
          seen,
          objective.kind === 'maintain' ? null : startedFrom
        )
  }
}
