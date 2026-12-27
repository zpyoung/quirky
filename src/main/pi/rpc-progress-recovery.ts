import {
  PROGRESS_MATCHER_THRESHOLDS,
  type ProgressFinding
} from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../../shared/sha256'
import type { JsonlRpcRecord } from '../jsonl-rpc/peer'
import type { PiRpcProgressObserver } from './rpc-progress-observer'

/**
 * How far a Pi chat lets progress recovery go. `off` retains no observation at all, `observe`
 * only announces stalls, `advise` shows one reversible guidance note per evidence revision at
 * a turn boundary, and `recover` climbs a bounded ladder past advice. No mode starts a turn,
 * spends on a model call, or restores anything by itself: every rung is shown on the existing
 * activity surface for the person in the chat to act on, dismiss, or switch off. Guidance
 * shown at a boundary is also held as the single pending reservation `prepareGuidance`
 * may reserve for the next established continuation send; recovery never sends on its own.
 */
export type PiProgressMode = 'off' | 'observe' | 'advise' | 'recover'

export type PiProgressDecision = {
  kind: 'displayed' | 'offered' | 'preview' | 'fallback' | 'suppressed' | 'consumed'
  step: string
  reason: string
  pattern: string | null
  key: string | null
  at: number
}
export type PreparedProgressGuidance = {
  /** The guidance text to prepend to the continuation frame. */
  text: string
  /** Reservation identity: commit and release only apply to the current reservation. */
  token: string
}

export type PiProgressGuidanceControl = {
  prepareGuidance: PiRpcProgressRecovery['prepareGuidance']
  commitGuidance: PiRpcProgressRecovery['commitGuidance']
  releaseGuidance: PiRpcProgressRecovery['releaseGuidance']
}

export type PiProgressBoundaryContext = {
  working: boolean
  stopped: boolean
  ended: boolean
  compacting: boolean
}

/** Live eligibility, re-read around every async surface lookup before anything is announced. */
export type PiProgressGuardState = {
  stopped: boolean
  mode: PiProgressMode
  scope: string
  /** Null when verification state is unavailable or transiently unreadable: suppress. */
  verificationPending: boolean | null
  /** Live turn state at the guard read; absent on older hosts, read as not so. */
  ended?: boolean
  working?: boolean
  compacting?: boolean
}

export type PiRpcProgressRecoveryOptions = {
  observer: PiRpcProgressObserver
  /** Read at every boundary, so turning advice off stops the next suggestion at once. */
  mode: PiProgressMode | (() => PiProgressMode)
  /** Says a decision in plain words on the existing activity surface. */
  announce: (text: string) => void
  /**
   * Re-reads stop, mode, objective scope and pending verification from the owning session.
   * Consulted before acting and again after async lookups; a mismatch suppresses the
   * announcement as stale without advancing the ladder.
   */
  guard?: () => Promise<PiProgressGuardState>
  /** Whether an independent consult surface is installed on this host; absent means unknown. */
  consultAvailable?: () => boolean | Promise<boolean>
  /**
   * Real candidate-checkpoint preview text from the guarded candidate surface (#1713), looked
   * up under the stable objective revision; null when no candidate is recorded there.
   */
  checkpointPreview?: () => Promise<string | null>
  /**
   * Prior session evidence lines (journal texts) that may carry `progress-guidance:` markers
   * from an earlier generation of this same session, so reconnects cannot re-act on the
   * identical evidence. Read once, lazily, at the first boundary that needs it.
   */
  priorEvidence?: () => Iterable<string>
  now?: () => number
  cooldownMs?: number
  maxGuidancePerObjective?: number
}

const DEFAULT_COOLDOWN_MS = 60_000
const DEFAULT_MAX_GUIDANCE_PER_OBJECTIVE = 3
const DECISION_LIMIT = 128
const LADDER = ['advice', 'alternative', 'consult', 'fresh-context', 'restore'] as const
const GUIDANCE_STEPS: Record<string, boolean> = { advice: true, alternative: true }

const PATTERN_TEXT: Record<ProgressFinding['pattern'], string> = {
  'identical-failure-retry': 'the same command keeps failing the same way',
  'unchanged-read': 'the same content was read again without changes',
  alternation: 'work keeps switching back and forth between approaches',
  'spend-without-gain': 'spend is growing without a verified gain',
  'overlapping-delegation': 'overlapping delegations are running on the same input',
  regression: 'the result got worse after a gain'
}

