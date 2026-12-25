import { comparedMetrics, type AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopObservation } from './adaptive-observation'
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

/** The part of a checkpoint's measures its evidence proves; null for a goal without trade-offs. */
export function checkpointMeasures(
  adaptive: AdaptiveLoopConfig,
  observations: readonly LoopObservation[],
  state: { input: string | null; protectedPathHits: readonly string[]; uncheckedAttempt: boolean }
): Omit<CheckpointMeasures, 'sameFilesAs' | 'spendingIsKnown'> | null {
  const compared = comparedMetrics(adaptive.objective)
  if (compared.length === 0) {
    return null
  }
  const tried = observations.filter(({ signalId }) => compared.some(({ id }) => id === signalId))
  const read = tried.filter(
    ({ input, value }) => state.input !== null && input !== null && value.kind === 'reading'
  )
  const metrics: CheckpointMeasures['metrics'] = {}
  for (const { id, unit } of compared) {
    const taken = tried.filter(({ signalId }) => signalId === id)
    if (taken.length === 0) {
      continue
    }
    const readings = read.flatMap(({ signalId, value }) =>
      signalId === id && value.kind === 'reading' ? [value.value] : []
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
