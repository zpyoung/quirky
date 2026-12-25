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

/**
 * What the next prompt says about the objective: the latest measurements and what failed. Approved
 * requirements and their mapping stay with the host, so nothing here names them.
 */
export function describeObjectiveForWorker(
  adaptive: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation,
  observations: readonly LoopObservation[]
): string[] {
  const { objective } = adaptive
  const lines: string[] = []
  if (objective.kind !== 'complete') {
    const { metric } = objective
    const name = metric.label ?? 'the measured value'
    const show = (reading: ObjectiveReading | null): string =>
      reading ? `${reading.value} ${metric.unit}` : 'unknown'
    lines.push(
      objective.kind === 'improve'
        ? `Goal: ${objective.direction} ${name}. Baseline ${show(explanation.baseline)}, best ${show(explanation.best)}, latest ${show(explanation.current)}${objective.target === undefined ? '' : `, target ${objective.target} ${metric.unit}`}.`
        : `Goal: bring ${name} back to its healthy range. Latest ${show(explanation.current)}.`
    )
  }
  lines.push(...tradeoffMetrics(objective).map((metric) => tradeoffLine(metric, observations)))
  const labels = labelsById(adaptive)
  for (const item of explanation.unmet) {
    if (
      (item.kind === 'signal' || item.kind === 'constraint') &&
      (item.status === 'failed' || item.status === 'unavailable')
    ) {
      lines.push(...unmetLines(item, labels.get(item.id) ?? 'an acceptance check', observations))
    }
  }
  return lines
}
