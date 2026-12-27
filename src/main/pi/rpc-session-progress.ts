/**
 * Session wiring for Pi progress recovery (FAB-53): progress-mode resolution, per-session
 * verified checkpoint baselines, and boundary ingestion into the progress observer.
 * Host-verified outcomes only; unknown stays unknown, and nothing here starts a turn.
 */
import type { PiProgressGuardState, PiProgressMode } from './rpc-progress-recovery'
import type { ProviderTimelineEvent } from '../native-chat/agent-session-timeline/provider-timeline-event'
import {
  normalizeObjectiveAllowedPath,
  normalizeObjectiveAllowedPaths
} from '../../shared/pi-candidate-checkpoint'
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
  /** Host-observed scope of the changed paths behind this snapshot; absent reads as unknown. */
  scope?: PiScopeEvidence
}

/**
 * How the host-observed changed paths relate to the objective: counts only, never paths.
 * `required` is true only when the owner set allowed paths for this objective: then an
 * unverified scope suppresses a gain. When nobody set a scope, the verdict stays unknown
 * and the independently verified check improvement counts exactly as before scope evidence
 * existed, with no scope claim made either way.
 */
export type PiScopeEvidence = {
  verdict: 'in-scope' | 'out-of-scope' | 'unknown'
  reason: string
  changedCount: number
  outsideCount: number
  required: boolean
}

/** One host-observed changed path behind a snapshot, as the candidate preview reports it. */
export type PiScopeFile = {
  path: string
  change: string
  owner: string
  state: string
}

export function unknownScopeEvidence(reason: string, required = false): PiScopeEvidence {
  return { verdict: 'unknown', reason, changedCount: 0, outsideCount: 0, required }
}

/**
 * Judges host-observed changed paths against the owner's explicit allowed paths for this
 * exact objective. Only paths the host itself observed changed since the objective's
 * candidate may be judged here. Ambiguity always wins over a definite verdict: an unknown
 * owner, a structural change, a name the host cannot attribute to a workspace path, or a
 * create+remove pair that may be a rename (even one crossing the allowed boundary) stays
 * unknown. Only attributed, well-formed paths outside the allowed set are confirmed
 * out-of-scope. With no allowed set, nothing is required and no scope is claimed.
 */
export function judgeCheckpointScope(
  allowedPaths: readonly string[] | undefined,
  files: readonly PiScopeFile[]
): PiScopeEvidence {
  const allowed =
    allowedPaths === undefined ? undefined : normalizeObjectiveAllowedPaths(allowedPaths)
  if (allowed === null) {
    return {
      ...unknownScopeEvidence('allowed-paths-invalid', true),
      changedCount: files.length
    }
  }
  if (allowed === undefined || allowed.length === 0) {
    return { ...unknownScopeEvidence('scope-unset'), changedCount: files.length }
  }
  if (files.length === 0) {
    return unknownScopeEvidence('no-changed-files', true)
  }
  if (files.some((file) => file.state === 'blocked')) {
    return { ...unknownScopeEvidence('structural-change', true), changedCount: files.length }
  }
  if (files.some((file) => file.owner !== 'pi')) {
    return {
      ...unknownScopeEvidence('changed-by-unknown-owner', true),
      changedCount: files.length
    }
  }
  if (files.some((file) => normalizeObjectiveAllowedPath(file.path) === null)) {
    return { ...unknownScopeEvidence('unattributable-path', true), changedCount: files.length }
  }
  const hasCreate = files.some((file) => file.change === 'create')
  const hasRemove = files.some((file) => file.change === 'remove')
  if (hasCreate && hasRemove) {
    return { ...unknownScopeEvidence('possible-rename', true), changedCount: files.length }
  }
  const outsideCount = files.filter((file) => {
    const normalized = normalizeObjectiveAllowedPath(file.path)
    return (
      normalized !== null &&
      !allowed.some((entry) => normalized === entry || normalized.startsWith(`${entry}/`))
    )
  }).length
  if (outsideCount > 0) {
    return {
      verdict: 'out-of-scope',
      reason: 'outside-allowed-paths',
      changedCount: files.length,
      outsideCount,
      required: true
    }
  }
  return {
    verdict: 'in-scope',
    reason: 'within-allowed-paths',
    changedCount: files.length,
    outsideCount: 0,
    required: true
  }
}

/**
 * Verified delta against the baseline under the same objective. `commit` advances the
 * baseline and reports whether it installed: it is called by ingestion only after live
 * validation, and is a no-op once a newer read or a reset has superseded this one.
 */
export type PiCheckpointDelta = {
  /** Outcome delta after scope gating: an improvement without in-scope evidence is unknown. */
  delta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  /** The pre-scope outcome delta, so a scope-suppressed gain can be reported as such. */
  outcome?: 'improved' | 'unchanged' | 'worse' | 'unknown'
  scope?: PiScopeEvidence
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
      const scope = snap.scope ?? unknownScopeEvidence('scope-unavailable')
      if (
        baseline === null ||
        baseline.reference === snap.reference ||
        baseline.objective !== snap.objective
      ) {
        return {
          delta: 'unknown',
          outcome: 'unknown',
          scope,
          reference: snap.reference,
          snapshot: snap,
          commit
        }
      }
      const outcome = compareSnapshots(baseline, snap)
      return {
        delta:
          outcome === 'improved' && scope.required && scope.verdict !== 'in-scope'
            ? 'unknown'
            : outcome,
        outcome,
        scope,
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
export type PiCheckpointIngestOutcome = {
  noted: boolean
  /** The check outcome improved but scope evidence did not confirm it in-scope. */
  suppressedGainScope: PiScopeEvidence | null
  /** Confirmed out-of-scope work with unchanged or failed checks: recorded, never a gain. */
  outsideScope: PiScopeEvidence | null
  reference: string
}

export function ingestCheckpointDelta(
  observer: PiCheckpointObserver,
  guard: PiProgressGuardState | null,
  scope: string,
  mode: PiProgressMode,
  at: number
): PiCheckpointIngestOutcome {
  const checkpoint = guard?.checkpoint
  const empty: PiCheckpointIngestOutcome = {
    noted: false,
    suppressedGainScope: null,
    outsideScope: null,
    reference: checkpoint?.reference ?? ''
  }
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
    return empty
  }
  const installed = checkpoint.commit?.() ?? true
  if (!installed) {
    return empty
  }
  const evidence = checkpoint.scope ?? unknownScopeEvidence('scope-unavailable')
  const outcomeDelta = checkpoint.outcome ?? checkpoint.delta
  if (checkpoint.delta === 'improved' && evidence.required && evidence.verdict !== 'in-scope') {
    return {
      noted: false,
      suppressedGainScope: evidence,
      outsideScope: null,
      reference: checkpoint.reference
    }
  }
  if (outcomeDelta === 'improved' && checkpoint.delta === 'unknown' && evidence.required) {
    return {
      noted: false,
      suppressedGainScope: evidence,
      outsideScope: null,
      reference: checkpoint.reference
    }
  }
  const outsideScope =
    evidence.required &&
    evidence.verdict === 'out-of-scope' &&
    (outcomeDelta === 'unchanged' || outcomeDelta === 'worse')
      ? evidence
      : null
  if (checkpoint.delta !== 'unknown') {
    return {
      noted: observer.noteCheckpointDelta(checkpoint.delta, checkpoint.reference, at),
      suppressedGainScope: null,
      outsideScope,
      reference: checkpoint.reference
    }
  }
  return { ...empty, outsideScope }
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
