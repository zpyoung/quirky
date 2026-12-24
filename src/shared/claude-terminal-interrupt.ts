import { CLAUDE_IDLE, containsAgentSpinnerGlyph } from './agent-title-glyphs'
import type { AgentHookEventPayload } from './agent-hook-listener/listener-event'
import type { AgentStatus } from './agent-title-core'
import type { AgentStatusIpcPayload } from './agent-status-ipc-payload'

export type ClaudeTerminalEvidence =
  | { kind: 'input'; data: string }
  | { kind: 'title'; title: string; staleWorkingTitleClear?: boolean }
  /** Claude's OSC 7501 activity; null once it stops reporting. Its titles then carry no glyph. */
  | { kind: 'activity'; status: AgentStatus | null }
  | {
      kind: 'screen'
      lines: readonly string[]
      baseline: Pick<AgentStatusIpcPayload, 'receivedAt' | 'stateStartedAt' | 'observation'>
    }
  | { kind: 'reset' }

const TITLE_CONFIRMATION_WINDOW_MS = 5_000
// Why shorter: Claude reports idle as Escape lands; a later idle is likelier the turn finishing.
const ACTIVITY_CONFIRMATION_WINDOW_MS = 1_500

/** How long Claude may report OSC 7501 idle with no turn-boundary hook before the turn counts as
 *  cancelled. Claude sends no hook on a cancel; on a natural end its Stop runs within ~20 ms of `done`. */
export const CLAUDE_IDLE_FALLBACK_GRACE_MS = 5_000

