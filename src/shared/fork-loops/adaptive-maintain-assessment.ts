import type { HardConstraint, MaintainObjective, MetricBounds } from './adaptive-objective'
import { DEFAULT_CONFIRM_READINGS, OBJECTIVE_METRIC_ID } from './adaptive-objective'
import type { LoopObservation, ProgressVerdict } from './adaptive-observation'
import {
  describeUnmet,
  unmetConstraints,
  unmetItem,
  type ObjectiveAssessment
} from './adaptive-assessment'
import {
  constraintEvidence,
  metricReadings,
  objectiveReading,
  signalEvidence,
  withinBounds,
  type EvidenceGroup,
  type ScopeEvidence
} from './adaptive-evidence-groups'
import { LOOP_NO_PROGRESS_ITERATIONS } from './loop-types'

const MS_PER_MINUTE = 60_000
/** Consecutive samples without a reading before the watch stops and says so. */
export const UNREADABLE_SAMPLES = 3

type Sample = { group: EvidenceGroup; at: number; health: 'healthy' | 'unhealthy' | 'unknown' }

/** One round of a watch. Its workspace identity is recorded, but a sample ages by time instead. */
function samplesOf(evidence: ScopeEvidence): EvidenceGroup[] {
  const rounds = new Map<number, LoopObservation[]>()
  for (const { observations } of evidence.groups) {
    for (const observation of observations) {
      const round = rounds.get(observation.round)
      if (round) {
        round.push(observation)
      } else {
        rounds.set(observation.round, [observation])
      }
    }
  }
  return [...rounds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([round, observations]) => ({
      iteration: observations[0]?.iteration ?? null,
      input: `round:${round}`,
      observations
    }))
}

function healthOf(
  group: EvidenceGroup,
  bounds: MetricBounds,
  constraints: readonly HardConstraint[]
): Sample['health'] {
  const statuses = constraints.map((constraint) => constraintEvidence(group, constraint).status)
  const [reading] = metricReadings(group)
  if (statuses.includes('failed') || (reading !== undefined && !withinBounds(reading, bounds))) {
    return 'unhealthy'
  }
  return reading !== undefined && statuses.every((status) => status === 'passed')
    ? 'healthy'
    : 'unknown'
}

/** Consecutive samples from the end that satisfy `holds`. */
function trailing<T>(items: readonly T[], holds: (item: T) => boolean): number {
  const lastBreak = items.findLastIndex((item) => !holds(item))
  return items.length - 1 - lastBreak
}

type Watch = { drifted: boolean; confirming: boolean; recovering: number; samples: Sample[] }

function replayWatch(
  objective: MaintainObjective,
  constraints: readonly HardConstraint[],
  groups: readonly EvidenceGroup[]
): Watch {
  const confirm = objective.metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS
  const watch: Watch = { drifted: false, confirming: false, recovering: 0, samples: [] }
  let unhealthyRun = 0
  for (const group of groups) {
    const bounds = watch.drifted
      ? (objective.recovery.bounds ?? objective.healthy)
      : objective.healthy
    const health = healthOf(group, bounds, constraints)
    watch.samples.push({ group, at: group.observations[0]?.at ?? 0, health })
    if (health === 'unknown') {
      continue
    }
    if (health === 'unhealthy') {
      unhealthyRun += 1
      watch.recovering = 0
      watch.drifted ||= unhealthyRun >= confirm
    } else {
      unhealthyRun = 0
      watch.recovering += watch.drifted ? 1 : 0
      if (watch.recovering >= objective.recovery.consecutiveSamples) {
        watch.drifted = false
        watch.recovering = 0
      }
    }
    watch.confirming = !watch.drifted && unhealthyRun > 0
  }
  return watch
}

function describeBounds({ min, max }: MetricBounds, unit: string): string {
  return `${min === undefined ? 'at most' : max === undefined ? 'at least' : `${min} to`} ${max ?? min} ${unit}`
}

/**
 * Watches a metric over time. A healthy sample only schedules the next one; repairs start once a
 * drift is confirmed and end when enough samples in a row meet the recovery bounds.
 */
export function assessMaintain(
  objective: MaintainObjective,
  constraints: readonly HardConstraint[],
  evidence: ScopeEvidence,
  now: number
): ObjectiveAssessment {
  const { metric, healthy, recovery } = objective
  const watch = replayWatch(objective, constraints, samplesOf(evidence))
  const last = watch.samples.at(-1)
  const lastIteration = evidence.settled.at(-1)
  const repairedSince =
    watch.drifted &&
    lastIteration !== undefined &&
    (last?.group.iteration?.n !== lastIteration.n ||
      last.group.iteration.attempt !== lastIteration.attempt)
  const due = last ? last.at + objective.sampleEveryMinutes * MS_PER_MINUTE : now
  const recent = watch.samples.filter((sample) => sample.at >= evidence.attemptsSince)
  const unreadable = trailing(recent, (sample) => sample.health === 'unknown') >= UNREADABLE_SAMPLES
  const unhealthySince = watch.samples.slice(
    watch.samples.findLastIndex((sample) => sample.health === 'healthy') + 1
  )
  // the first unhealthy sample belongs to the iteration before the drift, so it is not a repair
  const failedRepairs = Math.max(
    0,
    new Set(
      unhealthySince.flatMap((sample) =>
        sample.health === 'unhealthy' ? [sample.group.iteration?.n ?? null] : []
      )
    ).size - 1
  )
  const bounds = watch.drifted ? (recovery.bounds ?? healthy) : healthy
  const found = last ? signalEvidence(last.group, OBJECTIVE_METRIC_ID, bounds) : null
  const unmet = last
    ? [
        ...unmetItem('target', OBJECTIVE_METRIC_ID, found ?? { status: 'unobserved' }),
        ...unmetConstraints(last.group, constraints)
      ]
    : []
  const next = ((): ObjectiveAssessment['next'] => {
    const signals = [OBJECTIVE_METRIC_ID, ...constraints.map(({ id }) => id)]
    if (unreadable) {
      return { kind: 'unmeasurable' }
    }
    if (watch.confirming && last?.health === 'unhealthy') {
      return { kind: 'observe', signals, reason: 'confirm' }
    }
    if (repairedSince) {
      return { kind: 'observe', signals, reason: 'verify' }
    }
    // a repair that waited past the sampling interval is checked again before it is sent
    if (watch.drifted && last?.health === 'unhealthy' && due > now) {
      return { kind: 'work' }
    }
    return due > now
      ? { kind: 'watch', until: due }
      : { kind: 'observe', signals, reason: last ? 'sample' : 'baseline' }
  })()
  const progress = ((): ProgressVerdict | null => {
    if (!last) {
      return null
    }
    if (last.health === 'unknown') {
      return 'unknown'
    }
    if (last.health === 'healthy') {
      return watch.drifted ? 'progress' : 'no-material-change'
    }
    return failedRepairs > 0 ? 'no-material-change' : 'regression'
  })()
  const state = !last
    ? 'not sampled yet'
    : watch.drifted
      ? last.health === 'healthy'
        ? `recovering, ${watch.recovering} of ${recovery.consecutiveSamples} samples`
        : 'drifted'
      : last.health
  return {
    next,
    detail: [
      `${state}; healthy is ${describeBounds(healthy, metric.unit)}`,
      ...(unmet.length === 0 ? [] : [describeUnmet(unmet)])
    ].join('; '),
    progress,
    stalled: failedRepairs >= LOOP_NO_PROGRESS_ITERATIONS,
    unmet,
    baseline: null,
    current: objectiveReading(last?.group ?? null, metric.unit),
    best: null
  }
}
