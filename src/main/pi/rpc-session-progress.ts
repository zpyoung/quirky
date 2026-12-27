/**
 * Session wiring for Pi progress recovery (FAB-53): progress-mode resolution, per-session
 * verified checkpoint baselines, and boundary ingestion into the progress observer.
 * Host-verified outcomes only; unknown stays unknown, and nothing here starts a turn.
 */
import type { PiProgressGuardState, PiProgressMode } from './rpc-progress-recovery'

/** One host-verified check-outcome snapshot for a session, read only at a boundary. */
export type PiCheckpointSnapshot = { reference: string; passed: number; failed: number }

/** Verified delta against the previous snapshot baseline; unknown fabricates no gain. */
export type PiCheckpointDelta = {
  delta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  reference: string
}

export type PiCheckpointObserver = {
  objectiveScope: () => string
  noteCheckpointDelta: (
    delta: 'improved' | 'unchanged' | 'worse',
    reference: string,
    at: number
  ) => boolean
}

/** Reads the opt-in progress mode from session deps; off unless explicitly enabled. */
export function resolvePiProgressMode(deps: {
  progressMode?: PiProgressMode | (() => PiProgressMode)
  progressObservation?: boolean | (() => boolean)
}): PiProgressMode {
  if (typeof deps.progressMode === 'function') {
    return deps.progressMode()
  }
  if (deps.progressMode !== undefined) {
    return deps.progressMode
  }
  if (typeof deps.progressObservation === 'function') {
    return deps.progressObservation() ? 'observe' : 'off'
  }
  return deps.progressObservation === true ? 'observe' : 'off'
}

/**
 * The per-session baseline: a delta is computed against the previous snapshot this
 * session read at a boundary, never from agent claims.
 */
export function createCheckpointDeltaTracker(
  deps: { checkpointSnapshot?: (sessionId: string) => Promise<PiCheckpointSnapshot | null> },
  sessionId: string
) {
  const source = deps.checkpointSnapshot
  let baseline: PiCheckpointSnapshot | null = null
  return {
    reset(): void {
      baseline = null
    },
    async delta(): Promise<PiCheckpointDelta | null> {
      if (source === undefined) {
        return null
      }
      const snap = await source(sessionId).catch(() => null)
      if (snap === null || snap.reference === '') {
        return null
      }
      const prev = baseline
      baseline = snap
      if (prev === null || prev.reference === snap.reference) {
        return { delta: 'unknown', reference: snap.reference }
      }
      const delta =
        snap.failed > prev.failed || snap.passed < prev.passed
          ? 'worse'
          : snap.passed > prev.passed || snap.failed < prev.failed
            ? 'improved'
            : 'unchanged'
      return { delta, reference: snap.reference }
    }
  }
}

/**
 * Ingests one verified checkpoint delta after live validation: not stopped, mode and
 * scope still current. Anything else is stale and dropped; the observer dedupes by
 * reference, resets on objective change and emits nothing while disabled.
 */
export function ingestCheckpointDelta(
  observer: PiCheckpointObserver,
  guard: PiProgressGuardState | null,
  scope: string,
  mode: PiProgressMode,
  at: number
): void {
  const checkpoint = guard?.checkpoint
  if (
    guard === null ||
    checkpoint === undefined ||
    checkpoint === null ||
    checkpoint.delta === 'unknown' ||
    checkpoint.reference === '' ||
    guard.stopped ||
    guard.mode !== mode ||
    guard.scope !== scope ||
    observer.objectiveScope() !== scope
  ) {
    return
  }
  observer.noteCheckpointDelta(checkpoint.delta, checkpoint.reference, at)
}
