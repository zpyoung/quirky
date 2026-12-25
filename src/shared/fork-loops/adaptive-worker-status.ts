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
