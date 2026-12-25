import {
  DEFAULT_CONFIRM_READINGS,
  OBJECTIVE_COMPARISON_ID,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AdaptiveLoopConfig
} from './adaptive-objective'
import { limitBounds, median, withinBounds } from './adaptive-evidence-groups'
import type { LoopObservation } from './adaptive-observation'
import {
  checkFailureSignature,
  type LoopAttempt,
  type LoopAttemptMeasurement,
  type LoopAttemptObservation
} from './loop-attempt'
import { improvement, isAtLeast, meetsTarget } from './loop-attempt-progress'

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
  taken: number
): LoopAttemptObservation['outcome'] {
  const tradeoff = tradeoffMetrics(objective).find(({ id }) => id === signalId)
  if (tradeoff) {
    const bounds = limitBounds(tradeoff)
    if (bounds && !withinBounds(reading, bounds)) {
      return 'failed'
    }
    return bounds && taken >= (tradeoff.confirmReadings ?? DEFAULT_CONFIRM_READINGS)
      ? 'passed'
      : 'unknown'
  }
  const probe = constraints?.find(({ id }) => id === signalId)?.probe
  if (probe?.kind === 'metric') {
    return withinBounds(reading, probe.bounds) ? 'passed' : 'failed'
  }
  if (objective.kind === 'maintain') {
    return withinBounds(reading, objective.healthy) ? 'passed' : 'failed'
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
  taken: number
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
            ? outcomeOfReading(adaptive, signalId, value.value, taken)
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

function dispositionOf(
  { objective }: AdaptiveLoopConfig,
  { observations, measurement }: Pick<Verified, 'observations' | 'measurement'>,
  anchor: LoopAttemptMeasurement | null,
  startedFrom: LoopAttempt | null
): LoopAttemptVerification['disposition'] {
  const constraints = observations.filter(({ source }) => source === 'constraint')
  if (constraints.some(({ outcome }) => outcome === 'unknown')) {
    return 'unverified'
  }
  const isBlocked = constraints.some(({ outcome }) => outcome === 'failed')
  if (objective.kind === 'improve') {
    if (!measurement) {
      return 'unverified'
    }
    const change = anchor ? improvement(anchor, measurement) : 0
    if (anchor && isAtLeast(-change, measurement.minimumChange, anchor)) {
      return 'regressed'
    }
    const isGain =
      (anchor !== null && isAtLeast(change, measurement.minimumChange, anchor)) ||
      (meetsTarget(measurement) && !(anchor && meetsTarget(anchor)))
    if (isGain && !isBlocked) {
      return 'advanced'
    }
    // asked only where the metric shows no change and every constraint holds
    const compared = observations.find(({ id }) => id === OBJECTIVE_COMPARISON_ID)?.outcome
    return compared === 'passed' ? 'advanced' : compared === 'failed' ? 'regressed' : 'unchanged'
  }
  const isUnmeasured = observations.some(({ outcome }) => outcome === 'unknown')
  if (observations.length === 0 || isUnmeasured) {
    return 'unverified'
  }
  const passed = passes(observations)
  if (!startedFrom) {
    // nothing to compare this result with, so only reaching the goal counts as a gain
    return passed === observations.length ? 'advanced' : 'unchanged'
  }
  const before = passes(startedFrom.verified.observations)
  return passed > before ? 'advanced' : passed < before ? 'regressed' : 'unchanged'
}

/**
 * What the host's own measurements say about an attempt. `earlier` are the attempts of the same
 * scope that were verified before it, and `baseline` what was measured before the first.
 * `startedFrom` left behind the files it began with, null when none of them did.
 */
export function verifyLoopAttempt(args: {
  adaptive: AdaptiveLoopConfig
  observations: readonly LoopObservation[]
  baseline: readonly LoopObservation[]
  earlier: readonly LoopAttempt[]
  startedFrom?: LoopAttempt | null
}): LoopAttemptVerification {
  const { adaptive, observations, baseline, earlier } = args
  const { startedFrom = earlier.at(-1) ?? null } = args
  const decisive = decisiveObservations(adaptive, observations)
  const measurement = measurementOf(adaptive, observations)
  // the last gain, not the last reading, so that small steps add up
  const anchor = earlier.reduce<LoopAttemptMeasurement | null>(
    (last, { verified }) =>
      verified.measurement &&
      (last === null ||
        isAtLeast(
          improvement(last, verified.measurement),
          verified.measurement.minimumChange,
          last
        ))
        ? verified.measurement
        : last,
    measurementOf(adaptive, baseline)
  )
  const seen = decisive.map((observation) => {
    const taken = observations.filter(
      ({ signalId, value }) => signalId === observation.signalId && value.kind === 'reading'
    )
    return observationOf(adaptive, observation, taken.length)
  })
  return {
    verified: {
      observations: seen,
      measurement,
      delta:
        measurement && anchor
          ? {
              value: measurement.value - anchor.value,
              unit: measurement.unit,
              reliability: measurement.reliability
            }
          : null,
      failureSignature: failureSignatureOf(decisive)
    },
    disposition: dispositionOf(adaptive, { observations: seen, measurement }, anchor, startedFrom)
  }
}