// oxlint-disable-next-line no-control-regex -- kitty CSI-u reports the Escape key, not terminal text.
const KITTY_ESCAPE_RE = /^\x1b\[27(?:;1(?::([123]))?)?u$/

function escapeInputEvent(data: string): 'press' | 'repeat' | 'release' | null {
  if (data === '\x1b') {
    return 'press'
  }
  const match = KITTY_ESCAPE_RE.exec(data)
  if (!match) {
    return null
  }
  return match[1] === '3' ? 'release' : match[1] === '2' ? 'repeat' : 'press'
}

/** Each Escape adjudication step, recorded in the main trace log to diagnose missed interrupts. */
export type ClaudeInterruptTrackerDecision =
  | { decision: 'escape-armed' }
  | {
      decision: 'escape-dropped'
      gate:
        | 'row-ineligible'
        | 'not-working'
        | 'row-changed'
        | 'row-not-working'
        | 'main-agent-not-working'
    }
  | { decision: 'pending-cleared'; reason: 'busy-again' | 'row-changed' | 'expired' }
  | { decision: 'confirmed'; evidence: 'activity' | 'title' | 'idle-fallback' | 'transcript' }
  | { decision: 'transcript-checking' }
  | { decision: 'transcript-unconfirmed' }
  | { decision: 'idle-fallback-armed' }
  | { decision: 'idle-fallback-cancelled'; reason: 'busy-again' | 'row-changed' }

type Observation<Row> = {
  working: boolean
  workingRow?: Row
  pending?: { row: Row; at: number }
  idleFallback?: { row: Row; timer: ReturnType<typeof setTimeout> }
  /** While Claude reports OSC 7501 activity, that activity, not the title glyph, says working/idle. */
  programReports?: boolean
}

type ClaudeInterruptTrackerOptions = {
  trace?: (paneKey: string, decision: ClaudeInterruptTrackerDecision) => void
  /** Whether Claude's transcript records a cancel at or after `escapeAt`; the evidence for panes
   *  where Claude reports no live activity at all. */
  confirmFromTranscript?: (transcriptPath: string, escapeAt: number) => Promise<boolean>
}

/** Correlates accepted Escape with Claude's live activity (OSC 7501, else title), on the execution host. */
export class ClaudeTerminalInterruptTracker<Row extends AgentHookEventPayload> {
  private readonly observations = new Map<string, Observation<Row>>()
  private readonly transcriptChecks = new Set<string>()

  constructor(
    private readonly readRow: (paneKey: string) => Row | undefined,
    private readonly interrupt: (row: Row) => void,
    private readonly options: ClaudeInterruptTrackerOptions = {}
  ) {}

  private trace(paneKey: string, decision: ClaudeInterruptTrackerDecision): void {
    this.options.trace?.(paneKey, decision)
  }

  observe(paneKey: string, evidence: ClaudeTerminalEvidence, now = Date.now()): void {
    if (evidence.kind === 'screen') {
      return
    }
    if (evidence.kind === 'reset') {
      this.forget(paneKey)
      return
    }
    const row = this.readRow(paneKey)
    if (
      !row ||
      row.payload.agentType !== 'claude' ||
      row.providerSessionOnly ||
      row.restoredUnconfirmed ||
      row.isReplay ||
      row.structuredHost
    ) {
      this.forget(paneKey)
      if (row && evidence.kind === 'input' && escapeInputEvent(evidence.data) === 'press') {
        this.trace(paneKey, { decision: 'escape-dropped', gate: 'row-ineligible' })
      }
      return
    }
    if (evidence.kind === 'title' && evidence.staleWorkingTitleClear) {
      return
    }
    const observed = this.observations.get(paneKey) ?? { working: false }
    this.observations.set(paneKey, observed)
    if (evidence.kind === 'input') {
      const escape = escapeInputEvent(evidence.data)
      if (escape === 'release' || escape === 'repeat') {
        return
      }
      observed.pending = undefined
      if (escape !== 'press') {
        return
      }
      const gate = escapeGate(observed, row)
      if (gate) {
        this.trace(paneKey, { decision: 'escape-dropped', gate })
        if (gate === 'not-working' || gate === 'row-changed') {
          this.confirmEscapeFromTranscript(paneKey, row, now)
        }
        return
      }
      observed.pending = { row, at: now }
      this.trace(paneKey, { decision: 'escape-armed' })
      return
    }
    if (evidence.kind === 'activity') {
      const wasWorking = observed.working
      observed.programReports = evidence.status !== null
      if (evidence.status !== 'idle' && observed.idleFallback) {
        this.cancelIdleFallback(paneKey, observed)
      }
      if (evidence.status === null) {
        return
      }
      const interrupted = this.settle(
        paneKey,
        observed,
        row,
        { working: evidence.status === 'working', idle: evidence.status === 'idle' },
        'activity',
        now
      )
      if (!interrupted && wasWorking && evidence.status === 'idle') {
        this.armIdleFallback(paneKey, observed, row)
      }
      return
    }
    if (!observed.programReports) {
      this.settle(
        paneKey,
        observed,
        row,
        {
          working: containsAgentSpinnerGlyph(evidence.title),
          idle: evidence.title.trimStart().startsWith(CLAUDE_IDLE)
        },
        'title',
        now
      )
    }
  }

  private settle(
    paneKey: string,
    observed: Observation<Row>,
    row: Row,
    { working, idle }: { working: boolean; idle: boolean },
    evidence: 'activity' | 'title',
    now: number
  ): boolean {
    observed.working = working
    observed.workingRow = working ? row : undefined
    const pending = observed.pending
    if (!pending) {
      return false
    }
    const confirmationWindowMs =
      evidence === 'activity' ? ACTIVITY_CONFIRMATION_WINDOW_MS : TITLE_CONFIRMATION_WINDOW_MS
    // Continued busy output means Escape left the turn running, as when dismissing /usage.
    const clearReason = observed.working
      ? 'busy-again'
      : pending.row !== row
        ? 'row-changed'
        : now - pending.at > confirmationWindowMs
          ? 'expired'
          : undefined
    if (clearReason) {
      observed.pending = undefined
      this.trace(paneKey, { decision: 'pending-cleared', reason: clearReason })
      return false
    }
    if (!idle) {
      return false
    }
    observed.pending = undefined
    this.trace(paneKey, { decision: 'confirmed', evidence })
    this.interrupt(row)
    return true
  }

  private confirmEscapeFromTranscript(paneKey: string, row: Row, escapeAt: number): void {
    const transcriptPath = row.providerSession?.transcriptPath
    const confirm = this.options.confirmFromTranscript
    if (
      !transcriptPath ||
      !confirm ||
      this.transcriptChecks.has(paneKey) ||
      escapeGate({ working: true, programReports: true }, row)
    ) {
      return
    }
    this.transcriptChecks.add(paneKey)
    this.trace(paneKey, { decision: 'transcript-checking' })
    void confirm(transcriptPath, escapeAt)
      .catch(() => false)
      .then((confirmed) => {
        this.transcriptChecks.delete(paneKey)
        if (!confirmed) {
          this.trace(paneKey, { decision: 'transcript-unconfirmed' })
          return
        }
        this.trace(paneKey, { decision: 'confirmed', evidence: 'transcript' })
        // The interrupt's own baseline check refuses it if a newer hook replaced this row.
        this.interrupt(row)
      })
  }

  /** Covers cancels no Escape press explains (Ctrl+C, mobile, `quirky terminal send`, a missed key). */
  private armIdleFallback(paneKey: string, observed: Observation<Row>, row: Row): void {
    if (escapeGate({ ...observed, working: true }, row) || rowHasChildWork(row)) {
      return
    }
    if (observed.idleFallback) {
      clearTimeout(observed.idleFallback.timer)
    }
    const timer = setTimeout(() => {
      if (observed.idleFallback?.timer !== timer) {
        return
      }
      observed.idleFallback = undefined
      if (this.observations.get(paneKey) !== observed || this.readRow(paneKey) !== row) {
        this.trace(paneKey, { decision: 'idle-fallback-cancelled', reason: 'row-changed' })
        return
      }
      this.trace(paneKey, { decision: 'confirmed', evidence: 'idle-fallback' })
      this.interrupt(row)
    }, CLAUDE_IDLE_FALLBACK_GRACE_MS)
    timer.unref?.()
    observed.idleFallback = { row, timer }
    this.trace(paneKey, { decision: 'idle-fallback-armed' })
  }

  private cancelIdleFallback(paneKey: string, observed: Observation<Row>): void {
    if (!observed.idleFallback) {
      return
    }
    clearTimeout(observed.idleFallback.timer)
    observed.idleFallback = undefined
    this.trace(paneKey, { decision: 'idle-fallback-cancelled', reason: 'busy-again' })
  }

  private forget(paneKey: string): void {
    const observed = this.observations.get(paneKey)
    if (observed?.idleFallback) {
      clearTimeout(observed.idleFallback.timer)
    }
    this.observations.delete(paneKey)
  }

  clear(): void {
    for (const observed of this.observations.values()) {
      if (observed.idleFallback) {
        clearTimeout(observed.idleFallback.timer)
      }
    }
    this.observations.clear()
  }
}

function escapeGate<Row extends AgentHookEventPayload>(
  observed: Observation<Row>,
  row: Row
): (ClaudeInterruptTrackerDecision & { decision: 'escape-dropped' })['gate'] | undefined {
  if (!observed.working) {
    return 'not-working'
  }
  // Activity is reported only on change, so while it says working the current row is that turn's.
  const sameTurn =
    observed.programReports === true ||
    observed.workingRow === row ||
    (row.payload.mainAgent?.stateStartedAt !== undefined &&
      observed.workingRow?.payload.mainAgent?.stateStartedAt ===
        row.payload.mainAgent.stateStartedAt &&
      observed.workingRow.providerSession?.id === row.providerSession?.id)
  if (!sameTurn) {
    return 'row-changed'
  }
  if (row.payload.state !== 'working') {
    return 'row-not-working'
  }
  const mainAgentWorking = row.payload.mainAgent
    ? row.payload.mainAgent.state === 'working'
    : !row.claudeRunningNonAgentTask &&
      !row.payload.subagents?.some((child) => child.state !== 'idle')
  return mainAgentWorking ? undefined : 'main-agent-not-working'
}

function rowHasChildWork(row: AgentHookEventPayload): boolean {
  return (
    row.claudeRunningNonAgentTask === true ||
    row.payload.subagents?.some((child) => child.state !== 'idle') === true
  )
}
