import { median } from './adaptive-evidence-groups'
import { tradeoffMetrics, type AdaptiveLoopConfig, type TradeoffMetric } from './adaptive-objective'
import type {
  LoopObservation,
  ObjectiveExplanation,
  ObjectiveReading,
  UnmetItem
} from './adaptive-observation'
import { lastLines, PREVIOUS_CHECK_TAIL_LINES } from './loop-prompt'
import { withoutMetCriteria } from './loop-rubric-feedback'

function labelsById(adaptive: AdaptiveLoopConfig): Map<string, string | undefined> {
  const { objective } = adaptive
  const signals = objective.kind === 'complete' ? objective.signals : []
  return new Map(
    [...signals, ...tradeoffMetrics(objective), ...(adaptive.constraints ?? [])].map(
      ({ id, label }) => [id, label]
    )
  )
}

function tradeoffLine(metric: TradeoffMetric, observations: readonly LoopObservation[]): string {
  const { id, label = 'another value', unit, direction, limit } = metric
  const readings = observations.flatMap(({ signalId, value }) =>
    signalId === id && value.kind === 'reading' ? [value.value] : []
  )
  const isHigherBetter = direction === 'increase'
  const terms = [
    `${isHigherBetter ? 'higher' : 'lower'} is better`,
    ...(limit === undefined ? [] : [`at ${isHigherBetter ? 'least' : 'most'} ${limit} ${unit}`])
  ].join(', ')
  const value = readings.length === 0 ? 'unknown' : `${median(readings)} ${unit}`
  return `Also measured: ${label} ${value} (${terms}).`
}

function unmetLines(
  item: UnmetItem,
  label: string,
  observations: readonly LoopObservation[]
): string[] {
  const observed = observations.findLast((observation) => observation.signalId === item.id)
  // a rubric's output is feedback already written for the worker, so it is never cut
  const feedback = observed?.source.kind === 'rubric' ? observed.outputTail : null
  if (item.status === 'unavailable') {
    return [
      `Could not be checked: ${label}`,
      ...(feedback ? ['Nothing below counts as passing.', withoutMetCriteria(feedback)] : [])
    ]
  }
  if (feedback) {
    return [`Not passing yet: ${label}`, feedback]
  }
  const output = observed?.outputTail
  return [
    `Not passing yet: ${label}${item.detail ? ` (${item.detail})` : ''}`,
    ...(output?.trim() ? [lastLines(output, PREVIOUS_CHECK_TAIL_LINES)] : [])
  ]
}

/** The objective itself, with the host's readings; empty when the task text already says it all. */
export function describeObjectiveGoal(
  { objective }: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation,
  observations: readonly LoopObservation[]
): string[] {
  if (objective.kind === 'complete') {
    return []
  }
  const { metric } = objective
  const name = metric.label ?? 'the measured value'
  const show = (reading: ObjectiveReading | null): string =>
    reading ? `${reading.value} ${metric.unit}` : 'unknown'
  return [
    objective.kind === 'improve'
      ? `Goal: ${objective.direction} ${name}. Baseline ${show(explanation.baseline)}, best ${show(explanation.best)}, latest ${show(explanation.current)}${objective.target === undefined ? '' : `, target ${objective.target} ${metric.unit}`}.`
      : `Goal: bring ${name} back to its healthy range. Latest ${show(explanation.current)}.`,
    ...tradeoffMetrics(objective).map((tradeoff) => tradeoffLine(tradeoff, observations))
  ]
}

/**
 * What was measured and failed, for the next prompt. Approved requirements and their mapping stay
 * with the host, so nothing here names them.
 */
export function describeObjectiveFailures(
  adaptive: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation,
  observations: readonly LoopObservation[]
): string[] {
  const labels = labelsById(adaptive)
  return explanation.unmet.flatMap((item) =>
    (item.kind === 'signal' || item.kind === 'constraint') &&
    (item.status === 'failed' || item.status === 'unavailable')
      ? unmetLines(item, labels.get(item.id) ?? 'an acceptance check', observations)
      : []
  )
}
