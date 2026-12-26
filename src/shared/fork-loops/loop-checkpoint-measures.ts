import { comparedMetrics, type AdaptiveLoopConfig, type TradeoffMetric } from './adaptive-objective'
import type { LoopObservation, ObservationValue } from './adaptive-observation'
import { redactLoopAttemptText } from './loop-attempt'
import type { CheckpointMeasures } from './loop-checkpoint'

const ENVIRONMENT_EVIDENCE = 'environment:'

/** Files which machine a number was read on, so results of two machines are never compared. */
export function environmentEvidence(environment: string): string {
  return `${ENVIRONMENT_EVIDENCE}${environment}`
}

function sharedEnvironment(observations: readonly LoopObservation[]): string | null {
  const environments = new Set(
    observations.map(({ evidence }) =>
      evidence.find((entry) => entry.startsWith(ENVIRONMENT_EVIDENCE))
    )
  )
  const [only] = environments
  return environments.size === 1 && only ? only.slice(ENVIRONMENT_EVIDENCE.length) : null
}

/** A pass reads as 1 and a fail as 0, so a signal compares like any other number. */
function readingOf(value: ObservationValue): number[] {
  switch (value.kind) {
    case 'reading':
      return [value.value]
    case 'pass':
      return [1]
    case 'fail':
      return [0]
    default:
      return []
  }
}

/** The part of a checkpoint's measures its evidence proves; null when nothing is compared. */
export function checkpointMeasures(
  adaptive: AdaptiveLoopConfig,
  observations: readonly LoopObservation[],
  state: { input: string | null; protectedPathHits: readonly string[]; uncheckedAttempt: boolean },
  compared: readonly TradeoffMetric[] = comparedMetrics(adaptive.objective)
): Omit<CheckpointMeasures, 'sameFilesAs' | 'spendingIsKnown'> | null {
  if (compared.length === 0) {
    return null
  }
  const tried = observations.filter(({ signalId }) => compared.some(({ id }) => id === signalId))
  const read = tried.filter(
    ({ input, value }) => state.input !== null && input !== null && readingOf(value).length > 0
  )
  const metrics: CheckpointMeasures['metrics'] = {}
  for (const { id, unit } of compared) {
    const taken = tried.filter(({ signalId }) => signalId === id)
    if (taken.length === 0) {
      continue
    }
    const readings = read.flatMap(({ signalId, value }) =>
      signalId === id ? readingOf(value) : []
    )
    const last = taken.at(-1)?.value
    metrics[id] = {
      unit,
      readings,
      reason:
        readings.length > 0
          ? null
          : redactLoopAttemptText(
              last?.kind === 'unknown' ? last.reason : 'the workspace state could not be identified'
            ),
      evidence: taken.map(({ seq }) => seq)
    }
  }
  return {
    version: 1,
    environment: sharedEnvironment(read.length > 0 ? read : tried),
    doubts: [
      ...(state.input === null ? (['workspace-unknown'] as const) : []),
      ...(state.protectedPathHits.length > 0 ? (['protected-paths'] as const) : []),
      ...(state.uncheckedAttempt ? (['attempt-unfinished'] as const) : [])
    ],
    metrics
  }
}
