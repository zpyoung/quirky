import type { AdaptiveIterationDetail } from './adaptive-iteration-detail'
import { OBJECTIVE_METRIC_ID, type LoopObjective } from './adaptive-objective'

export type AdaptiveIterationResult =
  | { kind: 'met' }
  | { kind: 'not-yet' }
  | { kind: 'reading'; value: number; unit: string }
  | { kind: 'unknown' }

/** What an iteration did for the goal. Only the host's own decision counts as having met it. */
export function adaptiveIterationResult(
  { kind }: LoopObjective,
  detail: AdaptiveIterationDetail | undefined
): AdaptiveIterationResult {
  const explanation = detail?.decision?.explanation
  if (explanation?.outcome === 'succeeded' || explanation?.outcome === 'item-succeeded') {
    return { kind: 'met' }
  }
  if (kind !== 'complete') {
    const value = detail?.observations.findLast(
      ({ signalId }) => signalId === OBJECTIVE_METRIC_ID
    )?.value
    return value?.kind === 'reading' ? value : { kind: 'unknown' }
  }
  return explanation?.unmet.some(({ status }) => status === 'failed' || status === 'unclaimed')
    ? { kind: 'not-yet' }
    : { kind: 'unknown' }
}