const NEXT_STEP: Record<string, string> = {
  advice:
    'Try a different approach instead of repeating this one. If a check is still running, wait for its result first.',
  alternative:
    'Change one thing about the approach — the files involved, the command, or what you compare against — and see whether the failure changes.'
}

const CONSULT_OFFER =
  'Progress recovery: an independent consult is available in this chat if you want a second view. Ask for a consult and it starts through the consult surface; recovery sent nothing.'
const CONSULT_UNAVAILABLE =
  'Progress recovery: no consult surface is installed on this host, so recovery sticks to the advice shown here.'
const FRESH_CONTEXT_OFFER =
  'Progress recovery: a fresh context is available without ending this chat — compact this chat context from the chat menu when you are ready. Recovery will not compact it for you.'
const NO_CHECKPOINT =
  'Progress recovery: no candidate checkpoint is recorded for this objective yet, so there is nothing to preview or restore.'
const CHECKPOINT_SURFACE_UNAVAILABLE =
  'Progress recovery: checkpoint preview is not available on this host surface.'

function digestHex(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

function thresholdOf(pattern: ProgressFinding['pattern']): number {
  if (pattern === 'identical-failure-retry') {
    return PROGRESS_MATCHER_THRESHOLDS.identicalFailures
  }
  if (pattern === 'unchanged-read') {
    return PROGRESS_MATCHER_THRESHOLDS.unchangedReads
  }
  return 3
}

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 } as const

/**
 * The one delivery owner for Pi progress guidance and bounded recovery (FAB-56, FAB-77). It
 * revalidates matcher evidence at each idle turn boundary and shows at most one note per
 * evidence revision: the ladder only advances when the evidence itself changes, never merely
 * because a later boundary arrives. Pending verification suppresses guidance outright, and
 * eligibility is re-read after every async surface lookup so a stop, a mode change, pending
 * verification, or a new user instruction landing mid-lookup suppresses the announcement as
 * stale without advancing. Dedupe survives reconnects through the guidance markers already
 * written into the session journal, and overlapping boundaries cannot double-act.
 */
export class PiRpcProgressRecovery {
  private readonly actedDigests = new Set<string>()
  private readonly lastActedByFinding = new Map<string, string>()
  private readonly stepByFinding = new Map<string, number>()
  private readonly decisionsList: PiProgressDecision[] = []
  /** The one guidance reservation a later already-authorized send may consume. */
  private pending: {
    text: string
    step: string
    key: string
    scope: string
    generation: number
    finding: ProgressFinding
    reservedToken: string | null
  } | null = null
  private reservationCounter = 0
  private trackedScope: string | null = null
  private guidanceThisObjective = 0
  private lastActionAt: number | null = null
  private busy = false
  private seeded = false
  private generation = 0
  private lastMode: PiProgressMode = this.mode()

  constructor(private readonly options: PiRpcProgressRecoveryOptions) {}

  clearPending(): void {
    this.pending = null
    this.generation += 1
  }

  /** A new user request ends the old window: its guidance allowance and cooldown start over. */
  newObjective(): void {
    this.clearPending()
    this.trackedScope = null
    this.guidanceThisObjective = 0
    this.lastActionAt = null
  }

  syncMode(): void {
    const mode = this.mode()
    if (mode !== this.lastMode) {
      this.lastMode = mode
      this.clearPending()
    }
  }

  decisions = (): PiProgressDecision[] => this.decisionsList.map((decision) => ({ ...decision }))

  private mode(): PiProgressMode {
    return typeof this.options.mode === 'function' ? this.options.mode() : this.options.mode
  }

  private now = (): number => this.options.now?.() ?? Date.now()

  private record(
    kind: PiProgressDecision['kind'],
    step: string,
    reason: string,
    finding: ProgressFinding | null,
    key: string | null
  ): PiProgressDecision {
    const decision: PiProgressDecision = {
      kind,
      step,
      reason,
      pattern: finding?.pattern ?? null,
      key,
      at: this.now()
    }
    this.decisionsList.push(decision)
    if (this.decisionsList.length > DECISION_LIMIT) {
      this.decisionsList.shift()
    }
    return decision
  }

  private keyOf(finding: ProgressFinding): string {
    return digestHex(
      JSON.stringify([
        finding.scope,
        finding.pattern,
        finding.attempts,
        finding.count,
        finding.lastIndex,
        finding.firstIndex
      ])
    )
  }

  private marker = (short: string): string => ` [progress-guidance:${short}]`

