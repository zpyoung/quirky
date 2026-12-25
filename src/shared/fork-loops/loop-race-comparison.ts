import {
  compareMeasurements,
  type ComparisonCandidate,
  type MeasurementRelation,
  type ObjectiveComparison
} from '../../packages/plugin-sdk/objective-comparison'
import { structuralValuesEqual } from '../structural-value-equality'
import type { LoopRaceConfig } from './loop-race-config'

/** How one result compares with another, metric by metric. */
export type RaceDelta = {
  id: string
  from: number | null
  to: number | null
  relation: MeasurementRelation
}[]

export type RaceGain = {
  /** Null when no result was kept. */
  overStart: RaceDelta | null
  /** Against the first worker alone: what the others bought. Null when nobody knows what it did. */
  overFirst: RaceDelta | null
  /** Null while the cost of any work is unknown. */
  spentUsd: number | null
  elapsedMs: number
  distinct: number
  passing: number
}

type RaceResult = { lane: number; candidate: ComparisonCandidate; selectable: boolean }

export function raceDelta(
  { metrics }: Pick<ObjectiveComparison, 'metrics'>,
  from: ComparisonCandidate,
  to: ComparisonCandidate
): RaceDelta {
  return metrics.map((metric) => {
    const before = from.metrics[metric.id]
    const after = to.metrics[metric.id]
    return {
      id: metric.id,
      from: before?.value ?? null,
      to: after?.value ?? null,
      relation: compareMeasurements(metric, after, before).relation
    }
  })
}

/** What a race gained over its start, and over running its first worker alone. */
export function raceGain(input: {
  comparison: ObjectiveComparison
  start: ComparisonCandidate
  /** Distinct results that were checked. */
  results: readonly RaceResult[]
  /** Workers that ended with the start's own files. */
  unchangedLanes: readonly number[]
  /** The selected result; null when the race kept the start or left the choice open. */
  best: ComparisonCandidate | null
  spentUsd: number | null
  elapsedMs: number
}): RaceGain {
  const { comparison, start, results, unchangedLanes, best, spentUsd, elapsedMs } = input
  const firstLane = 1
  const first = unchangedLanes.includes(firstLane)
    ? start
    : results.find(({ lane }) => lane === firstLane)?.candidate
  return {
    overStart: best && raceDelta(comparison, start, best),
    overFirst: best && first ? raceDelta(comparison, first, best) : null,
    spentUsd,
    elapsedMs,
    distinct: results.length,
    passing: results.filter(({ selectable }) => selectable).length
  }
}

/** One finished race, reduced to what a fair comparison with another needs. */
export type MatchedRace = {
  /** The same text for the same files and named outputs. */
  startContents: string
  objectiveRevision: number
  environment: string | null
  config: Pick<LoopRaceConfig, 'approaches' | 'workerMinutes' | 'workerCostUsd'>
  /** Checks included; null while the cost of any of it is unknown. */
  spentUsd: number | null
  /** The start itself when nothing beat it; null when the race left the choice open or failed. */
  best: ComparisonCandidate | null
}

export type RaceModeDoubt =
  | 'different-start'
  | 'different-goal'
  | 'different-machine'
  | 'different-workers'
  | 'different-shares'
  | 'cost-unknown'
  | 'different-spending'
  | 'no-result'
  | 'result-unmeasured'
  | 'readings-overlap'
  | 'trade-off'

export type RaceModeVerdict =
  /** `metrics` names what the better mode was better at; empty for `same`. */
  | { verdict: 'race-better' | 'sequential-better' | 'same'; metrics: string[] }
  | { verdict: 'inconclusive'; doubts: RaceModeDoubt[] }

/** Two runs whose spending differs by more than this share of the larger one had unequal budgets. */
const SPENDING_TOLERANCE = 0.1

function spendsDiffer(a: number, b: number): boolean {
  return Math.abs(a - b) > SPENDING_TOLERANCE * Math.max(a, b)
}

function unmatchedReasons(race: MatchedRace, sequential: MatchedRace): RaceModeDoubt[] {
  const differs = (left: unknown, right: unknown) => !structuralValuesEqual(left, right)
  const checks: [RaceModeDoubt, boolean][] = [
    ['different-start', race.startContents !== sequential.startContents],
    ['different-goal', race.objectiveRevision !== sequential.objectiveRevision],
    ['different-machine', race.environment === null || race.environment !== sequential.environment],
    ['different-workers', differs(race.config.approaches, sequential.config.approaches)],
    [
      'different-shares',
      race.config.workerMinutes !== sequential.config.workerMinutes ||
        race.config.workerCostUsd !== sequential.config.workerCostUsd
    ],
    ['cost-unknown', race.spentUsd === null || sequential.spentUsd === null],
    [
      'different-spending',
      race.spentUsd !== null &&
        sequential.spentUsd !== null &&
        spendsDiffer(race.spentUsd, sequential.spentUsd)
    ],
    ['no-result', race.best === null || sequential.best === null]
  ]
  return checks.flatMap(([doubt, applies]) => (applies ? [doubt] : []))
}

/**
 * Whether racing or one-at-a-time work did better from the same start with the same workers and
 * shares. One pair is one observation: the answer never changes a setting.
 */
export function compareRaceModes(
  comparison: Pick<ObjectiveComparison, 'metrics'>,
  race: MatchedRace,
  sequential: MatchedRace
): RaceModeVerdict {
  const doubts = unmatchedReasons(race, sequential)
  if (doubts.length > 0 || !race.best || !sequential.best) {
    return { verdict: 'inconclusive', doubts }
  }
  const delta = raceDelta(comparison, sequential.best, race.best)
  const idsOf = (relation: MeasurementRelation) =>
    delta.flatMap((metric) => (metric.relation === relation ? [metric.id] : []))
  const [better, worse] = [idsOf('better'), idsOf('worse')]
  const open: RaceModeDoubt[] = [
    ...(idsOf('unknown').length > 0 ? (['result-unmeasured'] as const) : []),
    ...(idsOf('uncertain').length > 0 ? (['readings-overlap'] as const) : []),
    ...(better.length > 0 && worse.length > 0 ? (['trade-off'] as const) : [])
  ]
  if (open.length > 0) {
    return { verdict: 'inconclusive', doubts: open }
  }
  return better.length > 0
    ? { verdict: 'race-better', metrics: better }
    : worse.length > 0
      ? { verdict: 'sequential-better', metrics: worse }
      : { verdict: 'same', metrics: [] }
}
