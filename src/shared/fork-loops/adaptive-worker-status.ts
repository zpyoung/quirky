import type { AdaptiveLoopConfig } from './adaptive-objective'
import type {
  LoopObservation,
  ObjectiveExplanation,
  ObjectiveReading,
  UnmetItem
} from './adaptive-observation'
import { lastLines, PREVIOUS_CHECK_TAIL_LINES } from './loop-prompt'

function labelsById(adaptive: AdaptiveLoopConfig): Map<string, string | undefined> {
  const { objective } = adaptive
  const signals = objective.kind === 'complete' ? objective.signals : []
  return new Map([...signals, ...(adaptive.constraints ?? [])].map(({ id, label }) => [id, label]))
}

function unmetLines(
  item: UnmetItem,
  label: string,
  observations: readonly LoopObservation[]
): string[] {
  if (item.status === 'unavailable') {
    return [`Could not be checked: ${label}`]
  }
  const output = observations.findLast(
    (observation) => observation.signalId === item.id
  )?.outputTail
  return [
    `Not passing yet: ${label}${item.detail ? ` (${item.detail})` : ''}`,
    ...(output?.trim() ? [lastLines(output, PREVIOUS_CHECK_TAIL_LINES)] : [])
  ]
}

/** The objective itself, with the host's readings; empty when the task text already says it all. */
export function describeObjectiveGoal(
  { objective }: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation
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
      : `Goal: bring ${name} back to its healthy range. Latest ${show(explanation.current)}.`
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