  /** Seeds acted digests from guidance markers an earlier generation left in the journal. */
  private seedPrior(): void {
    if (this.seeded) {
      return
    }
    this.seeded = true
    try {
      for (const line of this.options.priorEvidence?.() ?? []) {
        for (const match of line.matchAll(/progress-guidance:([0-9a-f]{16})/g)) {
          if (match[1]) {
            this.actedDigests.add(match[1])
          }
        }
      }
    } catch {
      // Prior evidence is a dedupe aid, never a reason to break the chat it watches.
    }
  }

  private strongest(scope: string): ProgressFinding | null {
    const candidates = this.options.observer
      .findings()
      .filter(
        (finding) =>
          finding.scope === scope &&
          finding.status === 'open' &&
          CONFIDENCE_RANK[finding.confidence] >= CONFIDENCE_RANK.medium &&
          finding.count >= thresholdOf(finding.pattern)
      )
    candidates.sort(
      (a, b) =>
        CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] ||
        b.count - a.count ||
        a.firstIndex - b.firstIndex
    )
    return candidates[0] ?? null
  }

  private guidanceText(step: string, finding: ProgressFinding, short: string): string {
    return `Progress guidance: ${PATTERN_TEXT[finding.pattern]} (${finding.count} times). ${NEXT_STEP[step] ?? NEXT_STEP.advice}${this.marker(short)}`
  }

  private async readGuard(): Promise<PiProgressGuardState | null> {
    if (this.options.guard === undefined) {
      return null
    }
    return this.options.guard().catch(() => ({
      stopped: false,
      mode: 'off' as PiProgressMode,
      scope: '',
      verificationPending: null
    }))
  }

  /**
   * One actionable-boundary pass. Returns the decision taken; every suppression is recorded
   * with its reason, overlapping calls are refused while one is in flight, and nothing here
   * throws into the chat it watches or starts a turn of its own.
   */
  async atBoundary(context: PiProgressBoundaryContext): Promise<PiProgressDecision> {
    if (this.busy) {
      return this.record('suppressed', 'none', 'boundary_in_progress', null, null)
    }
    this.busy = true
    try {
      return await this.decide(context)
    } catch {
      return this.record('suppressed', 'none', 'internal_error', null, null)
    } finally {
      this.busy = false
    }
  }
  /**
   * Reserves the pending guidance for a caller-established same-objective continuation
   * send, or null. Never starts a turn: the caller already holds an authorized send and
   * proved continuation; without it this stays display-only. Preparing claims the single
   * reservation so a raced second send cannot take it; delivery commits only when it
   * actually attaches the text and releases otherwise. Fails closed: off/observe modes,
   * a changed scope or generation, and a stop drop the reservation; unknown or pending
   * verification keeps it unreserved while a live check or correction owns the turn.
   * The budget was charged at display; committing spends no more.
   */
  async prepareGuidance(frame: JsonlRpcRecord, continuation: boolean, guidanceByteBudget: number) {
    if (!continuation || frame.type !== 'prompt') {
      return null
    }
    const pending = this.pending
    if (pending === null) {
      return null
    }
    if (pending.reservedToken !== null) {
      this.record('suppressed', pending.step, 'already_reserved', pending.finding, pending.key)
      return null
    }
    if (this.busy) {
      this.record('suppressed', pending.step, 'boundary_in_progress', pending.finding, pending.key)
      return null
    }
    const mode = this.mode()
    if (mode === 'off' || mode === 'observe') {
      this.pending = null
      this.record(
        'suppressed',
        pending.step,
        mode === 'off' ? 'mode_off' : 'observe_mode',
        pending.finding,
        pending.key
      )
      return null
    }
    if (
      this.generation !== pending.generation ||
      this.options.observer.objectiveScope() !== pending.scope
    ) {
      this.pending = null
      this.record('suppressed', pending.step, 'stale_scope', pending.finding, pending.key)
      return null
    }
    if (this.options.guard === undefined) {
      this.pending = null
      this.record(
        'suppressed',
        pending.step,
        'verification_unavailable',
        pending.finding,
        pending.key
      )
      return null
    }
    const guard = await this.readGuard()
    if (guard === null) {
      return null
    }
    if (this.pending !== pending) {
      return null
    }
    if (guard.stopped) {
      this.pending = null
      this.record('suppressed', pending.step, 'stop_requested', pending.finding, pending.key)
      return null
    }
    if (guard.mode !== mode) {
      this.pending = null
      this.record('suppressed', pending.step, 'stale_after_lookup', pending.finding, pending.key)
      return null
    }
    if (guard.scope !== pending.scope) {
      this.pending = null
      this.record('suppressed', pending.step, 'stale_scope', pending.finding, pending.key)
      return null
    }
    if (this.trackedScope !== pending.scope) {
      this.pending = null
      this.record('suppressed', pending.step, 'stale_scope', pending.finding, pending.key)
      return null
    }
    if (guard.ended === true) {
      this.pending = null
      this.record('suppressed', pending.step, 'session_ended', pending.finding, pending.key)
      return null
    }
    if (guard.working === true) {
      this.record('suppressed', pending.step, 'pending_work', pending.finding, pending.key)
      return null
    }
    if (guard.compacting === true) {
      this.record('suppressed', pending.step, 'already_compacting', pending.finding, pending.key)
      return null
    }
    if (guard.verificationPending === true) {
      this.record('suppressed', pending.step, 'verification_pending', pending.finding, pending.key)
      return null
    }
    if (guard.verificationPending === null) {
      this.record(
        'suppressed',
        pending.step,
        'verification_unavailable',
        pending.finding,
        pending.key
      )
      return null
    }
    // Byte budget from delivery's remaining cap: oversize text declines without
    // consuming, so a smaller later frame may still carry it. The factor covers JSON
    // escaping of the prepended text; delivery rechecks the exact guided size.
    if (Buffer.byteLength(pending.text) * 2 + 16 > guidanceByteBudget) {
      this.record('suppressed', pending.step, 'guidance_too_large', pending.finding, pending.key)
      return null
    }
    this.reservationCounter += 1
    pending.reservedToken = `${pending.key}:${this.reservationCounter}`
    return { text: pending.text, token: pending.reservedToken }
  }

  /** Commits a prepared reservation delivery actually attached; stale tokens no-op. */
  commitGuidance(prepared: PreparedProgressGuidance): void {
    if (this.pending === null || this.pending.reservedToken !== prepared.token) {
      return
    }
    const pending = this.pending
    this.pending = null
    this.record('consumed', pending.step, 'consumed_for_next_turn', pending.finding, pending.key)
  }

  /** Releases a prepared reservation delivery did not attach; it stays available. */
  releaseGuidance(prepared: PreparedProgressGuidance): void {
    if (this.pending?.reservedToken === prepared.token) {
      this.pending.reservedToken = null
    }
  }

  private async decide(context: PiProgressBoundaryContext): Promise<PiProgressDecision> {
    const generation = this.generation
    const mode = this.mode()
    if (mode === 'off') {
      return this.record('suppressed', 'none', 'mode_off', null, null)
    }
    if (context.ended) {
      return this.record('suppressed', 'none', 'session_ended', null, null)
    }
    if (context.stopped) {
      return this.record('suppressed', 'none', 'stop_requested', null, null)
    }
    if (context.working || this.options.observer.openCalls() > 0) {
      return this.record('suppressed', 'none', 'pending_work', null, null)
    }
    const scope = this.options.observer.objectiveScope()
    if (scope !== this.trackedScope) {
      this.trackedScope = scope
      this.guidanceThisObjective = 0
      this.lastActionAt = null
    }
    this.seedPrior()
    const finding = this.strongest(scope)
    if (!finding) {
      return this.record('suppressed', 'none', 'no_verified_finding', null, null)
    }
    if (mode === 'observe') {
      return this.record('suppressed', 'none', 'observe_mode', finding, this.keyOf(finding))
    }
    const findingKey = `${scope}:${finding.pattern}`
    const stepIndex = Math.min(this.stepByFinding.get(findingKey) ?? 0, LADDER.length - 1)
    const step = LADDER[stepIndex]
    const key = this.keyOf(finding)
    const short = key.slice(0, 16)
    // The ladder never advances on identical evidence: acting again needs new evidence first.
    if (this.lastActedByFinding.get(findingKey) === key || this.actedDigests.has(short)) {
      this.lastActedByFinding.set(findingKey, key)
      return this.record('suppressed', step, 'evidence_unchanged', finding, key)
    }
    // Pending verification (check plan, CI, or an active correction) suppresses guidance
    // outright; the ladder does not advance while it stands.
    const guardStart = await this.readGuard()
    if (guardStart?.verificationPending === null) {
      return this.record('suppressed', step, 'verification_unavailable', finding, key)
    }
    if (guardStart?.verificationPending === true) {
      return this.record('suppressed', step, 'verification_pending', finding, key)
    }
    if (
      guardStart !== null &&
      (guardStart.stopped || guardStart.mode !== mode || guardStart.scope !== scope)
    ) {
      return this.record('suppressed', step, 'stale_after_lookup', finding, key)
    }
    const cooldownMs = this.options.cooldownMs ?? DEFAULT_COOLDOWN_MS
    if (this.lastActionAt !== null && this.now() - this.lastActionAt < cooldownMs) {
      return this.record('suppressed', step, 'cooldown', finding, key)
    }
    if (mode === 'advise' && step !== 'advice') {
      return this.record('suppressed', step, 'advice_already_given', finding, key)
    }
    if (step === 'fresh-context' && context.compacting) {
      return this.record('suppressed', step, 'already_compacting', finding, key)
    }
    if (
      GUIDANCE_STEPS[step] === true &&
      this.guidanceThisObjective >=
        (this.options.maxGuidancePerObjective ?? DEFAULT_MAX_GUIDANCE_PER_OBJECTIVE)
    ) {
      return this.record('suppressed', step, 'guidance_limit', finding, key)
    }

    // Async surface lookups happen before anything is marked acted: stale completion must
    // not advance the ladder or burn the evidence revision.
    let consultAvailable = false
    if (step === 'consult' && this.options.consultAvailable !== undefined) {
      consultAvailable = await Promise.resolve(this.options.consultAvailable()).catch(() => false)
    }
    let preview: string | null | undefined
    if (step === 'restore') {
      preview =
        this.options.checkpointPreview === undefined
          ? undefined
          : await this.options.checkpointPreview().catch(() => null)
    }
    const guardAfter = await this.readGuard()
    let staleReason: string | null = null
    if (guardAfter?.verificationPending === true) {
      staleReason = 'verification_pending'
    } else if (guardAfter?.verificationPending === null) {
      staleReason = 'verification_unavailable'
    } else if (
      guardAfter !== null &&
      (guardAfter.stopped || guardAfter.mode !== mode || guardAfter.scope !== scope)
    ) {
      staleReason = 'stale_after_lookup'
    }
    if (this.generation !== generation) {
      staleReason ??= 'stale_after_lookup'
    }
    if (staleReason !== null) {
      return this.record('suppressed', step, staleReason, finding, key)
    }

    this.actedDigests.add(short)
    this.lastActedByFinding.set(findingKey, key)
    this.stepByFinding.set(findingKey, Math.min(stepIndex + 1, LADDER.length - 1))
    this.lastActionAt = this.now()

    if (GUIDANCE_STEPS[step] === true) {
      const text = this.guidanceText(step, finding, short)
      this.options.announce(text)
      // The one reservation: a later already-authorized send may carry this text once.
      // Newer displayed guidance supersedes it; offers and previews never reserve.
      this.pending = {
        text,
        step,
        key,
        scope,
        generation,
        finding: { ...finding },
        reservedToken: null
      }
      this.guidanceThisObjective += 1
      return this.record('displayed', step, 'shown', finding, key)
    }
    if (step === 'consult') {
      if (consultAvailable) {
        this.options.announce(`${CONSULT_OFFER}${this.marker(short)}`)
        return this.record('offered', step, 'consult_available', finding, key)
      }
      this.options.announce(`${CONSULT_UNAVAILABLE}${this.marker(short)}`)
      return this.record('fallback', step, 'consult_unavailable', finding, key)
    }
    if (step === 'fresh-context') {
      this.options.announce(`${FRESH_CONTEXT_OFFER}${this.marker(short)}`)
      return this.record('offered', step, 'fresh_context_available', finding, key)
    }
    // restore: a real preview from the guarded candidate surface, never an execution.
    if (preview === undefined) {
      this.options.announce(`${CHECKPOINT_SURFACE_UNAVAILABLE}${this.marker(short)}`)
      return this.record('fallback', step, 'checkpoint_surface_unavailable', finding, key)
    }
    if (preview !== null) {
      this.options.announce(
        `Progress recovery: ${preview}. Restoring needs your explicit decision through the checkpoint surface; nothing was restored.${this.marker(short)}`
      )
      return this.record('preview', step, 'checkpoint_preview', finding, key)
    }
    this.options.announce(`${NO_CHECKPOINT}${this.marker(short)}`)
    return this.record('fallback', step, 'no_checkpoint', finding, key)
  }
}
