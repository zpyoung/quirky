import {
  PROGRESS_MATCHER_THRESHOLDS,
  type ProgressFinding
} from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../../shared/sha256'
import type { PiRpcProgressObserver } from './rpc-progress-observer'

/**
 * How far a Pi chat lets progress recovery go. `off` collects nothing visible, `observe` only
 * announces, `advise` may send one reversible guidance prompt at a turn boundary, and `recover`
 * climbs a bounded ladder past advice. No mode acts without its setting, and no mode restores
 * or resets anything by itself.
 */
export type PiProgressMode = 'off' | 'observe' | 'advise' | 'recover'

export type PiProgressDecision = {
  kind: 'guidance' | 'fallback' | 'preview' | 'suppressed'
  step: string
  reason: string
  pattern: string | null
  key: string | null
  at: number
}

export type PiProgressBoundaryContext = {
  working: boolean
  stopped: boolean
  ended: boolean
}

export type PiProgressRecoveryOptions = {
  observer: PiRpcProgressObserver
  /** Read at every boundary, so turning advice off stops the next suggestion at once. */
  mode: PiProgressMode | (() => PiProgressMode)
  /** Says a decision in plain words on the existing activity surface. */
  announce: (text: string) => void
  /** Sends one guidance prompt through the chat's candidate RPC. Absent means display only. */
  deliver?: (text: string, key: string) => Promise<boolean>
  now?: () => number
  cooldownMs?: number
  maxDeliveriesPerObjective?: number
}

const DEFAULT_COOLDOWN_MS = 60_000
const DEFAULT_MAX_DELIVERIES_PER_OBJECTIVE = 3
const DECISION_LIMIT = 128
const LADDER = ['advice', 'alternative', 'consult', 'fresh-context', 'restore'] as const
const PROMPT_STEPS: Record<string, boolean> = { advice: true, alternative: true }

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

const UNAVAILABLE_TEXT: Record<string, string> = {
  consult:
    'Progress recovery: an independent consult is not available in this chat, so it sticks to advice. Nothing was sent anywhere else.',
  'fresh-context':
    'Progress recovery: a fresh context is not available here without ending this chat, so it sticks to advice. Nothing was started.'
}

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
 * revalidates matcher evidence at each idle turn boundary, delivers at most one reversible
 * prompt per evidence revision, and falls back to display whenever a capability is missing.
 * Destructive rungs are previews for a person's decision, never executions.
 */
export class PiRpcProgressRecovery {
  private readonly delivered = new Set<string>()
  private readonly stepByFinding = new Map<string, number>()
  private readonly decisionsList: PiProgressDecision[] = []
  private trackedScope: string | null = null
  private deliveriesThisObjective = 0
  private lastDeliveredAt: number | null = null

  constructor(private readonly options: PiProgressRecoveryOptions) {}

  /** A new user request ends the old window: its delivery allowance and ladder start over. */
  newObjective(): void {
    this.trackedScope = null
    this.deliveriesThisObjective = 0
  }

  decisions(): PiProgressDecision[] {
    return this.decisionsList.map((decision) => ({ ...decision }))
  }

  private mode(): PiProgressMode {
    return typeof this.options.mode === 'function' ? this.options.mode() : this.options.mode
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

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

  private guidanceText(step: string, finding: ProgressFinding): string {
    return `Progress guidance: ${PATTERN_TEXT[finding.pattern]} (${finding.count} times). ${NEXT_STEP[step] ?? NEXT_STEP.advice}`
  }

  /**
   * One actionable-boundary pass. Returns the decision taken; every suppression is recorded
   * with its reason, and nothing here throws into the chat it watches.
   */
  async atBoundary(context: PiProgressBoundaryContext): Promise<PiProgressDecision> {
    try {
      return await this.decide(context)
    } catch {
      return this.record('suppressed', 'none', 'internal_error', null, null)
    }
  }

  private async decide(context: PiProgressBoundaryContext): Promise<PiProgressDecision> {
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
      this.deliveriesThisObjective = 0
    }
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
    const deliveredKey = `${key}:${step}`
    if (this.delivered.has(deliveredKey)) {
      return this.record('suppressed', step, 'already_delivered', finding, key)
    }
    const cooldownMs = this.options.cooldownMs ?? DEFAULT_COOLDOWN_MS
    if (
      this.lastDeliveredAt !== null &&
      this.now() - this.lastDeliveredAt < cooldownMs &&
      this.deliveriesThisObjective > 0
    ) {
      return this.record('suppressed', step, 'cooldown', finding, key)
    }
    if (mode === 'advise' && step !== 'advice') {
      return this.record('suppressed', step, 'advice_already_given', finding, key)
    }
    if (
      PROMPT_STEPS[step] === true &&
      this.deliveriesThisObjective >=
        (this.options.maxDeliveriesPerObjective ?? DEFAULT_MAX_DELIVERIES_PER_OBJECTIVE)
    ) {
      return this.record('suppressed', step, 'delivery_limit', finding, key)
    }

    this.delivered.add(deliveredKey)
    this.stepByFinding.set(findingKey, Math.min(stepIndex + 1, LADDER.length - 1))
    this.lastDeliveredAt = this.now()

    if (step === 'restore') {
      this.options.announce(
        'Progress recovery needs your decision here: restoring earlier work would undo files, so nothing was restored. Tell the chat what to try instead, or revert by hand.'
      )
      return this.record('preview', step, 'approval_required', finding, key)
    }
    if (PROMPT_STEPS[step] !== true) {
      this.options.announce(UNAVAILABLE_TEXT[step])
      return this.record('fallback', step, 'capability_unavailable', finding, key)
    }
    const text = this.guidanceText(step, finding)
    const deliveredPrompt = this.options.deliver
      ? await this.options.deliver(text, key).catch(() => false)
      : false
    this.deliveriesThisObjective += 1
    if (deliveredPrompt) {
      this.options.announce(
        `Progress guidance sent at a turn boundary: ${PATTERN_TEXT[finding.pattern]} (${finding.count} times).`
      )
      return this.record('guidance', step, 'delivered', finding, key)
    }
    this.options.announce(`${text} (shown here only; no prompt could be sent.)`)
    return this.record('fallback', step, 'delivery_unavailable', finding, key)
  }
}
