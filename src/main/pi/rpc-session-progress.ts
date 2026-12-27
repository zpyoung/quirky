/**
 * Session wiring for Pi progress recovery (FAB-53): progress-mode resolution, per-session
 * verified checkpoint baselines, and boundary ingestion into the progress observer.
 * Host-verified outcomes only; unknown stays unknown, and nothing here starts a turn.
 */
import type { PiProgressGuardState, PiProgressMode } from './rpc-progress-recovery'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import { sha256 } from '../../shared/sha256'

/** One required check identity in a snapshot: host-judged outcome plus its evidence ref. */
export type PiCheckOutcome = {
  id: string
  status: 'passed' | 'failed' | 'unknown'
  evidence: string
}

/**
 * One host-verified snapshot for a session: like-for-like required identities judged on
 * the current tree under one objective revision. Drops or adds change the identity set,
 * and a different objective is never compared against this baseline.
 */
export type PiCheckpointSnapshot = {
  objective: string
  reference: string
  outcomes: readonly PiCheckOutcome[]
}

/**
 * Verified delta against the baseline under the same objective. `commit` advances the
 * baseline and reports whether it installed: it is called by ingestion only after live
 * validation, and is a no-op once a newer read or a reset has superseded this one.
 */
export type PiCheckpointDelta = {
  delta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  reference: string
  snapshot?: PiCheckpointSnapshot
  commit?: () => boolean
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

function compareSnapshots(
  prev: PiCheckpointSnapshot,
  snap: PiCheckpointSnapshot
): PiCheckpointDelta['delta'] {
  const before = new Map(prev.outcomes.map((outcome) => [outcome.id, outcome]))
  if (
    before.size !== snap.outcomes.length ||
    snap.outcomes.some((outcome) => !before.has(outcome.id))
  ) {
    return 'unknown'
  }
  let gain = false
  let regression = false
  let changed = false
  for (const outcome of snap.outcomes) {
    const prior = before.get(outcome.id)
    if (prior === undefined) {
      continue
    }
    if (prior.evidence !== outcome.evidence) {
      changed = true
    }
    if (prior.status === 'passed' && outcome.status === 'failed') {
      regression = true
    } else if (prior.status !== 'passed' && outcome.status === 'passed') {
      gain = true
    }
  }
  return regression ? 'worse' : gain ? 'improved' : changed ? 'unchanged' : 'unknown'
}

/**
 * The per-session baseline. `delta()` only peeks: it never advances the baseline, so a
 * stale or late read cannot consume evidence before the guard validates it. The ticket
 * and generation are captured before the await, so a reset, disable, or newer overlapping
 * read during the pending read rejects the late completion entirely, including a late
 * null, which must not erase a newer baseline. Baselines expire on a missing snapshot,
 * a disabled read, and reset; a changed requirement set or objective adopts only through
 * a validated commit of an unknown delta.
 */
export function createCheckpointDeltaTracker(
  deps: { checkpointSnapshot?: (sessionId: string) => Promise<PiCheckpointSnapshot | null> },
  sessionId: string
) {
  const source = deps.checkpointSnapshot
  let baseline: PiCheckpointSnapshot | null = null
  let generation = 0
  let sequence = 0
  const reset = (): void => {
    baseline = null
    generation += 1
  }
  return {
    reset,
    async delta(enabled = true): Promise<PiCheckpointDelta | null> {
      if (!enabled) {
        reset()
        return null
      }
      if (source === undefined) {
        return null
      }
      const ticket = ++sequence
      const seen = generation
      let snap: PiCheckpointSnapshot | null = null
      try {
        snap = await source(sessionId)
      } catch {
        snap = null
      }
      if (ticket !== sequence || generation !== seen) {
        return null
      }
      if (snap === null || snap.reference === '' || snap.outcomes.length === 0) {
        reset()
        return null
      }
      const commit = (): boolean => {
        if (ticket !== sequence || generation !== seen) {
          return false
        }
        baseline = snap
        return true
      }
      if (
        baseline === null ||
        baseline.reference === snap.reference ||
        baseline.objective !== snap.objective
      ) {
        return { delta: 'unknown', reference: snap.reference, snapshot: snap, commit }
      }
      return {
        delta: compareSnapshots(baseline, snap),
        reference: snap.reference,
        snapshot: snap,
        commit
      }
    }
  }
}

/**
 * Ingests one verified checkpoint delta after live validation: not stopped, mode and
 * scope still current. A validated read commits its snapshot as the new baseline even
 * when the delta is unknown (adopting a changed requirement set or objective); the
 * observer is noted only when that commit installed this read, so an out-of-order
 * completion can neither move the baseline nor emit progress.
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
    checkpoint.reference === '' ||
    guard.stopped ||
    guard.mode !== mode ||
    guard.scope !== scope ||
    observer.objectiveScope() !== scope
  ) {
    return
  }
  const installed = checkpoint.commit?.() ?? true
  if (installed && checkpoint.delta !== 'unknown') {
    observer.noteCheckpointDelta(checkpoint.delta, checkpoint.reference, at)
  }
}

/** The slice of the timeline lane progress announcements are routed through. */
export type ProgressObservationLane = {
  readonly openTurnId: string | null
  apply: (events: readonly ProviderTimelineEvent[]) => void
}

/**
 * Observer announcements: a transient activity while a turn is open, and a journaled
 * conversation status item after the turn ends, where activity events are dropped
 * (`no-turn`). Boundary-time observations such as verified recoveries land after the
 * turn closes, so without the status item they would never surface at all.
 */
export function progressObservationAnnounce(
  lane: ProgressObservationLane,
  mode: () => PiProgressMode
): (text: string) => void {
  return (text) => {
    if (mode() === 'off') {
      return
    }
    if (lane.openTurnId !== null) {
      lane.apply([{ type: 'activity', text }])
      return
    }
    const short = Array.from(sha256(new TextEncoder().encode(text)), (byte) =>
      byte.toString(16).padStart(2, '0')
    )
      .join('')
      .slice(0, 16)
    lane.apply([
      {
        type: 'item.update',
        item: `progress-observation:${short}`,
        scope: 'conversation',
        body: { kind: 'status', text }
      }
    ])
  }
}
